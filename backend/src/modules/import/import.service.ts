import { createHash } from 'node:crypto';

import { BadRequestException, Injectable } from '@nestjs/common';
import { Workbook } from 'exceljs';
import { AccountType, Prisma } from '@prisma/client';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { OpeningBalancesService } from '../accounting/opening-balances.service';
import { lockChart } from '../accounting/chart-lock';
import { roleCodeFor } from '../accounting/account-map.service';
import { eightDigitViolation, loadAccountCodeScheme } from '../accounting/account-code-scheme';
import {
  ImportFormatError,
  isXlsx,
  normaliseHeader,
  readCsv,
  readXlsx,
  Sheet,
  toLatinDigits,
} from './tabular';
import { assertBaseUnitMayChange, assertStockTrackingMayChange } from '../inventory/base-unit-history';

/// One record the file changed, with both sides of every value it moved.
export interface ImportChange {
  code: string;
  fields: Record<string, { before: string | null; after: string | null }>;
}

/// How many changed records the audit trail keeps. The counts stay exact; the
/// list is what a person reads, so it is capped rather than allowed to grow
/// into a file dump.
const IMPORT_AUDIT_CHANGES = 200;

export type ImportKind =
  | 'customers'
  | 'suppliers'
  | 'items'
  | 'chart-of-accounts'
  | 'opening-balances'
  | 'item-thresholds';

export const IMPORT_KINDS: ImportKind[] = [
  'customers',
  'suppliers',
  'items',
  'chart-of-accounts',
  'opening-balances',
  'item-thresholds',
];

type Mode = 'insert' | 'upsert';

interface FieldSpec {
  /// The column name in the file, normalised.
  key: string;
  labelEn: string;
  labelAr: string;
  required?: boolean;
  example: string;
  decimal?: boolean;
  boolean?: boolean;
  enumValues?: string[];
  maxLength?: number;
  /// Extra names the same column may arrive under, so a file from a
  /// spreadsheet that somebody typed by hand still lands correctly.
  aliases?: string[];
}

interface RowError {
  row: number;
  column: string;
  message: string;
}

interface RowOutcome {
  row: number;
  code: string;
  action: 'created' | 'updated' | 'skipped';
}

export interface ImportReport {
  kind: ImportKind;
  dryRun: boolean;
  mode: Mode;
  fileName: string;
  totalRows: number;
  created: number;
  updated: number;
  skipped: number;
  errors: RowError[];
  preview: RowOutcome[];
  unknownColumns: string[];
  /// Rows that are fine and would be imported. Shown before anything is written.
  validRows: number;
  /// Existing items whose blank tax cells will be cleared with explicit opt-in.
  clearedBlankTaxRates?: number;
  /// What the file did that a count cannot say, in both languages: a per-warehouse
  /// reorder point that replaces the item's own figure, for instance.
  notes?: string[];
  /// The opening-balance draft created by a committed workbook.
  draft?: { id: string; documentNumber: string; status: string };
}

