import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuthUser } from '../common/decorators/current-user.decorator';
import { PrismaService } from '../common/prisma/prisma.service';
import { ACCOUNT_CODES, AccountKey, AccountMapService } from '../modules/accounting/account-map.service';
import { CreateJournalEntryDto } from '../modules/accounting/dto/create-journal-entry.dto';
import { JournalEntriesService } from '../modules/accounting/journal-entries.service';
import { BatchesService } from '../modules/inventory/batches.service';
import { StockDocumentsService } from '../modules/inventory/stock-documents.service';
import { SalesInvoicesService } from '../modules/sales/sales-invoices.service';
import { CreateSalesInvoiceDto } from '../modules/sales/dto/sales-invoice.dto';
import { PluginFailure } from './plugin-runtime';
import { InstalledPlugin } from './plugin-store';

/**
 * The core operations an add-on may ask the program to perform.
 *
 * An add-on's own queries run inside its own schema, which is what keeps its
 * data apart from the books. The other half of that promise is here: when an
 * add-on genuinely needs something from the core - posting the journal entry a
 * completed production order produces, moving spare parts out of a warehouse,
 * raising the customer's invoice - it asks the program to do it, and the
 * program applies every rule it already has: balance, postable and active
 * accounts, control accounts, closed periods, approval policy, stock valuation,
 * credit limit and tax.
 *
 * Two gates before anything runs. The add-on must have declared the capability
 * in its manifest, and the person signed in must hold the core permission the
 * operation needs. An add-on cannot widen either one at runtime.
 */
export interface PluginJournalLine {
  /** A role from the core account map, e.g. `workInProgress`. */
  accountRole?: string;
  /** Or an explicit code from this company's chart, e.g. `1106`. */
  accountCode?: string;
  debit?: string;
  credit?: string;
  description?: string;
}

export interface PluginJournalRequest {
  entryDate: string;
  description?: string;
  lines: PluginJournalLine[];
}

export interface PluginJournalResult {
  id: string;
  number: string;
  status: 'posted' | 'draft';
  /** True when the company's policy keeps the entry waiting for approval. */
  needsApproval: boolean;
  totalDebit: string;
  totalCredit: string;
}

/** How much of an item the company has, as the program itself keeps it. */
export interface PluginItemAvailability {
  itemId: string;
  quantity: string;
  value: string;
}

/**
 * The lot goods were made in.
 *
 * An item the program tracks by batch enters stock through a lot, never as a
 * bare quantity. An add-on that makes such an item records the lot first and
 * then moves the goods, which is exactly what the program's own purchase
 * invoice does.
 */
export interface PluginLotRequest {
  itemId: string;
  warehouseId?: string;
  batchNumber?: string;
  productionDate?: string;
  expiryDate?: string;
  quantity: string;
  unitCost?: string;
  date: string;
  /**
   * The add-on document this lot came from, so the lot can be traced back to it
   * on the program's own lot card. The type is the add-on's own word for what it
   * made the goods on - `PRODUCTION_ORDER` for a production order - and the id
   * and number are the add-on's, which the program keeps as given.
   */
  sourceType?: string;
  sourceId?: string;
  sourceNumber?: string;
}

export interface PluginLotResult {
  batchId: string;
  batchNumber: string;
}

/** A warehouse an add-on may name on a movement, as the program knows it. */
export interface PluginWarehouseLookup {
  id: string;
  code: string;
  nameAr: string;
}

/** A customer as the add-on may see them: enough to name them on a document. */
export interface PluginCustomerLookup {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
}

/** An item as the add-on may see it: enough to price a spare part, and to know
 * before anything moves whether the program will accept the movement at all. */
/// An account an add-on may post to, found by its code in this company's chart.
export interface PluginAccountLookup {
  id: string;
  code: string;
  nameAr: string;
  type: string;
  isPostable: boolean;
}

export interface PluginItemLookup {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  unit: string;
  salePrice: string;
  /** Goods the program does not keep a shelf for cannot be produced into stock. */
  isStockTracked: boolean;
  /** A lot-controlled item comes into stock through a lot, never through an add-on's receipt. */
  requiresBatch: boolean;
}

export interface PluginStockLine {
  /** Positive quantity returns goods to the shelf; negative takes them out. */
  itemId: string;
  quantity: string;
  /** The lot the goods belong to, for an item the program tracks by batch. */
  batchId?: string;
  /**
   * What the goods coming in are worth per unit. Omitted means the program's own
   * valuation, which is right for a return to the shelf and for a correction.
   * An add-on that makes the goods names the cost it made them at.
   */
  unitCost?: string;
}

export interface PluginStockRequest {
  documentDate: string;
  /**
   * A key that makes the movement repeatable: the same key with the same lines
   * returns the document that already exists instead of moving the goods twice.
   * An add-on that retries after a failure therefore cannot take a part out of
   * the store twice.
   */
  idempotencyKey?: string;
  /** The warehouse the goods leave or arrive at. Omitted means the branch's default. */
  warehouseId?: string;
  reason: string;
  lines: PluginStockLine[];
  /**
   * Where the value of the movement is carried on the other side.
   *
   * `workInProgress` (the default) is for goods an add-on issues to work it is
   * doing and receives back finished: the value sits in work in progress until
   * the work is sold. `none` is for a movement that is not an add-on's cost at
   * all - a harvest arriving in the store, where the program's own stock
   * document is the whole entry - so nothing is reclassified and no account is
   * credited that the add-on never debited.
   */
  reclass?: 'workInProgress' | 'none';
}

export interface PluginStockLineResult {
  itemId: string;
  unitCost: string;
  totalCost: string;
}

export interface PluginStockResult {
  documentId: string;
  documentNumber: string;
  /** The value the program's own valuation put on what moved. */
  value: string;
  lines: PluginStockLineResult[];
  /**
   * The entry that moves that value between the stock-difference account and
   * work in progress. `draft` means the company's approval policy is holding
   * it, which the add-on shows rather than hides.
   */
  reclassJournalId: string | null;
  reclassJournalNumber: string | null;
  reclassStatus: 'posted' | 'draft' | 'none';
  /**
   * Whether the document actually moved stock. False means it was recorded and
   * is waiting for the approval chain the company configured for issues: the
   * add-on shows the document number and says so instead of claiming the goods
   * left the store.
   */
  posted?: boolean;
  awaitingApproval?: boolean;
}

export interface PluginInvoiceLine {
  description: string;
  /** The whole line's amount: add-on lines are one unit at this price. */
  amount: string;
  taxRate?: string;
}

export interface PluginInvoiceRequest {
  invoiceDate: string;
  customerId: string;
  lines: PluginInvoiceLine[];
  discountAmount?: string;
  discountPercent?: string;
  notes?: string;
  /**
   * What the work already cost, taken out of work in progress onto cost of
   * goods sold when the invoice posts. Zero when the add-on has no cost to
   * move.
   */
  partsCost?: string;
}

export interface PluginInvoiceResult {
  id: string;
  invoiceNumber: string;
  subTotal: string;
  taxAmount: string;
  totalAmount: string;
  /**
   * `draft` means the invoice exists and the program refused to post it (a
   * credit limit, a closed period, an approval policy). The add-on records it
   * as a draft and can post it later; nothing is thrown away and no second
   * invoice is written by a retry.
   */
  status: 'posted' | 'draft';
  /** The program's own sentence when the posting was refused. */
  message: string;
  costJournalStatus: 'posted' | 'draft' | 'none';
}

export interface PluginCoreApi {
  postJournal: (request: PluginJournalRequest) => Promise<PluginJournalResult>;
  findCustomer: (customerId: string) => Promise<PluginCustomerLookup>;
  findItem: (itemId: string) => Promise<PluginItemLookup>;
  /**
   * An account by its code, within the signed-in company's chart.
   *
   * Add-on settings screens used to ask a person to type an account code into a
   * box. Nobody knows their chart by heart, and a typo posted a whole cycle to
   * nothing. A picker needs the account's name beside its code, which is what
   * this returns.
   */
  findAccount: (code: string) => Promise<PluginAccountLookup>;
  /**
   * The cash box or bank bound to an account code, or null when nothing is.
   *
   * A box is what the program's own balance guard reads. An account that no box
   * is bound to is an account nothing stops from going negative, so an add-on
   * that pays out of one is paying money the farm does not have and the books
   * say it does.
   */
  findCashBox: (code: string) => Promise<{ id: string; code: string; nameAr: string } | null>;
  /** How much of this item the company holds right now. */
  itemAvailability: (itemId: string) => Promise<PluginItemAvailability>;
  /** A warehouse by its code or its Arabic name, within the signed-in person's branch. */
  findWarehouse: (nameOrCode: string) => Promise<PluginWarehouseLookup>;
  /** Records the lot goods were made in, before the movement that brings them in. */
  recordLot: (request: PluginLotRequest) => Promise<PluginLotResult>;
  adjustStock: (request: PluginStockRequest) => Promise<PluginStockResult>;
  createInvoice: (request: PluginInvoiceRequest) => Promise<PluginInvoiceResult>;
  postInvoice: (invoiceId: string, partsCost?: string) => Promise<PluginInvoiceResult>;
}

const MONEY_SCALE = 4;

function fixed(value: number): string {
  return value.toFixed(MONEY_SCALE);
}