/// Takes a spreadsheet of master data and turns it into records.
///
/// Two rules shape the whole thing:
///
///  * nothing is written until the file has been read and checked in full, and
///  * a dry run reports exactly what a real run would do, using the same code
///    path, so the preview is never a guess.
@Injectable()
export class ImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly openingBalances: OpeningBalancesService,
  ) {}

  // ───────────────────────────────────────────────────── the columns

  private fields(kind: ImportKind): FieldSpec[] {
    if (kind === 'item-thresholds') {
      // The numbers the limits screen edits, per item per warehouse. An item
      // imported without them still appears on the reorder report through its
      // own reorderLevel; this file is the per-warehouse rule that report
      // prefers.
      return [
        {
          key: 'itemcode',
          labelEn: 'Item code',
          labelAr: 'كود الصنف',
          required: true,
          example: 'IT-100',
          maxLength: 30,
          aliases: ['item', 'code', 'كودالصنف'],
        },
        {
          key: 'warehousecode',
          labelEn: 'Warehouse code',
          labelAr: 'كود المخزن',
          required: true,
          example: 'W1',
          maxLength: 30,
          aliases: ['warehouse', 'store', 'كودالمخزن'],
        },
        {
          key: 'minquantity',
          labelEn: 'Minimum',
          labelAr: 'الحد الأدنى',
          example: '5',
          decimal: true,
          aliases: ['min', 'minimumquantity', 'الحدالأدنى'],
        },
        {
          key: 'reorderquantity',
          labelEn: 'Reorder point',
          labelAr: 'نقطة إعادة الطلب',
          example: '10',
          decimal: true,
          aliases: ['reorder', 'reorderpoint', 'نقطةإعادةالطلب'],
        },
        {
          key: 'maxquantity',
          labelEn: 'Maximum',
          labelAr: 'الحد الأقصى',
          example: '100',
          decimal: true,
          aliases: ['max', 'maximumquantity', 'الحدالأقصى'],
        },
      ];
    }
    if (kind === 'chart-of-accounts') {
      return [
        {
          key: 'code', labelEn: 'Code', labelAr: 'الكود', required: true,
          example: '6101', maxLength: 50, aliases: ['accountcode', 'كود الحساب'],
        },
        {
          key: 'nameen', labelEn: 'Name (English)', labelAr: 'الاسم (إنجليزي)',
          example: 'Office supplies', maxLength: 200,
          aliases: ['name', 'englishname', 'الاسمبالانجليزية', 'الاسمبالانجليزيه'],
        },
        {
          key: 'namear', labelEn: 'Name (Arabic)', labelAr: 'الاسم (عربي)',
          example: 'مصروفات مكتبية', maxLength: 200,
          aliases: ['arabicname', 'الاسمبالعربية', 'الاسمبالعربيه'],
        },
        {
          key: 'type', labelEn: 'Account type', labelAr: 'نوع الحساب',
          required: true, example: 'EXPENSE', maxLength: 20,
          enumValues: ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'],
          aliases: ['accounttype', 'type', 'النوع'],
        },
        {
          key: 'parentcode', labelEn: 'Parent code', labelAr: 'كود الحساب الأب',
          example: '', maxLength: 50, aliases: ['parent', 'parentaccountcode'],
        },
        {
          key: 'ispostable', labelEn: 'Can receive postings', labelAr: 'يقبل القيود',
          example: 'yes', boolean: true, aliases: ['postable', 'ispostable'],
        },
        {
          key: 'isactive', labelEn: 'Active', labelAr: 'نشط',
          example: 'yes', boolean: true, aliases: ['active', 'isactive'],
        },
        {
          key: 'currency', labelEn: 'Currency', labelAr: 'العملة',
          example: 'EGP', maxLength: 3,
        },
        {
          key: 'description', labelEn: 'Description', labelAr: 'الوصف',
          example: '', maxLength: 500, aliases: ['notes', 'ملاحظات'],
        },
      ];
    }

    if (kind === 'opening-balances') {
      return [
        {
          key: 'asofdate', labelEn: 'As-of date (YYYY-MM-DD)', labelAr: 'تاريخ الأرصدة (سنة-شهر-يوم)',
          required: true, example: '2026-01-01', maxLength: 10,
          aliases: ['date', 'asofdate', 'تاريخ'],
        },
        {
          key: 'branchcode', labelEn: 'Branch code (optional)', labelAr: 'كود الفرع (اختياري)',
          example: '', maxLength: 20, aliases: ['branch', 'كودالفرع'],
        },
        {
          key: 'warehousecode', labelEn: 'Warehouse code (optional)', labelAr: 'كود المخزن (اختياري)',
          example: '', maxLength: 40, aliases: ['warehouse', 'كودالمخزن'],
        },
        {
          key: 'accountcode', labelEn: 'Account code', labelAr: 'كود الحساب',
          required: true, example: '1101', maxLength: 50,
          aliases: ['account', 'كودالحساب'],
        },
        {
          key: 'debit', labelEn: 'Debit', labelAr: 'مدين', example: '1000.00',
          decimal: true, aliases: ['debitamount', 'مدين'],
        },
        {
          key: 'credit', labelEn: 'Credit', labelAr: 'دائن', example: '0',
          decimal: true, aliases: ['creditamount', 'دائن'],
        },
        {
          key: 'customercode', labelEn: 'Customer code (optional)', labelAr: 'كود العميل (اختياري)',
          example: '', maxLength: 40, aliases: ['customer', 'كودالعميل'],
        },
        {
          key: 'suppliercode', labelEn: 'Supplier code (optional)', labelAr: 'كود المورد (اختياري)',
          example: '', maxLength: 40, aliases: ['supplier', 'كودالمورد'],
        },
        {
          key: 'itemcode', labelEn: 'Item code (optional)', labelAr: 'كود الصنف (اختياري)',
          example: '', maxLength: 40, aliases: ['item', 'كودالصنف'],
        },
        {
          key: 'quantity', labelEn: 'Opening quantity', labelAr: 'الكمية الافتتاحية',
          example: '', decimal: true, aliases: ['qty', 'quantity'],
        },
        {
          key: 'unitcost', labelEn: 'Unit cost', labelAr: 'تكلفة الوحدة',
          example: '', decimal: true, aliases: ['cost', 'unitcost'],
        },
        {
          key: 'description', labelEn: 'Description', labelAr: 'الوصف',
          example: 'Opening balances', maxLength: 500, aliases: ['notes', 'ملاحظات'],
        },
      ];
    }

    const party: FieldSpec[] = [
      {
        key: 'code',
        labelEn: 'Code',
        labelAr: 'الكود',
        required: true,
        example: kind === 'customers' ? 'C-100' : 'S-100',
        maxLength: 40,
        aliases: ['customercode', 'suppliercode', 'كود'],
      },
      {
        key: 'nameen',
        labelEn: 'Name (English)',
        labelAr: 'الاسم (إنجليزي)',
        example: kind === 'customers' ? 'Alfa Trading' : 'Beta Supplies',
        maxLength: 200,
        aliases: ['name', 'englishname', 'الاسمبالانجليزية', 'الاسمبالانجليزيه'],
      },
      {
        key: 'namear',
        labelEn: 'Name (Arabic)',
        labelAr: 'الاسم (عربي)',
        example: kind === 'customers' ? 'شركة ألفا' : 'مؤسسة بيتا',
        maxLength: 200,
        aliases: ['arabicname', 'الاسمبالعربية', 'الاسمبالعربيه'],
      },
      {
        key: 'phone',
        labelEn: 'Phone',
        labelAr: 'الهاتف',
        example: '01000000000',
        maxLength: 40,
        aliases: ['mobile', 'telephone', 'تليفون', 'الهاتفالمحمول'],
      },
      {
        key: 'email',
        labelEn: 'Email',
        labelAr: 'البريد الإلكتروني',
        example: 'name@example.com',
        maxLength: 200,
      },
      {
        key: 'taxnumber',
        labelEn: 'Tax number',
        labelAr: 'الرقم الضريبي',
        example: '123456789',
        maxLength: 60,
        aliases: ['taxid', 'vatnumber', 'الرقمالضريبي'],
      },
      {
        key: 'address',
        labelEn: 'Address',
        labelAr: 'العنوان',
        example: 'Cairo',
        maxLength: 400,
      },
      {
        key: 'notes',
        labelEn: 'Notes',
        labelAr: 'ملاحظات',
        example: '',
        maxLength: 1000,
        aliases: ['note', 'ملاحظة', 'ملاحظات'],
      },
    ];

    if (kind === 'customers') {
      party.splice(7, 0, {
        key: 'creditlimit',
        labelEn: 'Credit limit',
        labelAr: 'حد الائتمان',
        example: '50000.00',
        decimal: true,
        aliases: ['credit', 'حدالائتمان'],
      });
    }

    if (kind !== 'items') return party;

    return [
      {
        key: 'code',
        labelEn: 'Code',
        labelAr: 'الكود',
        required: true,
        example: 'IT-100',
        maxLength: 30,
        aliases: ['itemcode', 'كود'],
      },
      {
        key: 'nameen',
        labelEn: 'Name (English)',
        labelAr: 'الاسم (إنجليزي)',
        example: 'Steel chair',
        maxLength: 200,
        aliases: ['name', 'englishname'],
      },
      {
        key: 'namear',
        labelEn: 'Name (Arabic)',
        labelAr: 'الاسم (عربي)',
        example: 'كرسي معدني',
        maxLength: 200,
        aliases: ['arabicname'],
      },
      {
        key: 'unit',
        labelEn: 'Unit',
        labelAr: 'الوحدة',
        example: 'unit',
        // The item DTOs cap the base unit at 20 characters; a longer import
        // would create an item the edit form can no longer save.
        maxLength: 20,
        aliases: ['uom', 'الوحدة'],
      },
      {
        key: 'saleprice',
        labelEn: 'Sale price',
        labelAr: 'سعر البيع',
        example: '150.00',
        decimal: true,
        aliases: ['price', 'sellingprice', 'سعرالبيع'],
      },
      {
        key: 'purchaseprice',
        labelEn: 'Purchase price',
        labelAr: 'سعر الشراء',
        example: '100.00',
        decimal: true,
        aliases: ['cost', 'buyprice', 'سعرالشراء'],
      },
      {
        // The category is named by its code, the same way the file names an
        // item: a name is not unique and a code is. The example is empty
        // because a category that does not exist in this company would make
        // the template itself fail to import.
        key: 'category',
        labelEn: 'Category code',
        labelAr: 'كود التصنيف',
        example: '',
        maxLength: 30,
        aliases: ['category', 'تصنيف'],
      },
      {
        key: 'barcode',
        labelEn: 'Barcode',
        labelAr: 'الباركود',
        example: '6281000123456',
        maxLength: 50,
        aliases: ['ean', 'باركود'],
      },
      {
        // The level at which the item shows on the "needs ordering" report.
        key: 'reorderlevel',
        labelEn: 'Reorder level',
        labelAr: 'حد إعادة الطلب',
        example: '5',
        decimal: true,
        aliases: ['reorder', 'minstock', 'حدإعادةالطلب'],
      },
      {
        key: 'taxrate',
        labelEn: 'Tax rate %',
        labelAr: 'نسبة الضريبة %',
        example: '14',
        decimal: true,
        aliases: ['vat', 'vatrate', 'tax', 'نسبةالضريبة', 'الضريبة'],
      },
      {
        key: 'isstocktracked',
        labelEn: 'Tracked in stock',
        labelAr: 'يتتبع بالمخزون',
        example: 'yes',
        boolean: true,
        aliases: ['stocktracked', 'isstocked', 'trackstock', 'instock'],
      },
      {
        key: 'notes',
        labelEn: 'Notes',
        labelAr: 'ملاحظات',
        example: '',
        maxLength: 1000,
        aliases: ['note'],
      },
    ];
  }

  /// The spreadsheet a user downloads, fills in and uploads back.
  async template(kind: ImportKind, companyId?: string, options?: { mayWritePurchasePrice?: boolean }): Promise<Buffer> {
    const eight = companyId
      ? (await loadAccountCodeScheme(this.prisma as never, companyId)) === 'EIGHT_DIGIT'
      : false;
    const fields = this.fields(kind)
      // A column the caller cannot write is not offered: the template would
      // invite a value the import then refuses.
      .filter((field) => field.key !== 'purchaseprice' || options?.mayWritePurchasePrice === true)
      .map((field) => {
      if (!eight || kind !== 'chart-of-accounts') return field;
      // An eight digit company's example row must itself be importable.
      if (field.key === 'code') return { ...field, example: '05020106' };
      if (field.key === 'parentcode') return { ...field, example: '050201' };
      return field;
    });
    const workbook = new Workbook();
    workbook.creator = 'KAYAN ERP';

    // Nothing but a header and one example row goes on the sheet that is
    // uploaded. Notes used to sit under the example on the same sheet, which
    // meant the file this screen hands out could not be uploaded back
    // without being edited first - and the errors it produced looked like
    // the screen was broken. They have their own sheet now; the importer
    // reads the first one and ignores the rest.
    const sheet = workbook.addWorksheet('Import');
    const header = sheet.addRow(fields.map((field) => field.labelEn));
    header.font = { bold: true };
    header.eachCell((cell) => {
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFE8EEF7' },
      };
    });
    if (kind === 'opening-balances') {
      const examples: Array<Record<string, string>> = [
        {
          asofdate: '2026-01-01', accountcode: eight ? '01010101' : '1101', debit: '1000.00',
          credit: '0', description: 'Opening cash',
        },
        {
          asofdate: '2026-01-01', accountcode: eight ? '03010101' : '3101', debit: '0',
          credit: '1000.00', description: 'Opening capital',
        },
      ];
      for (const example of examples) {
        sheet.addRow(fields.map((field) => example[field.key] ?? ''));
      }
    } else {
      sheet.addRow(fields.map((field) => field.example));
    }
    sheet.views = [{ state: 'frozen', ySplit: 1 }];

    // The same columns named in Arabic, so a sheet filled in from an Arabic
    // Excel still matches, and the notes a person needs before they start.
    const notes = workbook.addWorksheet('Instructions');
    notes.columns = [{ width: 26 }, { width: 26 }, { width: 22 }, { width: 60 }];
    notes.addRow(['English column', 'Arabic column', 'Required', 'Notes']).font = {
      bold: true,
    };
    for (const field of fields) {
      const detail = [
        field.required ? 'required' : 'optional',
        field.maxLength === undefined
            ? null
            : `up to ${field.maxLength} characters`,
        field.decimal ? 'a number' : null,
        field.boolean ? 'yes or no' : null,
      ].filter(Boolean);
      notes.addRow([
        field.labelEn,
        field.labelAr,
        field.required ? 'Required' : 'Optional',
        detail.join(', '),
      ]);
    }
    notes.addRow([]);
    const { en, ar } = this.instructions(kind, eight);
    for (const line of en) notes.addRow([line]);
    notes.addRow([]);
    for (const line of ar) notes.addRow([line]);

    fields.forEach((field, index) => {
      sheet.getColumn(index + 1).width = Math.max(field.labelEn.length + 4, 14);
    });

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
  }

  private instructions(kind: ImportKind, eight = false): { en: string[]; ar: string[] } {
    if (kind === 'opening-balances') {
      return {
        en: [
          'The two example lines balance each other. Delete both before entering your opening figures.',
          'Every row in one file must use the same date, branch and warehouse. Leave branch blank to use your assigned branch.',
          'Debit must equal credit across all rows. Import creates a draft only; review it in Opening balances and post it there.',
          'For stock lines, choose the inventory account and enter the item code, positive quantity and unit cost; quantity × cost must equal the debit.',
          'Use each stock item on one row only; combine its opening quantity and cost instead of repeating the item code.',
        ],
        ar: [
          'سطرَا المثال متوازنان. احذفهما قبل إدخال أرصدتك الافتتاحية.',
          'يجب أن تستخدم كل الصفوف في الملف التاريخ والفرع والمخزن نفسه. اترك الفرع فارغاً لاستخدام فرعك الحالي.',
          'يجب أن يتساوى إجمالي المدين والدائن. الاستيراد ينشئ مسودة فقط؛ راجعها ورحّلها من شاشة الأرصدة الافتتاحية.',
          'لبنود المخزون، اختر حساب المخزون وأدخل كود الصنف وكمية موجبة وتكلفة الوحدة؛ يجب أن تساوي الكمية × التكلفة مبلغ المدين.',
          'استخدم كل صنف مخزني في صف واحد فقط؛ اجمع كمية وتكلفة الرصيد الافتتاحي ولا تكرر كود الصنف.',
        ],
      };
    }
    if (kind === 'chart-of-accounts') {
      return {
        en: [
          'Use one row per account. Codes must be unique in this company; existing codes are left unchanged.',
          'Account types: ASSET, LIABILITY, EQUITY, REVENUE or EXPENSE. A parent account must have the same type.',
          'Import parents and children in any order. Leave Parent code empty for a top-level account.',
          'Accounts with children become grouping accounts and cannot receive postings.',
          ...(eight ? ['This company uses the eight digit chart: codes have 2, 4, 6 or 8 digits, each level adds two digits to its parent code, and only 8-digit accounts can receive postings.'] : []),
        ],
        ar: [
          'استخدم صفاً واحداً لكل حساب. يجب أن يكون الكود فريداً في الشركة؛ الأكواد الموجودة لن تتغير.',
          'أنواع الحسابات: ASSET أو LIABILITY أو EQUITY أو REVENUE أو EXPENSE. يجب أن يطابق نوع الحساب الأب.',
          'يمكن استيراد الآباء والأبناء بأي ترتيب. اترك كود الأب فارغاً للحساب الرئيسي.',
          'الحساب الذي له حسابات فرعية يصبح تجميعياً ولا يستقبل قيوداً.',
          ...(eight ? ['هذه الشركة تستخدم دليل الحسابات بثمانية أرقام: الأكواد من 2 أو 4 أو 6 أو 8 أرقام، وكل مستوى يضيف رقمين إلى كود الأب، والحسابات ذات الـ8 أرقام فقط تقبل القيود.'] : []),
        ],
      };
    }

    const required = this.fields(kind)
      .filter((field) => field.required)
      .map((field) => field.labelEn)
      .join(', ');

    return {
      en: [
        `Required columns: ${required}. Delete the example row before uploading.`,
        'The upload sheet contains only the header and one example row. The Instructions sheet is not imported.',
        'Rows are matched by Code. Leave a column empty if you have nothing for it.',
      ],
      ar: [
        `الأعمدة المطلوبة: ${required}. امسح سطر المثال قبل الرفع.`,
        'تحتوي ورقة الرفع على الترويسة وصف مثال واحد فقط، ولا تُستورد ورقة التعليمات.',
        'تُطابَق الصفوف بالكود. اترك العمود فارغًا إن لم تكن لديك بيانات له.',
      ],
    };
  }

  // ───────────────────────────────────────────────────── the import

  async run(
    kind: ImportKind,
    companyId: string,
    userId: string,
    file: { originalname: string; buffer: Buffer },
    options: {
      dryRun: boolean;
      mode: Mode;
      clearBlankTaxRates?: boolean;
      /// Whether this caller may write what the goods cost the company. The
      /// import writes the same catalogue the item screen writes, and the screen
      /// shows that price only to a caller holding purchases.price.read; a file
      /// is not a way around it.
      mayWritePurchasePrice?: boolean;
    },
    branchId: string | null = null,
    canImportAcrossBranches = false,
  ): Promise<ImportReport> {
    if (!IMPORT_KINDS.includes(kind)) {
      throw new BadRequestException({ code: 'IMPORT_KIND_UNKNOWN', message: `Unknown import "${kind}". Known imports: ${IMPORT_KINDS.join(', ')}.` });
    }
    if (!file?.buffer?.length) {
      throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'No file was uploaded.' });
    }

    let sheet: Sheet;
    try {
      sheet = isXlsx(file.buffer)
        ? await readXlsx(file.buffer)
        : readCsv(file.buffer);
    } catch (error) {
      if (error instanceof ImportFormatError) {
        throw new BadRequestException({ code: error.code, message: error.message });
      }
      throw error;
    }

    if (kind === 'chart-of-accounts') {
      return this.runChartOfAccounts(companyId, userId, file.originalname, sheet, options);
    }
    if (kind === 'item-thresholds') {
      return this.runItemThresholds(companyId, userId, file.originalname, sheet, options);
    }
    if (kind === 'opening-balances') {
      return this.runOpeningBalances(
        companyId,
        branchId,
        userId,
        file.originalname,
        sheet,
        options,
        file.buffer,
        canImportAcrossBranches,
      );
    }

    const fields = this.fields(kind);
    const byHeader = new Map<string, FieldSpec>();
    for (const field of fields) {
      byHeader.set(field.key, field);
      // The names this program writes into its own template are the English
      // and Arabic labels, so they have to be recognised here too. Without
      // them a file downloaded from this screen came back half-understood:
      // "Name (English)" and "Name (Arabic)" were reported as columns nobody
      // knew, and the records were written without them.
      byHeader.set(normaliseHeader(field.labelEn), field);
      byHeader.set(normaliseHeader(field.labelAr), field);
      for (const alias of field.aliases ?? []) byHeader.set(alias, field);
    }

    // Without a code column there is no way to tell one record from another,
    // and every row would be written with an empty code. Refuse the file.
    const codeField = fields.find((field) => field.key === 'code');
    const headerKeys = sheet.headers
      .filter((header) => header.trim() !== '')
      .map((header) => normaliseHeader(header));
    if (codeField && !headerKeys.includes('code') &&
        !(codeField.aliases ?? []).some((alias) => headerKeys.includes(alias))) {
      throw new BadRequestException(
        headerKeys.length === 0
          ? { code: 'IMPORT_NO_HEADERS', message: 'الملف مفيهوش عناوين أعمدة مقروءة. ابدأ من القالب اللي على الشاشة. لم يُحفظ شيء. / 'The file has no readable column headers. Start from the template on this screen.' }
          : {
              code: 'IMPORT_NO_CODE_COLUMN',
              message: `The file has no "${codeField.labelEn}" column. Add one (or use the template) - without it a row cannot be matched to a record.`,
              params: { column: codeField.labelAr },
            },
      );
    }

    // Duplicate aliases for the tax field make a blank/explicit value
    // ambiguous. Refuse instead of letting column order decide a bulk write.
    if (kind === 'items' && sheet.headers.filter((header) => byHeader.get(normaliseHeader(header))?.key === 'taxrate').length > 1) {
      throw new BadRequestException({ code: 'IMPORT_TAX_COLUMNS', message: 'The file contains multiple tax rate columns. Keep only one.' });
    }

    const unknownColumns = sheet.headers
      .map((header) => header.trim())
      .filter((header) => header !== '')
      .filter((header) => !byHeader.has(normaliseHeader(header)));

    const errors: RowError[] = [];
    const preview: RowOutcome[] = [];
    let created = 0;
    let updated = 0;
    let skipped = 0;
    let clearedBlankTaxRates = 0;
    // What each updated record actually changed, for the audit trail.
    const changes: ImportChange[] = [];

    // Existing records, so a file can be re-uploaded without inventing
    // duplicates.
    const existing = await this.existingCodes(kind, companyId);
    const retired = await this.retiredCodes(kind, companyId);

    // The category codes this company has, resolved once: a file that names a
    // category the company does not have is a row error, never a silent "no
    // category".
    const categories = kind === 'items' ? await this.categoryIdsByCode(companyId) : new Map<string, string>();

    const seenInFile = new Set<string>();
    const writes: Array<(tx: Prisma.TransactionClient) => Promise<void>> = [];

    for (const row of sheet.rows) {
      const values: Record<string, string> = {};
      let rowCode = '';
      let blankTaxCell = false;

      for (const [header, raw] of Object.entries(row.values)) {
        const field = byHeader.get(header);
        // A column the importer does not know is reported once, above.
        if (!field) continue;

        const value = field.key === 'code' ? toLatinDigits(raw.trim()) : raw.trim();
        if (field.key === 'code') rowCode = value;

        if (!value) {
          if (kind === 'items' && field.key === 'taxrate') {
            blankTaxCell = true;
            if (options.clearBlankTaxRates === true) values.taxrate = '0';
          }
          if (field.required) {
            errors.push({
              row: row.rowNumber,
              column: field.labelEn,
              message: `${field.labelEn} is required`,
            });
          }
          continue;
        }

        if (kind === 'items' && field.key === 'purchaseprice' && options.mayWritePurchasePrice !== true) {
          errors.push({
            row: row.rowNumber,
            column: field.labelEn,
            message: 'ليس لديك صلاحية كتابة سعر الشراء بالاستيراد. اطلب من مدير النظام منحها لدورك، أو احذف العمود من الملف. / ' +
              'Missing permission: purchases.price.read. You cannot write a purchase price through the import; remove the column or ask an administrator for the permission.',
          });
          continue;
        }

        if (field.maxLength && value.length > field.maxLength) {
          errors.push({
            row: row.rowNumber,
            column: field.labelEn,
            message: `${field.labelEn} is longer than ${field.maxLength} characters`,
          });
          continue;
        }

        if (kind === 'items' && field.decimal && /^-/.test(value) && !/^-0+(\.0+)?$/.test(value)) {
          errors.push({
            row: row.rowNumber,
            column: field.labelEn,
            message: `عمود «${field.labelAr}»: القيمة ${value} سالبة، والسعر أو الكمية لا يكون أقل من صفر. اكتب رقمًا من صفر فأكثر ثم أعد الرفع. ${field.labelEn} cannot be negative (${value}). Enter zero or a positive number and upload again.`,
          });
          continue;
        }
        if (field.decimal && !/^-?\d{1,15}(\.\d{1,6})?$/.test(value)) {
          errors.push({
            row: row.rowNumber,
            column: field.labelEn,
            message: `${field.labelEn} is not a number: "${value}"`,
          });
          continue;
        }

        if (kind === 'items' && field.key === 'taxrate') {
          const rate = new Prisma.Decimal(value);
          if (rate.lessThan(0) || rate.greaterThan(100)) {
            errors.push({row: row.rowNumber, column: field.labelEn, message: 'Tax rate must be between 0 and 100'});
            continue;
          }
        }
        if (field.boolean) {
          // A typo must never silently become "yes" (a stock-tracked item, an active account).
          const flag = this.parseBoolean(value);
          if (flag === null) {
            errors.push({
              row: row.rowNumber,
              column: field.labelEn,
              message: `عمود «${field.labelAr}»: القيمة "${value.slice(0, 40)}" غير مفهومة. اكتب نعم أو لا (أو yes / no) ثم أعد الاستيراد. / ${field.labelEn} must be yes or no, true or false, 1 or 0.`,
            });
            continue;
          }
          values[field.key] = flag;
          continue;
        }
        // Excel keeps a phone typed as a number without its leading zero: an Egyptian mobile of ten digits starting with 1 gets it back.
        values[field.key] = field.key === 'phone' && /^1\d{9}$/.test(value) ? `0${value}` : value;
      }

      // A column the file does not carry at all leaves no value behind, and a
      // blank cell in a column it does carry leaves an empty one. Both mean
      // the record cannot be written, and a required field with nothing in it
      // must be named rather than quietly defaulted.
      if (rowCode) {
        for (const field of fields) {
          if (field.required && !values[field.key]) {
            errors.push({
              row: row.rowNumber,
              column: field.labelEn,
              message: `${field.labelEn} is required`,
            });
          }
        }
      }

      if (errors.some((error) => error.row === row.rowNumber)) continue;

      // Item codes compare without case, the same rule the item screen
      // applies: a spreadsheet must not create "it-1" beside an existing
      // "IT-1", nor carry "A1" and "a1" as two rows. Party codes keep their
      // literal comparison.
      const rowCodeKey = kind === 'items' ? rowCode.toLowerCase() : rowCode;

      if (rowCode && seenInFile.has(rowCodeKey)) {
        errors.push({
          row: row.rowNumber,
          column: 'Code',
          message: `Code "${rowCode}" appears more than once in this file`,
        });
        continue;
      }
      if (rowCode) seenInFile.add(rowCodeKey);

      const exists = existing.has(rowCodeKey);
      if (exists && options.mode === 'insert') {
        skipped += 1;
        preview.push({ row: row.rowNumber, code: rowCode, action: 'skipped' });
        continue;
      }

      if (!exists && retired.has(rowCodeKey)) {
        errors.push({
          row: row.rowNumber,
          column: 'Code',
          message: `الكود «${rowCode}» كان مستخدمًا لسجل محذوف، ولا يمكن إعادة استخدامه. اكتب كودًا جديدًا ثم أعد الرفع. Code "${rowCode}" belonged to a deleted record and cannot be reused. Enter a new code and upload again.`,
        });
        continue;
      }

      if (kind === 'items' && values.category) {
        const categoryId = categories.get(values.category.toLowerCase());
        if (!categoryId) {
          errors.push({
            row: row.rowNumber,
            column: 'Category code',
            message: `التصنيف «${values.category}» غير موجود في هذه الشركة. أنشئه من شاشة التصنيفات، أو اكتب كودًا موجودًا، ثم أعد الرفع. / ` +
              `No category with code "${values.category}" in this company. Create it, or use an existing code, and upload again.`,
          });
          continue;
        }
        values.categoryid = categoryId;
      }

      if (!exists && !values.nameen && !values.namear) {
        errors.push({
          row: row.rowNumber,
          column: 'Name',
          message: 'Provide an Arabic or English name',
        });
        continue;
      }

      // A NEW item with no tax rate in the file keeps no rate of its own, exactly like an item
      // created on screen: the company's default tax applies when it is sold. Zero is written only
      // when the file says 0.
      if (!exists && blankTaxCell) delete values.taxrate;

      if (exists) {
        if (blankTaxCell && options.clearBlankTaxRates === true) clearedBlankTaxRates += 1;
        updated += 1;
        preview.push({ row: row.rowNumber, code: rowCode, action: 'updated' });
        if (!options.dryRun) {
          writes.push((tx) =>
            this.updateOne(tx, kind, companyId, rowCode, values, changes, existing.get(rowCodeKey), values.categoryid),
          );
        }
      } else {
        created += 1;
        preview.push({ row: row.rowNumber, code: rowCode, action: 'created' });
        if (!options.dryRun) {
          writes.push((tx) =>
            this.createOne(tx, kind, companyId, values, values.categoryid),
          );
        }
      }
    }

    // The whole file lands or none of it does. A half-imported list is worse
    // than a failed one, because nobody can tell where it stopped.
    if (!options.dryRun && errors.length === 0 && writes.length > 0) {
      // A big file takes longer than the default five seconds; it is still one transaction, so it lands whole or not at all.
      await this.prisma.$transaction(async (tx) => {
        for (const write of writes) await write(tx);
        // The trail is part of the import, not a follow-up to it. Written after
        // the transaction, a failed record left the rows changed with nothing
        // saying who changed them; written inside it, the import lands with its
        // record or not at all.
        await this.audit.recordRequired(
          {
            companyId,
            userId,
            action: 'IMPORT',
            entity: kind,
            entityId: null,
            after: {
              fileName: file.originalname,
              mode: options.mode,
              ...(kind === 'items' ? { clearBlankTaxRates: options.clearBlankTaxRates === true, clearedBlankTaxRates } : {}),
              created,
              updated,
              skipped,
              changedTotal: changes.length,
              changed: changes.slice(0, IMPORT_AUDIT_CHANGES),
            },
          },
          tx,
        );
      }, { timeout: 10 * 60_000, maxWait: 30_000 });
    } else if (!options.dryRun && errors.length > 0) {
      // A commit is all-or-nothing even if some other rows are valid. The
      // preview already carries the valid-row counts; this response states
      // clearly that the requested write saved nothing.
      created = 0;
      updated = 0;
      skipped = 0;
      clearedBlankTaxRates = 0;
      preview.length = 0;
    }

    return {
      kind,
      dryRun: options.dryRun,
      mode: options.mode,
      fileName: file.originalname,
      totalRows: sheet.rows.length,
      created,
      updated,
      skipped,
      errors,
      preview: preview.slice(0, 50),
      unknownColumns,
      validRows: created + updated,
      clearedBlankTaxRates,
    };
  }

  // ───────────────────────────────────────────── per-warehouse thresholds

  /// Minimum, reorder point and maximum, per item per warehouse: the numbers the
  /// limits screen edits and the reorder report prints.
  ///
  /// The item's own `reorderLevel` is a company-wide figure the older reports
  /// read. Where both exist for the same item and warehouse, the per-warehouse
  /// row is what the report reads, so the report says so instead of leaving two
  /// numbers to disagree quietly.
  ///
  /// An unknown warehouse or item code is a row error naming the code, never a
  /// skip: a file that quietly leaves rows out is a file nobody can trust. A row
  /// for a pair that has no settings yet creates them, because a company
  /// importing thresholds before anyone has opened the screen is the normal case.
  private async runItemThresholds(
    companyId: string,
    userId: string,
    fileName: string,
    sheet: Sheet,
    options: { dryRun: boolean; mode: Mode },
  ): Promise<ImportReport> {
    const parsed = this.parseSpecialRows(sheet, 'item-thresholds');
    const errors: RowError[] = [...parsed.errors];

    const [itemRows, warehouseRows] = await Promise.all([
      this.prisma.item.findMany({
        where: { companyId, deletedAt: null },
        select: { id: true, code: true, reorderLevel: true },
      }),
      this.prisma.warehouse.findMany({
        where: { companyId, deletedAt: null },
        select: { id: true, code: true },
      }),
    ]);
    const items = new Map(itemRows.map((row) => [row.code.trim().toLowerCase(), row]));
    const warehouses = new Map(warehouseRows.map((row) => [row.code.trim().toLowerCase(), row]));

    const seen = new Set<string>();
    const rows: Array<{
      rowNumber: number;
      itemId: string;
      warehouseId: string;
      itemCode: string;
      warehouseCode: string;
      min: Prisma.Decimal;
      reorder: Prisma.Decimal;
      max: Prisma.Decimal;
      supersedesItemLevel: string | null;
    }> = [];

    for (const row of parsed.rows) {
      const itemCode = (row.values.itemcode ?? '').trim();
      const warehouseCode = (row.values.warehousecode ?? '').trim();
      const item = items.get(itemCode.toLowerCase());
      if (!item) {
        errors.push({
          row: row.rowNumber,
          column: 'Item code',
          message: `لا يوجد صنف بالكود «${itemCode}» في هذه الشركة. أنشئه من شاشة الأصناف أو اكتب كودًا موجودًا، ثم أعد الرفع. / ` +
            `No item with code "${itemCode}" in this company. Create it, or use an existing code, and upload again.`,
        });
        continue;
      }
      const warehouse = warehouses.get(warehouseCode.toLowerCase());
      if (!warehouse) {
        errors.push({
          row: row.rowNumber,
          column: 'Warehouse code',
          message: `لا يوجد مخزن بالكود «${warehouseCode}» في هذه الشركة. أنشئه من شاشة المخازن أو اكتب كودًا موجودًا، ثم أعد الرفع. / ` +
            `No warehouse with code "${warehouseCode}" in this company. Create it, or use an existing code, and upload again.`,
        });
        continue;
      }
      const pair = `${warehouse.id}:${item.id}`;
      if (seen.has(pair)) {
        errors.push({
          row: row.rowNumber,
          column: 'Item code',
          message: `الصنف «${itemCode}» مكرر للمخزن «${warehouseCode}» في هذا الملف. اجمع حدوده في صف واحد ثم أعد الرفع. / ` +
            `Item "${itemCode}" appears more than once for warehouse "${warehouseCode}" in this file. Keep one row per item and warehouse.`,
        });
        continue;
      }
      seen.add(pair);

      const min = new Prisma.Decimal(row.values.minquantity ?? '0');
      const reorder = new Prisma.Decimal(row.values.reorderquantity ?? '0');
      const max = new Prisma.Decimal(row.values.maxquantity ?? '0');
      const negative = [
        ['الحد الأدنى', min],
        ['نقطة إعادة الطلب', reorder],
        ['الحد الأقصى', max],
      ] as const;
      const below = negative.find(([, value]) => value.lessThan(0));
      if (below) {
        errors.push({
          row: row.rowNumber,
          column: below[0],
          message: `${below[0]} لا يكون أقل من صفر. / A limit cannot be negative.`,
        });
        continue;
      }
      if (max.greaterThan(0) && max.lessThan(min)) {
        errors.push({
          row: row.rowNumber,
          column: 'Maximum',
          message: 'الحد الأقصى أقل من الحد الأدنى. / The maximum is below the minimum.',
        });
        continue;
      }
      if (max.greaterThan(0) && reorder.greaterThan(max)) {
        errors.push({
          row: row.rowNumber,
          column: 'Reorder point',
          message: 'نقطة إعادة الطلب أعلى من الحد الأقصى. / The reorder point is above the maximum.',
        });
        continue;
      }

      rows.push({
        rowNumber: row.rowNumber,
        itemId: item.id,
        warehouseId: warehouse.id,
        itemCode: item.code,
        warehouseCode: warehouse.code,
        min,
        reorder,
        max,
        // The report reads the per-warehouse row first, so a reorder point here
        // outranks the item's own figure. The preview says which figure it
        // replaces, and with what.
        supersedesItemLevel:
          reorder.greaterThan(0) && !item.reorderLevel.equals(reorder)
            ? item.reorderLevel.toFixed(4)
            : null,
      });
    }

    const existingRows = rows.length === 0
      ? []
      : await this.prisma.itemWarehouseSetting.findMany({
          where: {
            companyId,
            OR: rows.map((row) => ({ warehouseId: row.warehouseId, itemId: row.itemId })),
          },
          select: { warehouseId: true, itemId: true },
        });
    const existingPairs = new Set(existingRows.map((row) => `${row.warehouseId}:${row.itemId}`));

    let created = 0;
    let updated = 0;
    const preview: RowOutcome[] = [];
    const notes: string[] = [];
    for (const row of rows) {
      const exists = existingPairs.has(`${row.warehouseId}:${row.itemId}`);
      if (exists) updated += 1;
      else created += 1;
      preview.push({
        row: row.rowNumber,
        code: `${row.itemCode} / ${row.warehouseCode}`,
        action: exists ? 'updated' : 'created',
      });
      if (row.supersedesItemLevel) {
        notes.push(
          `الصنف ${row.itemCode} في المخزن ${row.warehouseCode}: نقطة إعادة الطلب ${row.reorder.toFixed(4)} تحل محل حد إعادة الطلب العام ${row.supersedesItemLevel}، وهذا ما يقرأه تقرير إعادة الطلب. / ` +
            `Item ${row.itemCode} in warehouse ${row.warehouseCode}: the reorder point ${row.reorder.toFixed(4)} replaces the company-wide reorder level ${row.supersedesItemLevel}, which is what the reorder report reads.`,
        );
      }
    }

    if (!options.dryRun && errors.length === 0 && rows.length > 0) {
      await this.prisma.$transaction(async (tx) => {
        for (const row of rows) {
          const data = {
            minQuantity: row.min,
            reorderQuantity: row.reorder,
            maxQuantity: row.max,
            updatedBy: userId,
          };
          await tx.itemWarehouseSetting.upsert({
            where: { warehouseId_itemId: { warehouseId: row.warehouseId, itemId: row.itemId } },
            create: {
              companyId,
              warehouseId: row.warehouseId,
              itemId: row.itemId,
              ...data,
            },
            update: data,
          });
        }
        await this.audit.recordRequired(
          {
            companyId,
            userId,
            action: 'IMPORT',
            entity: 'item_warehouse_settings',
            entityId: null,
            after: {
              fileName,
              created,
              updated,
              rows: rows.slice(0, IMPORT_AUDIT_CHANGES).map((row) => ({
                item: row.itemCode,
                warehouse: row.warehouseCode,
                min: row.min.toFixed(4),
                reorder: row.reorder.toFixed(4),
                max: row.max.toFixed(4),
              })),
            },
          },
          tx,
        );
      }, { timeout: 10 * 60_000, maxWait: 30_000 });
    } else if (!options.dryRun && errors.length > 0) {
      created = 0;
      updated = 0;
      preview.length = 0;
      notes.length = 0;
    }

    return {
      kind: 'item-thresholds',
      dryRun: options.dryRun,
      mode: options.mode,
      fileName,
      totalRows: sheet.rows.length,
      created,
      updated,
      skipped: 0,
      errors,
      preview: preview.slice(0, 50),
      unknownColumns: parsed.unknownColumns,
      validRows: created + updated,
      clearedBlankTaxRates: 0,
      notes: notes.slice(0, 50),
    };
  }

  // ───────────────────────────────────────────── accounting workbook imports

  /// Parse the two accounting templates with the same bilingual headers and
  /// row-level diagnostics as the master-data importer.
  private parseSpecialRows(sheet: Sheet, kind: ImportKind): {
    rows: Array<{ rowNumber: number; values: Record<string, string> }>;
    errors: RowError[];
    unknownColumns: string[];
  } {
    const fields = this.fields(kind);
    const byHeader = new Map<string, FieldSpec>();
    for (const field of fields) {
      byHeader.set(field.key, field);
      byHeader.set(normaliseHeader(field.labelEn), field);
      byHeader.set(normaliseHeader(field.labelAr), field);
      for (const alias of field.aliases ?? []) {
        byHeader.set(normaliseHeader(alias), field);
      }
    }

    const unknownColumns = sheet.headers
      .map((header) => header.trim())
      .filter((header) => header !== '')
      .filter((header) => !byHeader.has(normaliseHeader(header)));
    const errors: RowError[] = [];
    const rows: Array<{ rowNumber: number; values: Record<string, string> }> = [];

    for (const row of sheet.rows) {
      const values: Record<string, string> = {};
      const errorCount = errors.length;
      for (const [header, raw] of Object.entries(row.values)) {
        const field = byHeader.get(normaliseHeader(header));
        if (!field) continue;
        const value = raw.trim();
        if (!value) continue;
        if (field.maxLength && value.length > field.maxLength) {
          errors.push({
            row: row.rowNumber,
            column: field.labelEn,
            message: `${field.labelEn} is longer than ${field.maxLength} characters`,
          });
          continue;
        }
        if (field.decimal && !/^-?\d{1,15}(\.\d{1,6})?$/.test(value)) {
          errors.push({
            row: row.rowNumber,
            column: field.labelEn,
            message: `${field.labelEn} is not a number: "${value}"`,
          });
          continue;
        }
        if (field.enumValues) {
          const normalised = value.toUpperCase();
          if (!field.enumValues.includes(normalised)) {
            errors.push({
              row: row.rowNumber,
              column: field.labelEn,
              message: `${field.labelEn} must be one of: ${field.enumValues.join(', ')}`,
            });
            continue;
          }
          values[field.key] = normalised;
          continue;
        }
        if (field.boolean) {
          const normalised = this.parseBoolean(value);
          if (normalised === null) {
            errors.push({
              row: row.rowNumber,
              column: field.labelEn,
              message: `${field.labelEn} must be yes/no, true/false, 1/0, نعم/لا or صح/خطأ`,
            });
            continue;
          }
          values[field.key] = normalised;
          continue;
        }
        values[field.key] = value;
      }

      for (const field of fields) {
        if (field.required && !values[field.key]) {
          errors.push({
            row: row.rowNumber,
            column: field.labelEn,
            message: `${field.labelEn} is required`,
          });
        }
      }
      if (errors.length === errorCount) rows.push({ rowNumber: row.rowNumber, values });
    }

    return { rows, errors, unknownColumns };
  }

  private parseBoolean(value: string): string | null {
    const text = value.trim().toLowerCase();
    if (['true', 'yes', 'y', '1', 'نعم', 'صح', 'ايوه', 'أيوه'].includes(text)) {
      return 'true';
    }
    if (['false', 'no', 'n', '0', 'لا', 'خطأ', 'غلط'].includes(text)) {
      return 'false';
    }
    return null;
  }

  private emptyAccountingReport(
    kind: ImportKind,
    fileName: string,
    options: { dryRun: boolean; mode: Mode },
    totalRows: number,
    errors: RowError[],
    unknownColumns: string[],
  ): ImportReport {
    return {
      kind,
      dryRun: options.dryRun,
      mode: options.mode,
      fileName,
      totalRows,
      created: 0,
      updated: 0,
      skipped: 0,
      errors,
      preview: [],
      unknownColumns,
      validRows: 0,
    };
  }

  private async runChartOfAccounts(
    companyId: string,
    userId: string,
    fileName: string,
    sheet: Sheet,
    options: { dryRun: boolean; mode: Mode },
  ): Promise<ImportReport> {
    const kind: ImportKind = 'chart-of-accounts';
    const parsed = this.parseSpecialRows(sheet, kind);
    const errors = [...parsed.errors];
    const preview: RowOutcome[] = [];
    type AccountImportRow = {
      rowNumber: number;
      code: string;
      nameEn: string;
      nameAr: string;
      type: AccountType;
      parentCode: string | null;
      isPostable: boolean | null;
      isActive: boolean;
      currency: string | null;
      description: string | null;
    };
    const accountRows = new Map<string, AccountImportRow>();
    const eightDigit = (await loadAccountCodeScheme(this.prisma as never, companyId)) === 'EIGHT_DIGIT';
    const seen = new Set<string>();

    for (const row of parsed.rows) {
      const code = row.values.code?.trim() ?? '';
      if (!/^[A-Za-z0-9_.-]{1,50}$/.test(code)) {
        errors.push({ row: row.rowNumber, column: 'Code', message: 'Code must contain 1–50 letters, digits, dots, dashes or underscores' });
        continue;
      }
      if (seen.has(code)) {
        errors.push({ row: row.rowNumber, column: 'Code', message: `Code "${code}" appears more than once in this file` });
        continue;
      }
      seen.add(code);
      const currency = row.values.currency?.trim().toUpperCase() || null;
      if (currency && !/^[A-Z]{3}$/.test(currency)) {
        errors.push({ row: row.rowNumber, column: 'Currency', message: 'Currency must be a three-letter code such as EGP' });
        continue;
      }
      const nameEn = row.values.nameen || row.values.namear;
      const nameAr = row.values.namear || row.values.nameen;
      if (!nameEn || !nameAr) {
        errors.push({ row: row.rowNumber, column: 'Name', message: 'Provide an Arabic or English name' });
        continue;
      }
      accountRows.set(code, {
        rowNumber: row.rowNumber,
        code,
        nameEn,
        nameAr,
        type: row.values.type as AccountType,
        parentCode: row.values.parentcode?.trim() || null,
        isPostable: row.values.ispostable === undefined ? null : row.values.ispostable === 'true',
        isActive: row.values.isactive !== 'false',
        currency,
        description: row.values.description?.trim() || null,
      });
    }

    if (sheet.rows.length === 0) {
      errors.push({ row: 0, column: 'File', message: 'The spreadsheet has no account rows' });
    }

    const codes = [...new Set([
      ...accountRows.keys(),
      ...[...accountRows.values()].map((row) => row.parentCode).filter((code): code is string => Boolean(code)),
    ])];
    const existingRows = codes.length === 0
      ? []
      : await this.prisma.account.findMany({
          where: { companyId, code: { in: codes } },
          select: { id: true, code: true, type: true, parentId: true, isPostable: true, isActive: true, deletedAt: true },
        });
    const existing = new Map(existingRows.map((account) => [account.code, account]));
    const newRows = new Map<string, AccountImportRow>();

    for (const [code, row] of accountRows) {
      const old = existing.get(code);
      if (old?.deletedAt) {
        errors.push({ row: row.rowNumber, column: 'Code', message: `Code "${code}" is reserved by a deleted account and cannot be reused` });
        continue;
      }
      if (old) {
        preview.push({ row: row.rowNumber, code, action: 'skipped' });
        continue;
      }
      newRows.set(code, row);
    }

    for (const row of newRows.values()) {
      if (!row.parentCode) continue;
      const fileParent = newRows.get(row.parentCode);
      const dbParent = existing.get(row.parentCode);
      if (!fileParent && (!dbParent || dbParent.deletedAt)) {
        errors.push({ row: row.rowNumber, column: 'Parent code', message: `Parent account "${row.parentCode}" does not exist in this company or this file` });
        continue;
      }
      const parentType = fileParent?.type ?? dbParent?.type;
      const parentActive = fileParent?.isActive ?? dbParent?.isActive;
      if (parentType !== row.type) {
        errors.push({ row: row.rowNumber, column: 'Parent code', message: 'A sub-account must have the same type as its parent' });
      }
      if (!parentActive) {
        errors.push({ row: row.rowNumber, column: 'Parent code', message: `Parent account "${row.parentCode}" is inactive` });
      }
    }

    // An eight digit company only accepts codes that follow the 2/4/6/8 rule,
    // with entries on the 8-digit level alone.
    if (eightDigit) {
      for (const row of newRows.values()) {
        const parentCode = row.parentCode;
        const problem = eightDigitViolation({
          code: row.code,
          parentCode,
          isPostable: row.isPostable ?? row.code.length === 8,
        });
        if (problem) {
          errors.push({ row: row.rowNumber, column: 'Code', message: problem });
        }
      }
    }

    // Follow parent links among new rows to catch self references and cycles
    // before any account is written.
    for (const row of newRows.values()) {
      const path: string[] = [];
      const visited = new Set<string>();
      let code: string | null = row.code;
      while (code && newRows.has(code)) {
        if (visited.has(code)) {
          errors.push({ row: row.rowNumber, column: 'Parent code', message: 'The parent hierarchy contains a cycle' });
          break;
        }
        visited.add(code);
        path.push(code);
        code = newRows.get(code)?.parentCode ?? null;
      }
    }

    if (errors.length === 0) {
      for (const row of newRows.values()) {
        preview.push({ row: row.rowNumber, code: row.code, action: 'created' });
      }
    }

    if (!options.dryRun && errors.length === 0 && newRows.size > 0) {
      await this.prisma.$transaction(async (tx) => {
        await lockChart(tx, companyId);
        const current = await tx.account.findMany({
          where: { companyId, code: { in: codes } },
          select: { id: true, code: true, type: true, parentId: true, isPostable: true, isActive: true, deletedAt: true },
        });
        const currentByCode = new Map(current.map((account) => [account.code, account]));
        // The preview ran outside this transaction. A chart edit could have
        // retired or changed a parent before the lock was acquired.
        for (const row of newRows.values()) {
          if (!row.parentCode || newRows.has(row.parentCode)) continue;
          const parent = currentByCode.get(row.parentCode);
          if (!parent || parent.deletedAt || !parent.isActive || parent.type !== row.type) {
            throw new BadRequestException({ code: 'IMPORT_PARENT_CHANGED', message: 'An account parent changed while this workbook was being imported. Read it again and retry.' });
          }
        }
        for (const row of newRows.values()) {
          if (currentByCode.has(row.code)) {
            throw new BadRequestException({ code: 'IMPORT_ACCOUNT_CHANGED', message: `Account code "${row.code}" changed while this workbook was being imported. Read it again and retry.`, params: { code: row.code } });
          }
        }
        const idByCode = new Map<string, string>();
        for (const account of current) {
          if (!account.deletedAt) idByCode.set(account.code, account.id);
        }
        const remaining = new Map(newRows);
        while (remaining.size > 0) {
          let progressed = false;
          for (const [code, row] of [...remaining]) {
            const parentId = row.parentCode ? idByCode.get(row.parentCode) : null;
            if (row.parentCode && !parentId) continue;
            const created = await tx.account.create({
              data: {
                companyId,
                code: row.code,
                nameEn: row.nameEn,
                nameAr: row.nameAr,
                type: row.type,
                parentId: parentId ?? null,
                isPostable: row.isPostable ?? (eightDigit ? row.code.length === 8 : Boolean(parentId)),
                isActive: row.isActive,
                currency: row.currency,
                description: row.description,
                createdBy: userId,
                updatedBy: userId,
              },
              select: { id: true },
            });
            idByCode.set(code, created.id);
            remaining.delete(code);
            progressed = true;

            if (parentId) {
              const parent = currentByCode.get(row.parentCode as string);
              const parentIsPostable = parent
                ? parent.isPostable
                : newRows.get(row.parentCode as string)?.isPostable ?? true;
              if (parentIsPostable) {
                const movements = await tx.journalLine.count({ where: { accountId: parentId } });
                if (movements > 0) {
                  throw new BadRequestException({ code: 'IMPORT_PARENT_HAS_MOVEMENTS', message: `Parent account "${row.parentCode}" already has ledger movements and cannot become a grouping account. Nothing was imported.` });
                }
                await tx.account.update({
                  where: { id: parentId },
                  data: { isPostable: false, updatedBy: userId },
                });
              }
            }
          }
          if (!progressed) {
            throw new BadRequestException({ code: 'IMPORT_HIERARCHY', message: 'The parent hierarchy changed or contains an unresolved cycle. Nothing was imported.' });
          }
        }
      });

      await this.audit.record({
        companyId,
        userId,
        action: 'IMPORT',
        entity: 'accounts',
        entityId: null,
        after: { fileName, created: newRows.size, skipped: preview.filter((row) => row.action === 'skipped').length },
      });
    }

    if (!options.dryRun && errors.length > 0) {
      return this.emptyAccountingReport(kind, fileName, options, sheet.rows.length, errors, parsed.unknownColumns);
    }

    return {
      kind,
      dryRun: options.dryRun,
      mode: options.mode,
      fileName,
      totalRows: sheet.rows.length,
      created: newRows.size,
      updated: 0,
      skipped: preview.filter((row) => row.action === 'skipped').length,
      errors,
      preview: preview.slice(0, 50),
      unknownColumns: parsed.unknownColumns,
      validRows: newRows.size,
    };
  }

  private async runOpeningBalances(
    companyId: string,
    assignedBranchId: string | null,
    userId: string,
    fileName: string,
    sheet: Sheet,
    options: { dryRun: boolean; mode: Mode },
    fileBuffer: Buffer,
    canImportAcrossBranches: boolean,
  ): Promise<ImportReport> {
    const kind: ImportKind = 'opening-balances';
    const parsed = this.parseSpecialRows(sheet, kind);
    const errors = [...parsed.errors];
    const rows = parsed.rows;
    const emptyReport = () =>
      this.emptyAccountingReport(kind, fileName, options, sheet.rows.length, errors, parsed.unknownColumns);

    if (sheet.rows.length === 0) {
      errors.push({ row: 0, column: 'File', message: 'The spreadsheet has no opening-balance lines' });
    }
    if (sheet.rows.length > 5000) {
      errors.push({ row: 0, column: 'File', message: 'An opening-balance import may contain at most 5,000 lines' });
    }
    if (rows.length < 2) {
      errors.push({ row: 0, column: 'File', message: 'An opening balance needs at least two valid lines' });
    }
    if (errors.length > 0) return emptyReport();

    const distinct = (key: string) => new Set(rows.map((row) => row.values[key]?.trim() ?? ''));
    const dates = distinct('asofdate');
    const branchCodes = distinct('branchcode');
    const warehouseCodes = distinct('warehousecode');
    if (dates.size !== 1) {
      errors.push({ row: 0, column: 'As-of date', message: 'All lines must use the same as-of date' });
    }
    if (branchCodes.size !== 1) {
      errors.push({ row: 0, column: 'Branch code', message: 'All lines must use the same branch, or leave the branch blank on every line' });
    }
    if (warehouseCodes.size !== 1) {
      errors.push({ row: 0, column: 'Warehouse code', message: 'All lines must use the same warehouse, or leave the warehouse blank on every line' });
    }
    const asOfDate = this.importDate(rows[0]?.values.asofdate ?? '');
    if (!asOfDate) {
      errors.push({ row: rows[0]?.rowNumber ?? 1, column: 'As-of date', message: 'Use a valid date in YYYY-MM-DD format' });
    }
    if (errors.length > 0) return emptyReport();

    const branchCode = [...branchCodes][0] ?? '';
    const branch = branchCode
      ? await this.prisma.branch.findFirst({
          where: { companyId, code: branchCode, deletedAt: null },
          select: { id: true, code: true, isActive: true },
        })
      : assignedBranchId
        ? await this.prisma.branch.findFirst({
            where: { id: assignedBranchId, companyId, deletedAt: null },
            select: { id: true, code: true, isActive: true },
          })
        : null;
    if (!branch) {
      errors.push({ row: rows[0]?.rowNumber ?? 1, column: 'Branch code', message: branchCode ? `Branch "${branchCode}" does not exist in this company` : 'Select a branch or assign one to the current user' });
    } else if (!branch.isActive) {
      errors.push({ row: rows[0]?.rowNumber ?? 1, column: 'Branch code', message: `Branch "${branch.code}" is inactive` });
    } else if (
      assignedBranchId &&
      !canImportAcrossBranches &&
      branch.id !== assignedBranchId
    ) {
      errors.push({
        row: rows[0]?.rowNumber ?? 1,
        column: 'Branch code',
        message: `Branch "${branch.code}" is outside your assigned branch.`,
      });
    }

    const warehouseCode = [...warehouseCodes][0] ?? '';
    let warehouseId: string | undefined;
    if (branch && warehouseCode) {
      const warehouse = await this.prisma.warehouse.findFirst({
        where: { companyId, branchId: branch.id, code: warehouseCode, deletedAt: null },
        select: { id: true, code: true, isActive: true },
      });
      if (!warehouse) {
        errors.push({ row: rows[0]?.rowNumber ?? 1, column: 'Warehouse code', message: `Warehouse "${warehouseCode}" does not exist in branch "${branch.code}"` });
      } else if (!warehouse.isActive) {
        errors.push({ row: rows[0]?.rowNumber ?? 1, column: 'Warehouse code', message: `Warehouse "${warehouseCode}" is inactive` });
      } else {
        warehouseId = warehouse.id;
      }
    }

    const accountCodes = [...new Set(rows.map((row) => row.values.accountcode))];
    const itemCodes = [...new Set(rows.map((row) => row.values.itemcode).filter(Boolean))];
    const customerCodes = [...new Set(rows.map((row) => row.values.customercode).filter(Boolean))];
    const supplierCodes = [...new Set(rows.map((row) => row.values.suppliercode).filter(Boolean))];
    const [accounts, items, customers, suppliers, inventoryAccount] = await Promise.all([
      this.prisma.account.findMany({
        where: { companyId, code: { in: accountCodes }, deletedAt: null },
        select: { id: true, code: true, isPostable: true, isActive: true },
      }),
      itemCodes.length
        ? this.prisma.item.findMany({
            where: { companyId, code: { in: itemCodes }, deletedAt: null },
            select: { id: true, code: true, isStockTracked: true },
          })
        : Promise.resolve([]),
      customerCodes.length
        ? this.prisma.customer.findMany({
            where: { companyId, code: { in: customerCodes }, deletedAt: null },
            select: { id: true, code: true },
          })
        : Promise.resolve([]),
      supplierCodes.length
        ? this.prisma.supplier.findMany({
            where: { companyId, code: { in: supplierCodes }, deletedAt: null },
            select: { id: true, code: true },
          })
        : Promise.resolve([]),
      itemCodes.length
        ? this.prisma.account.findFirst({
            where: { companyId, code: await roleCodeFor(this.prisma, companyId, 'inventory'), deletedAt: null },
            select: { id: true },
          })
        : Promise.resolve(null),
    ]);
    const accountByCode = new Map(accounts.map((account) => [account.code, account]));
    const itemByCode = new Map(items.map((item) => [item.code, item]));
    const customerByCode = new Map(customers.map((customer) => [customer.code, customer]));
    const supplierByCode = new Map(suppliers.map((supplier) => [supplier.code, supplier]));
    const preparedLines: Array<Record<string, string | undefined>> = [];
    const seenStockItems = new Map<string, number>();
    let totalDebit = new Prisma.Decimal(0);
    let totalCredit = new Prisma.Decimal(0);

    for (const row of rows) {
      const values = row.values;
      const account = accountByCode.get(values.accountcode);
      if (!account) {
        errors.push({ row: row.rowNumber, column: 'Account code', message: `Account "${values.accountcode}" does not exist in this company` });
      } else if (!account.isActive || !account.isPostable) {
        errors.push({ row: row.rowNumber, column: 'Account code', message: `Account "${values.accountcode}" is inactive or cannot receive postings` });
      }
      const itemCode = values.itemcode?.trim() ?? '';
      const item = itemCode ? itemByCode.get(itemCode) : undefined;
      if (itemCode && !item) {
        errors.push({ row: row.rowNumber, column: 'Item code', message: `Item "${itemCode}" does not exist in this company` });
      }
      const customerCode = values.customercode?.trim() ?? '';
      const customer = customerCode ? customerByCode.get(customerCode) : undefined;
      if (customerCode && !customer) {
        errors.push({ row: row.rowNumber, column: 'Customer code', message: `Customer "${customerCode}" does not exist in this company` });
      }
      const supplierCode = values.suppliercode?.trim() ?? '';
      const supplier = supplierCode ? supplierByCode.get(supplierCode) : undefined;
      if (supplierCode && !supplier) {
        errors.push({ row: row.rowNumber, column: 'Supplier code', message: `Supplier "${supplierCode}" does not exist in this company` });
      }

      const debit = new Prisma.Decimal(values.debit || '0').toDecimalPlaces(4);
      const credit = new Prisma.Decimal(values.credit || '0').toDecimalPlaces(4);
      if (debit.isNegative() || credit.isNegative()) {
        errors.push({ row: row.rowNumber, column: 'Debit/Credit', message: 'Debit and credit amounts cannot be negative' });
      }
      if (debit.isZero() && credit.isZero()) {
        errors.push({ row: row.rowNumber, column: 'Debit/Credit', message: 'Each line needs either a debit or a credit' });
      }
      if (!debit.isZero() && !credit.isZero()) {
        errors.push({ row: row.rowNumber, column: 'Debit/Credit', message: 'A line cannot contain both a debit and a credit' });
      }

      const hasQuantity = Boolean(values.quantity);
      const hasUnitCost = Boolean(values.unitcost);
      if (!item && (hasQuantity || hasUnitCost)) {
        errors.push({ row: row.rowNumber, column: 'Item code', message: 'Quantity and unit cost require an item code' });
      }
      let quantity: Prisma.Decimal | null = null;
      let unitCost: Prisma.Decimal | null = null;
      if (item?.isStockTracked) {
        const previousRow = seenStockItems.get(item.id);
        if (previousRow !== undefined) {
          errors.push({
            row: row.rowNumber,
            column: 'Item code',
            message: `Stock item "${itemCode}" is repeated on rows ${previousRow} and ${row.rowNumber}; consolidate its quantity and cost into one line`,
          });
        } else {
          seenStockItems.set(item.id, row.rowNumber);
        }
        if (!hasQuantity || !hasUnitCost) {
          errors.push({ row: row.rowNumber, column: 'Quantity / Unit cost', message: 'A stock item needs both quantity and unit cost' });
        } else {
          quantity = new Prisma.Decimal(values.quantity as string).toDecimalPlaces(4);
          unitCost = new Prisma.Decimal(values.unitcost as string).toDecimalPlaces(4);
          if (!quantity.greaterThan(0)) {
            errors.push({ row: row.rowNumber, column: 'Quantity', message: 'Stock quantity must be greater than zero' });
          }
          if (unitCost.isNegative()) {
            errors.push({ row: row.rowNumber, column: 'Unit cost', message: 'Unit cost cannot be negative' });
          }
          if (!debit.equals(quantity.mul(unitCost).toDecimalPlaces(4))) {
            errors.push({ row: row.rowNumber, column: 'Debit', message: 'Debit must equal quantity × unit cost for a stock line' });
          }
          if (!inventoryAccount || account?.id !== inventoryAccount.id) {
            errors.push({ row: row.rowNumber, column: 'Account code', message: 'Stock opening lines must use the company inventory account (1104)' });
          }
        }
      } else if (item && (hasQuantity || hasUnitCost)) {
        errors.push({ row: row.rowNumber, column: 'Quantity / Unit cost', message: 'Non-stock items cannot carry opening quantity or cost' });
      }

      totalDebit = totalDebit.plus(debit);
      totalCredit = totalCredit.plus(credit);
      if (account && (!itemCode || item) && (!customerCode || customer) && (!supplierCode || supplier)) {
        preparedLines.push({
          accountId: account.id,
          debit: debit.toFixed(4),
          credit: credit.toFixed(4),
          customerId: customer?.id,
          supplierId: supplier?.id,
          itemId: item?.id,
          quantity: quantity?.toFixed(4),
          unitCost: unitCost?.toFixed(4),
          description: values.description?.trim() || undefined,
        });
      }
    }

    if (!totalDebit.equals(totalCredit)) {
      errors.push({
        row: 0,
        column: 'Debit/Credit',
        message: `The workbook is not balanced: debit ${totalDebit.toFixed(4)} does not equal credit ${totalCredit.toFixed(4)}`,
      });
    }
    if (errors.length > 0 || !branch || !asOfDate) return emptyReport();

    const fingerprint = createHash('sha256').update(fileBuffer).digest('hex');
    const outcome: RowOutcome = {
      row: rows[0]?.rowNumber ?? 1,
      code: 'Opening balance draft',
      action: 'created',
    };
    const replayReport = (existing: { id: string; documentNumber: string; status: string }): ImportReport => ({
      kind,
      dryRun: options.dryRun,
      mode: options.mode,
      fileName,
      totalRows: sheet.rows.length,
      created: 0,
      updated: 0,
      skipped: 1,
      errors: [],
      preview: [{ ...outcome, action: 'skipped' }],
      unknownColumns: parsed.unknownColumns,
      validRows: rows.length,
      draft: { id: existing.id, documentNumber: existing.documentNumber, status: existing.status },
    });
    const findExistingImport = () => this.prisma.openingBalance.findFirst({
      where: { companyId, importFingerprint: fingerprint },
      select: { id: true, documentNumber: true, status: true },
    });

    const previousImport = await findExistingImport();
    if (previousImport) return replayReport(previousImport);

    let draft: ImportReport['draft'];
    if (!options.dryRun) {
      let created: { id: string; documentNumber: string; status: string };
      try {
        created = await this.openingBalances.create(companyId, assignedBranchId, userId, {
          asOfDate,
          branchId: branch.id,
          warehouseId,
          description: `Imported from ${fileName}`,
          importFingerprint: fingerprint,
          lines: preparedLines as never,
        });
      } catch (error) {
        // The database's unique company/fingerprint index closes the race
        // between two simultaneous retries. Return the committed document
        // instead of asking the user to retry an already successful import.
        const isUniqueViolation = typeof error === 'object' && error !== null &&
          'code' in error && (error as { code?: unknown }).code === 'P2002';
        if (!isUniqueViolation) throw error;
        const concurrentImport = await findExistingImport();
        if (!concurrentImport) throw error;
        return replayReport(concurrentImport);
      }
      draft = { id: created.id, documentNumber: created.documentNumber, status: created.status };
      await this.audit.record({
        companyId,
        userId,
        action: 'IMPORT',
        entity: 'opening_balances',
        entityId: created.id,
        after: { fileName, documentNumber: created.documentNumber, lineCount: preparedLines.length },
      });
    }

    return {
      kind,
      dryRun: options.dryRun,
      mode: options.mode,
      fileName,
      totalRows: sheet.rows.length,
      created: 1,
      updated: 0,
      skipped: 0,
      errors,
      preview: [outcome],
      unknownColumns: parsed.unknownColumns,
      validRows: rows.length,
      draft,
    };
  }

  private importDate(value: string): string | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const date = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null;
    return value;
  }

  // ───────────────────────────────────────────────────── the writers

  /// Codes of deleted records. The database keeps them unique, so a file that reuses one would fail at the commit.
  private async retiredCodes(kind: ImportKind, companyId: string): Promise<Set<string>> {
    const where = { companyId, deletedAt: { not: null } };
    const rows =
      kind === 'customers'
        ? await this.prisma.customer.findMany({ where, select: { code: true } })
        : kind === 'suppliers'
          ? await this.prisma.supplier.findMany({ where, select: { code: true } })
          : await this.prisma.item.findMany({ where, select: { code: true } });
    // Item codes compare without case, the same rule the item screen applies.
    return new Set(rows.map((row) => (kind === 'items' ? row.code.toLowerCase() : row.code)));
  }

  /// The company's category codes, lowercased, so a file can name a category
  /// the way it names an item.
  private async categoryIdsByCode(companyId: string): Promise<Map<string, string>> {
    const rows = await this.prisma.itemCategory.findMany({
      where: { companyId, deletedAt: null },
      select: { id: true, code: true },
    });
    const map = new Map<string, string>();
    for (const row of rows) {
      const key = row.code.trim().toLowerCase();
      if (!map.has(key)) map.set(key, row.id);
    }
    return map;
  }

  /// A barcode belongs to one item. The screen refuses to hand one that is
  /// already taken; the file must refuse it too, or a scan resolves to
  /// whichever row was written last.
  private async assertBarcodeFree(
    tx: Prisma.TransactionClient,
    companyId: string,
    barcode: string,
    itemId: string | null,
  ): Promise<void> {
    const taken = await tx.item.findFirst({
      where: {
        companyId,
        barcode,
        deletedAt: null,
        ...(itemId ? { id: { not: itemId } } : {}),
      },
      select: { code: true },
    });
    if (!taken) return;
    throw new BadRequestException({
      code: 'BARCODE_TAKEN_ITEM',
      params: { barcode, code: taken.code },
      message: `الباركود ${barcode} مسجّل بالفعل على الصنف ${taken.code}. احذفه من ذلك الصنف أو اكتب باركودًا آخر، ثم أعد الرفع. / ` +
        `Barcode ${barcode} is already assigned to item ${taken.code}. Remove it there or use another barcode, then upload again.`,
    });
  }

  private async existingCodes(
    kind: ImportKind,
    companyId: string,
  ): Promise<Map<string, string>> {
    const rows =
      kind === 'customers'
        ? await this.prisma.customer.findMany({
            where: { companyId, deletedAt: null },
            select: { id: true, code: true },
          })
        : kind === 'suppliers'
          ? await this.prisma.supplier.findMany({
              where: { companyId, deletedAt: null },
              select: { id: true, code: true },
            })
          : await this.prisma.item.findMany({
              where: { companyId, deletedAt: null },
              select: { id: true, code: true },
            });

    // Item codes compare without case, the same rule the item screen
    // applies; party codes keep their literal comparison.
    return new Map(rows.map((row) => [kind === 'items' ? row.code.toLowerCase() : row.code, row.id]));
  }

  private decimal(value: string | undefined): Prisma.Decimal | undefined {
    return value === undefined ? undefined : new Prisma.Decimal(value);
  }

  private boolean(value: string | undefined): boolean | undefined {
    if (value === undefined) return undefined;
    return this.truthy(value) === 'true';
  }

  /// "yes", "y", "true", "1", "نعم" and "صح" all mean the same thing to a
  /// person filling in a spreadsheet.
  private truthy(value: string): string {
    const text = value.trim().toLowerCase();
    if (['true', 'yes', 'y', '1', 'نعم', 'صح', 'ايوه', 'أيوه'].includes(text)) {
      return 'true';
    }
    if (['false', 'no', 'n', '0', 'لا', 'خطأ', 'غلط'].includes(text)) {
      return 'false';
    }
    return 'true';
  }

  private async createOne(
    tx: Prisma.TransactionClient,
    kind: ImportKind,
    companyId: string,
    values: Record<string, string>,
    categoryId?: string,
  ): Promise<void> {
    // Both names are NOT NULL in the database. A file that carries only one of
    // them still imports: the name it has is used for both, which is what a
    // person would do by hand rather than leave a blank.
    const arabicName = values.namear || values.nameen;
    const englishName = values.nameen || values.namear;

    if (kind === 'items') {
      if (values.barcode) await this.assertBarcodeFree(tx, companyId, values.barcode, null);
      const created = await tx.item.create({
        data: {
          companyId,
          code: values.code,
          nameEn: englishName,
          nameAr: arabicName,
          // The screen's default, so an imported item and a typed item read
          // the same; after the first movement the unit is locked (530).
          unit: values.unit ?? 'unit',
          salePrice: this.decimal(values.saleprice) ?? new Prisma.Decimal(0),
          // Null means "no catalogue price is known", not a zero cost: the
          // ledger never values stock from this column.
          purchasePrice: this.decimal(values.purchaseprice) ?? null,
          reorderLevel: this.decimal(values.reorderlevel) ?? new Prisma.Decimal(0),
          barcode: values.barcode ?? null,
          categoryId: categoryId ?? null,
          taxRate: this.decimal(values.taxrate) ?? null,
          isStockTracked: this.boolean(values.isstocktracked) ?? true,
          notes: values.notes ?? null,
        },
      });
      // Every item carries a factor-1 row naming its base unit: the units
      // screen, the scan resolver and the packing table all read that row, and
      // an item created without one opens an empty catalogue. The item path
      // writes it, so the import path must write it too.
      await tx.itemUnit.create({
        data: {
          itemId: created.id,
          unit: created.unit,
          factor: new Prisma.Decimal(1),
          isActive: true,
        },
      });
      return;
    }

    const shared = {
      companyId,
      code: values.code,
      nameEn: englishName,
      nameAr: arabicName,
      phone: values.phone ?? null,
      email: values.email ?? null,
      taxNumber: values.taxnumber ?? null,
      address: values.address ?? null,
      notes: values.notes ?? null,
    };

    if (kind === 'customers') {
      const creditLimit = this.decimal(values.creditlimit);
      await tx.customer.create({
        data: {
          ...shared,
          // An absent cell means no limit was given, which is not the same as
          // a limit of zero.
          ...(creditLimit ? { creditLimit } : {}),
        },
      });
    } else {
      await tx.supplier.create({ data: shared });
    }
  }

  /// Only updates supplied values. An explicit blank tax cell can also supply
  /// zero, according to the import policy used when preparing the row.
  ///
  /// The row is matched to its record by id, from the map the preview already
  /// built: two old items whose codes differ only in case must not both take
  /// it. The record is read before it is written - the history check needs the
  /// unit it is about to replace, and the trail needs the values it is about to
  /// overwrite.
  private async updateOne(
    tx: Prisma.TransactionClient,
    kind: ImportKind,
    companyId: string,
    code: string,
    values: Record<string, string>,
    changes?: ImportChange[],
    recordId?: string,
    categoryId?: string,
  ): Promise<void> {
    if (kind === 'items') {
      const current = await tx.item.findFirst({
        where: recordId
          ? { id: recordId }
          : { companyId, code: { equals: code, mode: 'insensitive' } },
        select: {
          id: true,
          code: true,
          nameEn: true,
          nameAr: true,
          unit: true,
          salePrice: true,
          purchasePrice: true,
          reorderLevel: true,
          barcode: true,
          categoryId: true,
          taxRate: true,
          isStockTracked: true,
          notes: true,
        },
      });
      if (!current) {
        throw new BadRequestException({
          code: 'IMPORT_ROW_VANISHED',
          message: `الصنف اتشال من الملف قبل الحفظ. أعد تحميل الملف وجرّب تاني. لم يُحفظ شيء. / Item ${code} no longer exists. Nothing was saved; run the preview again.`,
          params: { code },
        });
      }

      // The item screen refuses these two changes once stock exists (the unit would re-read every stored
      // quantity; tracking would orphan the balances). A spreadsheet must not be a way around that, so the
      // rule is the screen's own, from base-unit-history.ts: both paths refuse the same cases, with the
      // same message, and the item code in it.
      const unitMoved = Boolean(values.unit) && values.unit !== current.unit;
      const trackingMoved =
        values.isstocktracked !== undefined && this.boolean(values.isstocktracked) !== current.isStockTracked;
      if (unitMoved) {
        await assertBaseUnitMayChange(tx, companyId, current.id, current.unit, values.unit, code);
      }
      if (trackingMoved) {
        await assertStockTrackingMayChange(tx, companyId, current.id, code);
      }

      const data: Prisma.ItemUpdateInput = {};
      if (values.nameen) data.nameEn = values.nameen;
      if (values.namear) data.nameAr = values.namear;
      if (values.unit) data.unit = values.unit;
      if (values.saleprice !== undefined) {
        data.salePrice = this.decimal(values.saleprice);
      }
      if (values.purchaseprice !== undefined) {
        data.purchasePrice = this.decimal(values.purchaseprice);
      }
      if (values.reorderlevel !== undefined) {
        data.reorderLevel = this.decimal(values.reorderlevel);
      }
      if (values.barcode !== undefined) {
        await this.assertBarcodeFree(tx, companyId, values.barcode, current.id);
        data.barcode = values.barcode;
      }
      if (categoryId) data.category = { connect: { id: categoryId } };
      if (values.taxrate !== undefined) data.taxRate = this.decimal(values.taxrate);
      if (values.isstocktracked !== undefined) {
        data.isStockTracked = this.boolean(values.isstocktracked);
      }
      if (values.notes) data.notes = values.notes;

      // The factor-1 row names the same unit as the item. Renaming one without
      // the other leaves the units screen, the packing table and the scan
      // resolver reading the old name for stock that is now counted in the new
      // one.
      if (unitMoved) {
        await tx.itemUnit.updateMany({
          where: { itemId: current.id, factor: new Prisma.Decimal(1) },
          data: { unit: values.unit },
        });
      }

      await tx.item.update({ where: { id: current.id }, data });
      this.collectChanges(
        changes,
        current.code,
        current as unknown as Record<string, unknown>,
        data as Record<string, unknown>,
      );
      return;
    }

    const table = kind === 'customers' ? 'customer' : 'supplier';
    const data: Record<string, unknown> = {};
    if (values.nameen) data.nameEn = values.nameen;
    if (values.namear) data.nameAr = values.namear;
    if (values.phone) data.phone = values.phone;
    if (values.email) data.email = values.email;
    if (values.taxnumber) data.taxNumber = values.taxnumber;
    if (values.address) data.address = values.address;
    if (values.notes) data.notes = values.notes;
    if (kind === 'customers' && values.creditlimit !== undefined) {
      data.creditLimit = this.decimal(values.creditlimit);
    }

    if (table === 'customer') {
      const current = await tx.customer.findFirst({
        where: recordId ? { id: recordId } : { companyId, code },
        select: {
          id: true,
          nameEn: true,
          nameAr: true,
          phone: true,
          email: true,
          taxNumber: true,
          address: true,
          notes: true,
          creditLimit: true,
        },
      });
      if (!current) {
        throw new BadRequestException({
          code: 'IMPORT_ROW_VANISHED',
          message: `العميل اتشال من الملف قبل الحفظ. أعد تحميل الملف وجرّب تاني. لم يُحفظ شيء. / Customer ${code} no longer exists. Nothing was saved; run the preview again.`,
          params: { code },
        });
      }
      await tx.customer.update({ where: { id: current.id }, data: data as Prisma.CustomerUpdateInput });
      this.collectChanges(changes, code, current as unknown as Record<string, unknown>, data);
    } else {
      const current = await tx.supplier.findFirst({
        where: recordId ? { id: recordId } : { companyId, code },
        select: {
          id: true,
          nameEn: true,
          nameAr: true,
          phone: true,
          email: true,
          taxNumber: true,
          address: true,
          notes: true,
        },
      });
      if (!current) {
        throw new BadRequestException({
          code: 'IMPORT_ROW_VANISHED',
          message: `المورد اتشال من الملف قبل الحفظ. أعد تحميل الملف وجرّب تاني. لم يُحفظ شيء. / Supplier ${code} no longer exists. Nothing was saved; run the preview again.`,
          params: { code },
        });
      }
      await tx.supplier.update({ where: { id: current.id }, data: data as Prisma.SupplierUpdateInput });
      this.collectChanges(changes, code, current as unknown as Record<string, unknown>, data);
    }
  }

  /// The fields a row actually changes, for the import's audit record.
  ///
  /// A trail that says only "updated: 40" cannot answer "who changed this
  /// price, and from what". The trail carries the record code and both sides of
  /// every value it moved; a large file is capped by the caller so the record
  /// stays readable.
  private collectChanges(
    changes: ImportChange[] | undefined,
    code: string,
    before: Record<string, unknown>,
    after: Record<string, unknown>,
  ): void {
    if (!changes) return;
    const text = (value: unknown): string | null =>
      value === null || value === undefined ? null : String(value);
    const fields: Record<string, { before: string | null; after: string | null }> = {};
    for (const [key, next] of Object.entries(after)) {
      if (next === undefined) continue;
      const from = text(before[key]);
      const to = text(next);
      if (from !== to) fields[key] = { before: from, after: to };
    }
    if (Object.keys(fields).length > 0) changes.push({ code, fields });
  }
}