@Injectable()
export class PluginCore {
  constructor(
    private readonly prisma: PrismaService,
    private readonly journals: JournalEntriesService,
    private readonly accounts: AccountMapService,
    private readonly stockDocuments: StockDocumentsService,
    private readonly invoices: SalesInvoicesService,
    /**
     * The program's own lot engine. Optional in the type so a test can build the
     * core without it; an installation always injects it, and a call to
     * `recordLot` without it refuses rather than pretending.
     */
    @Optional() private readonly batches?: BatchesService,
  ) {}

  /**
   * The operations [plugin] may call for [user]. Calling one it did not declare
   * refuses with the words the administrator can act on, rather than an
   * unexplained failure inside the add-on.
   */
  apiFor(plugin: InstalledPlugin, user: AuthUser): PluginCoreApi {
    const declared = new Set(plugin.manifest.coreCapabilities ?? []);
    const requireCapability = (capability: string): void => {
      if (declared.has(capability)) return;
      throw new PluginFailure(
        403,
        `الإضافة «${plugin.id}» بتحاول تستخدم عملية «${capability}» من غير ما تعلن إنها محتاجة الصلاحية دي في ملف تعريفها. ` +
          'الإصلاح: اطلب من المورّد نسخة معدّلة، أو راجع ملف الإضافة.',
      );
    };
    return {
      postJournal: async (request) => {
        requireCapability('journal.post');
        return this.postJournal(user, request);
      },
      findCustomer: async (customerId) => {
        requireCapability('masterdata.read');
        this.requirePermission(user, 'parties.customers.read', 'عرض العملاء');
        const customer = await this.prisma.customer.findFirst({
          where: { id: String(customerId ?? ''), companyId: user.companyId, deletedAt: null },
          select: { id: true, code: true, nameAr: true, nameEn: true },
        });
        if (!customer) {
          throw new PluginFailure(
            400,
            'العميل المختار مش موجود في شركة الجلسة الحالية. الإصلاح: اختر عميلاً من شاشة العملاء ثم أعد المحاولة.',
          );
        }
        return {
          id: customer.id,
          code: customer.code ?? '',
          nameAr: customer.nameAr ?? '',
          nameEn: customer.nameEn ?? '',
        };
      },
      findAccount: async (code) => {
        requireCapability('masterdata.read');
        this.requireAccountRead(user);
        const account = await this.prisma.account.findFirst({
          where: {
            companyId: user.companyId,
            code: String(code ?? ''),
            isActive: true,
            deletedAt: null,
          },
          select: { id: true, code: true, nameAr: true, type: true, isPostable: true },
        });
        if (!account) {
          throw new PluginFailure(
            400,
            'الحساب المختار مش موجود في دليل حسابات الشركة. الإصلاح: اختر حساباً من دليل الحسابات ثم أعد المحاولة.',
          );
        }
        return {
          id: account.id,
          code: account.code ?? '',
          nameAr: account.nameAr ?? '',
          type: String(account.type),
          isPostable: Boolean(account.isPostable),
        };
      },

      findCashBox: async (code) => {
        requireCapability('masterdata.read');
        this.requireAccountRead(user);
        const account = await this.prisma.account.findFirst({
          where: { companyId: user.companyId, code: String(code ?? ''), deletedAt: null },
          select: { id: true },
        });
        if (!account) return null;
        const box = await this.prisma.cashAccount.findFirst({
          where: { companyId: user.companyId, accountId: account.id, deletedAt: null },
          select: { id: true, code: true, nameAr: true },
          orderBy: { createdAt: 'asc' },
        });
        return box ? { id: box.id, code: box.code, nameAr: box.nameAr } : null;
      },

      findItem: async (itemId) => {
        requireCapability('masterdata.read');
        this.requirePermission(user, 'inventory.items.read', 'عرض الأصناف');
        const item = await this.prisma.item.findFirst({
          where: { id: String(itemId ?? ''), companyId: user.companyId, deletedAt: null },
          select: {
            id: true,
            code: true,
            nameAr: true,
            nameEn: true,
            unit: true,
            salePrice: true,
            isStockTracked: true,
            requiresBatch: true,
          },
        });
        if (!item) {
          throw new PluginFailure(
            400,
            'الصنف المختار مش موجود في شركة الجلسة الحالية. الإصلاح: اختر صنفاً من قائمة الأصناف ثم أعد المحاولة.',
          );
        }
        return {
          id: item.id,
          code: item.code ?? '',
          nameAr: item.nameAr ?? '',
          nameEn: item.nameEn ?? '',
          unit: item.unit ?? '',
          salePrice: item.salePrice ? item.salePrice.toString() : '0',
          isStockTracked: item.isStockTracked !== false,
          requiresBatch: item.requiresBatch === true,
        };
      },
      itemAvailability: async (itemId) => {
        requireCapability('stock.balance.read');
        this.requirePermission(user, 'inventory.stock.read', 'عرض أرصدة المخزون');
        const item = String(itemId ?? '').trim();
        if (!item) {
          throw new PluginFailure(400, 'الصنف مطلوب لمعرفة الرصيد المتاح.');
        }
        const totals = await this.prisma.stockBalance.aggregate({
          where: { companyId: user.companyId, itemId: item },
          _sum: { quantity: true, value: true },
        });
        return {
          itemId: item,
          quantity: totals._sum.quantity ? totals._sum.quantity.toString() : '0',
          value: totals._sum.value ? totals._sum.value.toString() : '0',
        };
      },
      findWarehouse: async (nameOrCode) => {
        requireCapability('masterdata.read');
        this.requirePermission(user, 'inventory.stock.read', 'عرض أرصدة المخزون');
        const wanted = String(nameOrCode ?? '').trim();
        if (!wanted) {
          throw new PluginFailure(400, 'اسم المخزن أو كوده مطلوب.');
        }
        const branchId = this.requireBranch(user);
        const warehouse = await this.prisma.warehouse.findFirst({
          where: {
            companyId: user.companyId,
            branchId,
            isActive: true,
            deletedAt: null,
            OR: [{ code: wanted }, { nameAr: wanted }, { nameEn: wanted }],
          },
          select: { id: true, code: true, nameAr: true },
        });
        if (!warehouse) {
          throw new PluginFailure(
            400,
            `مفيش مخزن بالاسم أو الكود «${wanted}» في فرعك. الإصلاح: راجع اسم المخزن من شاشة المخازن.`,
          );
        }
        return { id: warehouse.id, code: warehouse.code, nameAr: warehouse.nameAr };
      },
      recordLot: async (request) => {
        requireCapability('stock.lot.record');
        return this.recordLot(user, request);
      },
      adjustStock: async (request) => {
        requireCapability('stock.adjust');
        return this.adjustStock(user, request);
      },
      createInvoice: async (request) => {
        requireCapability('sales.invoice.create');
        return this.createInvoice(user, request);
      },
      postInvoice: async (invoiceId, partsCost) => {
        requireCapability('sales.invoice.create');
        return this.postInvoice(user, String(invoiceId ?? ''), partsCost);
      },
    };
  }

  /**
   * Reading the chart to pick the account an add-on posts to.
   *
   * The person who changes an add-on's settings is the person who has to pick
   * the accounts it posts through, and asking them for the whole
   * chart-of-accounts permission on top of that left the boxes they own
   * un-fillable. What is opened here is a read and nothing else: a lookup by
   * code that returns the code, the name, the type and whether the account may
   * be posted to. No account is created, renamed, moved or posted to through
   * this door - those still need the accounting permissions they always did.
   */
  private requireAccountRead(user: AuthUser): void {
    if (user.isSuperAdmin) return;
    const held = user.permissions ?? [];
    if (held.includes('accounting.accounts.read')) return;
    // Every add-on declares `<plugin>.settings.manage` for its own settings
    // screen, which is where the account picker lives.
    if (held.some((code) => /^plugin\.[a-z0-9-]+\.settings\.manage$/.test(code))) return;
    this.requirePermission(user, 'accounting.accounts.read', 'عرض دليل الحسابات');
  }

  private requirePermission(user: AuthUser, permission: string, labelAr: string): void {
    if (user.isSuperAdmin) return;
    if ((user.permissions ?? []).includes(permission)) return;
    throw new PluginFailure(
      403,
      `الإضافة بتحاول تعمل عملية محتاجة صلاحية «${labelAr}»، وحسابك مش معاه الصلاحية دي. ` +
        'الإصلاح: اطلب من مدير النظام منحك الصلاحية من شاشة الأدوار والصلاحيات.',
    );
  }

  /**
   * A refusal the program made is the add-on's refusal too.
   *
   * The core services answer with Nest exceptions carrying the sentence a
   * person should read ("the customer is over their credit limit", "the period
   * is closed"). Left alone, the frame's dispatcher turns anything that is not
   * a PluginFailure into a bare 500, and the workshop sees "something went
   * wrong inside the add-on" for a rule the program stated clearly. This keeps
   * the program's own sentence and status, and names the add-on operation it
   * refused.
   */
  private refused(error: unknown, actionAr: string): never {
    if (error instanceof PluginFailure) throw error;
    const response = (error as { response?: { message?: unknown; code?: unknown }; status?: number; message?: string })?.response;
    const raw = response?.message ?? (error as { message?: string })?.message ?? '';
    const message = Array.isArray(raw) ? raw.join('، ') : String(raw ?? '').trim();
    const status = Number((error as { status?: number })?.status ?? (error as { getStatus?: () => number })?.getStatus?.() ?? 400);
    throw new PluginFailure(
      Number.isFinite(status) && status >= 400 && status < 600 ? status : 400,
      message
        ? `${actionAr}: ${message}`
        : `${actionAr}: البرنامج رفض العملية من غير ما يقول السبب. الإصلاح: راجع بيانات المستند ثم أعد المحاولة.`,
    );
  }

  private requireBranch(user: AuthUser): string {
    if (!user.branchId) {
      throw new PluginFailure(
        400,
        'حسابك مش مربوط بفرع، فمش ممكن يتسجل مستند مالي باسمك. الإصلاح: اربط حسابك بفرع من شاشة المستخدمين ثم أعد المحاولة.',
      );
    }
    return user.branchId;
  }

  private async postJournal(user: AuthUser, request: PluginJournalRequest): Promise<PluginJournalResult> {
    if (!user.isSuperAdmin && !(user.permissions ?? []).includes('accounting.journal.create')) {
      throw new PluginFailure(
        403,
        'الإضافة بتحاول تسجّل قيداً محاسبياً، وحسابك مش معاه صلاحية إنشاء القيود. الإصلاح: اطلب من مدير النظام منحك صلاحية إنشاء قيد محاسبي، أو راجع الإعدادات.',
      );
    }
    const branchId = this.requireBranch(user);
    const lines = Array.isArray(request?.lines) ? request.lines : [];
    if (lines.length < 2) {
      throw new PluginFailure(400, 'القيد المحاسبي لازم يكون فيه سطرين على الأقل.');
    }
    if (!request?.entryDate) {
      throw new PluginFailure(400, 'تاريخ القيد مطلوب.');
    }

    const roles = [...new Set(lines.map((line) => line.accountRole).filter((role): role is string => !!role))];
    const known = new Set<string>(Object.keys(ACCOUNT_CODES));
    for (const role of roles) {
      if (!known.has(role)) {
        throw new PluginFailure(
          400,
          `الإضافة طلبت حساباً بالدور «${role}» وهو مش من أدوار دليل الحسابات المعروفة. الإصلاح: استخدم دوراً معروفاً أو كود حساب صريح.`,
        );
      }
    }
    const resolved: Record<string, string> = roles.length
      ? await this.accounts.resolve(this.prisma as never, user.companyId, roles as AccountKey[])
      : {};

    const dto = {
      entryDate: request.entryDate,
      description: request.description,
      lines: await Promise.all(
        lines.map(async (line) => {
          let accountId: string | undefined;
          if (line.accountRole) accountId = resolved[line.accountRole];
          else if (line.accountCode) {
            const account = await this.prisma.account.findFirst({
              where: { companyId: user.companyId, code: line.accountCode, deletedAt: null },
              select: { id: true },
            });
            if (!account) {
              throw new PluginFailure(
                400,
                `الإضافة طلبت حساباً بالكود «${line.accountCode}» وهو مش موجود في دليل حسابات الشركة. الإصلاح: صحّح كود الحساب في الإضافة.`,
              );
            }
            accountId = account.id;
          }
          if (!accountId) {
            throw new PluginFailure(400, 'كل سطر في القيد لازم يحدد حساباً بدوره أو بكوده.');
          }
          return {
            accountId,
            debit: line.debit,
            credit: line.credit,
            description: line.description,
          };
        }),
      ),
    } as CreateJournalEntryDto;

    return this.writeJournal(user, branchId, dto);
  }

  /**
   * Writes and posts one entry, and tells the truth about what happened: a
   * company that requires approval keeps its rule, and the add-on is told the
   * entry is waiting rather than the entry being forced through.
   */
  private async writeJournal(
    user: AuthUser,
    branchId: string,
    dto: CreateJournalEntryDto,
  ): Promise<PluginJournalResult> {
    const created = await this.journals.create(user.companyId, branchId, user.userId, dto);
    try {
      const posted = await this.journals.post(user.companyId, user.userId, created.id);
      return {
        id: created.id,
        number: created.entryNumber,
        status: 'posted',
        needsApproval: false,
        totalDebit: posted.totalDebit,
        totalCredit: posted.totalCredit,
      };
    } catch (error) {
      const code = (error as { response?: { code?: string } })?.response?.code;
      if (code === 'JOURNAL_NEEDS_APPROVAL' || code === 'JOURNAL_SEPARATION') {
        return {
          id: created.id,
          number: created.entryNumber,
          status: 'draft',
          needsApproval: true,
          totalDebit: created.totalDebit,
          totalCredit: created.totalCredit,
        };
      }
      throw error;
    }
  }

  /**
   * Records the lot goods were made in.
   *
   * The lot engine is the program's own: it checks the item's policy (a lot
   * number where one is required, an expiry date where one is required), refuses
   * a lot that is in quarantine or written off, and reuses the lot when the same
   * number arrives again. The add-on supplies what it knows - what it made, how
   * much, and when - and the program decides whether that is acceptable.
   */
  private async recordLot(user: AuthUser, request: PluginLotRequest): Promise<PluginLotResult> {
    this.requirePermission(user, 'inventory.stock.adjust', 'تسوية المخزون');
    const branchId = this.requireBranch(user);
    const itemId = String(request?.itemId ?? '').trim();
    const quantity = Number(request?.quantity ?? 0);
    if (!itemId) throw new PluginFailure(400, 'الصنف مطلوب لتسجيل التشغيلة.');
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new PluginFailure(400, 'كمية التشغيلة لازم تكون رقم أكبر من صفر.');
    }
    if (!request?.date) throw new PluginFailure(400, 'تاريخ التشغيلة مطلوب.');

    const item = await this.prisma.item.findFirst({
      where: { id: itemId, companyId: user.companyId, deletedAt: null },
      select: {
        id: true,
        code: true,
        unit: true,
        requiresBatch: true,
        requiresProductionDate: true,
        requiresExpiryDate: true,
        useFefo: true,
        allowExpiredIssue: true,
        expiredIssueNeedsApproval: true,
      },
    });
    if (!item) {
      throw new PluginFailure(400, 'الصنف المختار مش موجود في شركة الجلسة الحالية.');
    }
    const warehouse = request.warehouseId
      ? await this.prisma.warehouse.findFirst({
          where: { id: String(request.warehouseId), companyId: user.companyId, branchId, deletedAt: null },
          select: { id: true, branchId: true },
        })
      : await this.prisma.warehouse.findFirst({
          where: { companyId: user.companyId, branchId, isActive: true, deletedAt: null },
          orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
          select: { id: true, branchId: true },
        });
    if (!warehouse) {
      throw new PluginFailure(
        400,
        'مفيش مخزن في فرعك يتسجل فيه الصنف. الإصلاح: راجع المخازن من شاشة المخازن.',
      );
    }
    if (!this.batches) {
      throw new PluginFailure(
        503,
        'خدمة التشغيلات مش متاحة في البرنامج ده، فمش ممكن يتسجل لوت للصنف. الإصلاح: راجع نسخة البرنامج.',
      );
    }
    try {
      return await this.prisma.$transaction(async (tx) =>
        this.batches!.recordLotInTx(tx, {
          companyId: user.companyId,
          userId: user.userId,
          warehouse,
          item,
          batchNumber: request.batchNumber ?? null,
          productionDate: request.productionDate ?? null,
          expiryDate: request.expiryDate ?? null,
          quantity: new Prisma.Decimal(String(quantity)),
          unitCost: new Prisma.Decimal(String(request.unitCost ?? '0')),
          sourceType: (request.sourceType ?? 'PRODUCTION_ORDER').slice(0, 32),
          sourceId: request.sourceId ? String(request.sourceId) : null,
          sourceNumber: request.sourceNumber ? String(request.sourceNumber).slice(0, 48) : null,
          date: new Date(request.date),
        }),
      );
    } catch (error) {
      this.refused(error, 'البرنامج رفض تسجيل التشغيلة');
    }
  }

  /**
   * Moves goods on or off a shelf, at the value the program's own valuation
   * puts on them, and takes that value to or from work in progress.
   *
   * Two documents, because the program has two: the stock movement is the
   * program's own (it owns quantities, lots and valuation), and the entry that
   * moves the value out of the stock-difference account into work in progress
   * is written here. Neither is invented by the add-on, and the second one
   * names the first in its description so the pair can always be traced.
   */
  /// The store an issue from this branch leaves, when the add-on named none:
  /// the branch's default if it has one, otherwise its first active store. The
  /// program's own document path resolves the same way, so an add-on's issue
  /// reads exactly like the issue screen's.
  private async defaultWarehouseFor(companyId: string, branchId: string): Promise<string | undefined> {
    const store = await this.prisma.warehouse.findFirst({
      where: { companyId, branchId, deletedAt: null, isActive: true },
      orderBy: [{ isDefault: 'desc' }, { code: 'asc' }],
      select: { id: true },
    });
    return store?.id ?? undefined;
  }

  private async adjustStock(user: AuthUser, request: PluginStockRequest): Promise<PluginStockResult> {
    this.requirePermission(user, 'inventory.stock.adjust', 'تسوية المخزون');
    const branchId = this.requireBranch(user);
    const lines = Array.isArray(request?.lines) ? request.lines : [];
    if (lines.length === 0) {
      throw new PluginFailure(400, 'مفيش أصناف في حركة المخزون. الإصلاح: أضف صنفاً واحداً على الأقل.');
    }
    if (!request?.documentDate) {
      throw new PluginFailure(400, 'تاريخ حركة المخزون مطلوب.');
    }
    const outgoing = lines.every((line) => Number(line.quantity) < 0);
    const incoming = lines.every((line) => Number(line.quantity) > 0);
    if (!outgoing && !incoming) {
      throw new PluginFailure(
        400,
        'حركة المخزون لازم تكون كلها صرف (كميات سالبة) أو كلها رجوع (كميات موجبة). الإصلاح: افصل الصرف عن الرجوع في حركتين.',
      );
    }

    // Consumption is an issue, not an adjustment. The add-on records the same
    // ordinary stock document the program's own issue screen records, so the
    // accountant reads it as an issue in the documents list and the reports, and
    // the approval rule that governs issues governs it too - see
    // `postActivityIssue` for that rule, written out in full.
    const reason = String(request.reason ?? '').trim() || 'صرف مخزون للنشاط';
    // An issue voucher names the store the goods leave. An add-on that does not
    // name one is issuing from the branch's own store, which is the same store
    // the program's issue screen offers first - and without it the document is
    // refused with "a stock voucher needs a warehouse", so an add-on could be
    // switched on and still unable to move stock. The fallback is resolved here,
    // once, for every add-on that issues.
    const warehouseId = request.warehouseId
      ?? (outgoing ? await this.defaultWarehouseFor(user.companyId, branchId) : undefined);
    if (outgoing && !warehouseId) {
      throw new PluginFailure(
        400,
        'مفيش مخزن في الفرع ده تصرف منه. الإصلاح: افتح شاشة المخازن وأضف مخزن للفرع، أو اختار مخزن على الأمر.',
      );
    }
    let created: { id: string; documentNumber: string };
    try {
      created = await this.stockDocuments.create(
        user.companyId,
        branchId,
        user.userId,
        {
          kind: 'ADJUSTMENT',
          ...(outgoing ? { voucherKind: 'ISSUE' } : {}),
          documentDate: request.documentDate,
          reason,
          ...(outgoing ? { counterpartyName: reason } : {}),
          ...(warehouseId ? { branchId, toWarehouseId: warehouseId } : {}),
          lines: lines.map((line) => ({
            itemId: line.itemId,
            quantity: String(line.quantity),
            ...(line.unitCost === undefined ? {} : { unitCost: String(line.unitCost) }),
            ...(line.batchId === undefined ? {} : { batchId: String(line.batchId) }),
          })),
        },
        request.idempotencyKey ? { idempotencyKey: request.idempotencyKey } : true,
      );
    } catch (error) {
      this.refused(error, 'البرنامج رفض حركة المخزون');
    }
    // An issue voucher moves stock the moment it is recorded unless a chain of
    // approvals is configured for issues; a movement into stock has no such
    // rule and posts as it always did.
    let awaitingApproval = false;
    try {
      if (outgoing) {
        const issued = await this.stockDocuments.postActivityIssue(user.companyId, user.userId, created!.id);
        awaitingApproval = issued.awaitingApproval;
      } else {
        await this.stockDocuments.post(user.companyId, user.userId, created!.id, true);
      }
    } catch (error) {
      this.refused(error, `البرنامج رفض ترحيل حركة المخزون ${created!.documentNumber}`);
    }
    const document = await this.stockDocuments.findOne(user.companyId, created!.id, true);
    const movedLines: PluginStockLineResult[] = (document.lines ?? []).map((line) => ({
      itemId: line.itemId,
      unitCost: line.unitCost ? line.unitCost.toString() : '0',
      totalCost: line.totalCost ? line.totalCost.toString() : '0',
    }));
    const value = movedLines.reduce((total, line) => total + Number(line.totalCost || '0'), 0);
    if (!(value > 0) || request.reclass === 'none') {
      return {
        documentId: created!.id,
        documentNumber: created!.documentNumber,
        value: fixed(0),
        lines: movedLines,
        reclassJournalId: null,
        reclassJournalNumber: null,
        reclassStatus: 'none',
        posted: !awaitingApproval,
        awaitingApproval,
      };
    }

    const accounts = await this.accounts.resolve(this.prisma as never, user.companyId, [
      'workInProgress',
      'inventoryDifference',
    ]);
    const description = `${request.reason} (${created!.documentNumber})`;
    const dto = {
      entryDate: request.documentDate,
      description,
      lines: outgoing
        ? [
            { accountId: accounts.workInProgress, debit: fixed(value), description },
            { accountId: accounts.inventoryDifference, credit: fixed(value), description },
          ]
        : [
            { accountId: accounts.inventoryDifference, debit: fixed(value), description },
            { accountId: accounts.workInProgress, credit: fixed(value), description },
          ],
    } as CreateJournalEntryDto;
    const reclass = await this.writeJournal(user, branchId, dto);
    return {
      documentId: created!.id,
      documentNumber: created!.documentNumber,
      value: fixed(value),
      lines: movedLines,
      reclassJournalId: reclass.id,
      reclassJournalNumber: reclass.number,
      reclassStatus: reclass.status,
      posted: !awaitingApproval,
      awaitingApproval,
    };
  }

  /**
   * Raises the customer's invoice through the program's own sales invoice, and
   * takes the work in progress onto cost of goods sold in the same call.
   *
   * The invoice is a real sales invoice: the customer's balance moves, their
   * statement shows it, the tax lands in the return, and the printed paper is
   * the paper the program already prints. The add-on supplies the lines; the
   * program decides everything else.
   */
  private async createInvoice(user: AuthUser, request: PluginInvoiceRequest): Promise<PluginInvoiceResult> {
    this.requirePermission(user, 'sales.invoices.create', 'إنشاء فواتير البيع');
    this.requirePermission(user, 'sales.invoices.post', 'ترحيل فواتير البيع');
    const branchId = this.requireBranch(user);
    const lines = Array.isArray(request?.lines) ? request.lines : [];
    if (lines.length === 0) {
      throw new PluginFailure(400, 'الفاتورة لازم يكون فيها بند واحد على الأقل.');
    }
    const dto = {
      invoiceDate: request.invoiceDate,
      customerId: request.customerId,
      notes: request.notes,
      ...(request.discountAmount
        ? { discountType: 'AMOUNT', discountAmount: String(request.discountAmount) }
        : request.discountPercent
          ? { discountType: 'PERCENT', discountPercent: String(request.discountPercent) }
          : {}),
      lines: lines.map((line) => ({
        isAdditionalCharge: true,
        description: line.description,
        quantity: '1',
        unitPrice: String(line.amount),
        ...(line.taxRate ? { taxRate: String(line.taxRate) } : {}),
      })),
    } as unknown as CreateSalesInvoiceDto;

    let created: { id: string };
    try {
      created = await this.invoices.create(user.companyId, branchId, user.userId, dto);
    } catch (error) {
      this.refused(error, 'البرنامج رفض إنشاء فاتورة الصيانة');
    }
    return this.postAndCost(user, branchId, created!.id, request.partsCost, request.invoiceDate);
  }

  /**
   * Posts an invoice that already exists, and the cost it carries with it.
   *
   * Called straight after creating one, and again later when a refused posting
   * is retried: the invoice is the same document either way, so a retry can
   * never raise a second one.
   */
  private async postAndCost(
    user: AuthUser,
    branchId: string,
    invoiceId: string,
    partsCost: string | undefined,
    entryDate: string,
  ): Promise<PluginInvoiceResult> {
    let refusal = '';
    try {
      await this.invoices.post(user.companyId, user.userId, invoiceId);
    } catch (error) {
      if (error instanceof PluginFailure) throw error;
      refusal = this.refusalMessage(error);
    }
    const posted = await this.invoices.findOne(user.companyId, invoiceId);
    const status: 'posted' | 'draft' = refusal ? 'draft' : 'posted';

    const cost = Number(String(partsCost ?? '0'));
    let costJournalStatus: 'posted' | 'draft' | 'none' = 'none';
    if (status === 'posted' && Number.isFinite(cost) && cost > 0) {
      const accounts = await this.accounts.resolve(this.prisma as never, user.companyId, [
        'costOfGoodsSold',
        'workInProgress',
      ]);
      const description = `تكلفة صيانة — فاتورة ${posted.invoiceNumber}`;
      const costEntry = await this.writeJournal(user, branchId, {
        entryDate,
        description,
        lines: [
          { accountId: accounts.costOfGoodsSold, debit: fixed(cost), description },
          { accountId: accounts.workInProgress, credit: fixed(cost), description },
        ],
      } as CreateJournalEntryDto);
      costJournalStatus = costEntry.status;
    }

    return {
      id: posted.id,
      invoiceNumber: posted.invoiceNumber,
      subTotal: posted.subTotal.toString(),
      taxAmount: posted.taxAmount.toString(),
      totalAmount: posted.totalAmount.toString(),
      status,
      message: refusal,
      costJournalStatus,
    };
  }

  /** Posts an existing draft invoice, by id. */
  private async postInvoice(user: AuthUser, invoiceId: string, partsCost?: string): Promise<PluginInvoiceResult> {
    this.requirePermission(user, 'sales.invoices.create', 'إنشاء فواتير البيع');
    this.requirePermission(user, 'sales.invoices.post', 'ترحيل فواتير البيع');
    const branchId = this.requireBranch(user);
    if (!invoiceId) {
      throw new PluginFailure(400, 'رقم الفاتورة مطلوب. الإصلاح: أعد المحاولة من أمر الصيانة.');
    }
    const existing = await this.invoices.findOne(user.companyId, invoiceId);
    return this.postAndCost(user, branchId, invoiceId, partsCost, existing.invoiceDate ?? new Date().toISOString().slice(0, 10));
  }

  /** The program's own sentence for a refusal, as text. */
  private refusalMessage(error: unknown): string {
    const response = (error as { response?: { message?: unknown } })?.response;
    const raw = response?.message ?? (error as { message?: string })?.message ?? '';
    return Array.isArray(raw) ? raw.join('، ') : String(raw ?? '').trim();
  }
}
