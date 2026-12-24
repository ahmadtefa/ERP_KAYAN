import { assertWarehouseAccess, WarehouseAccessUser } from '../../common/warehouse/warehouse-access';
import { BadRequestException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { columnLabel, normalizeColumns } from '../sales/quotation-columns';
import { buildEtaInvoiceXml, etaInvoiceFileName, EtaInvoiceSource } from './eta-invoice-xml';
import { ReportTable, TableColumn } from './report-table';

export const DOCUMENT_KINDS = [
  'sales-invoice',
  'purchase-invoice',
  'sales-order',
  'purchase-order',
  'sales-quotation',
  'cash-voucher',
  'stock-voucher',
  'journal-entry',
] as const;

export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export interface DocumentSpec {
  kind: DocumentKind;
  readPermission: string;
  exportPermission: string;
}

export const DOCUMENT_SPECS: Record<DocumentKind, DocumentSpec> = {
  'sales-invoice': {
    kind: 'sales-invoice',
    readPermission: 'sales.invoices.read',
    exportPermission: 'sales.invoices.export',
  },
  'purchase-invoice': {
    kind: 'purchase-invoice',
    readPermission: 'purchases.invoices.read',
    exportPermission: 'purchases.invoices.export',
  },
  'sales-order': {
    kind: 'sales-order',
    readPermission: 'sales.orders.read',
    exportPermission: 'sales.invoices.export',
  },
  'purchase-order': {
    kind: 'purchase-order',
    readPermission: 'purchases.orders.read',
    exportPermission: 'purchases.invoices.export',
  },
  'stock-voucher': {
    kind: 'stock-voucher',
    readPermission: 'inventory.stock.read',
    exportPermission: 'inventory.export',
  },
  'cash-voucher': {
    kind: 'cash-voucher',
    readPermission: 'cash.vouchers.read',
    exportPermission: 'cash.vouchers.export',
  },
  'journal-entry': {
    kind: 'journal-entry',
    readPermission: 'accounting.journal.read',
    exportPermission: 'reports.export',
  },
  'sales-quotation': {
    kind: 'sales-quotation',
    readPermission: 'sales.quotations.read',
    exportPermission: 'sales.quotations.export',
  },
};

const MONEY = 4;

/** Document status shown in the reader's language (Arabic for Arabic documents). */
const STATUS_AR: Record<string, string> = {
  DRAFT: 'مسودة', POSTED: 'مرحَّل', REVERSED: 'معكوس', CANCELLED: 'ملغى', CANCELED: 'ملغى',
  PENDING_APPROVAL: 'بانتظار الاعتماد', APPROVED: 'معتمد', REJECTED: 'مرفوض', SENT: 'مرسل',
  ACCEPTED: 'مقبول', EXPIRED: 'منتهي', CONVERTED: 'محوَّل', OPEN: 'مفتوح', CLOSED: 'مغلق',
  PARTIALLY_PAID: 'مدفوع جزئيًا', FULFILLED: 'منفَّذ بالكامل', PARTIALLY_FULFILLED: 'منفَّذ جزئيًا', PARTIALLY_RECEIVED: 'مستلم جزئيًا', RECEIVED: 'مستلم', IN_TRANSIT: 'في الطريق', COMPLETED: 'مكتمل', PAID: 'مدفوع', VOID: 'ملغى',
};
function statusText(status: unknown, lang: 'ar' | 'en'): string {
  const raw = String(status ?? '');
  return lang === 'ar' ? (STATUS_AR[raw] ?? raw) : raw;
}

/** Line discount plus the line's share of the invoice discount, as one printed amount. */
function lineDiscountOf(line: { discountAmount?: unknown; invoiceDiscountAmount?: unknown }): Prisma.Decimal {
  return new Prisma.Decimal(String(line.discountAmount ?? 0)).plus(String(line.invoiceDiscountAmount ?? 0));
}

/** The Discount column is printed only when some line carries a discount. */
function invoiceHasDiscount(lines: Array<{ discountAmount?: unknown; invoiceDiscountAmount?: unknown }>): boolean {
  return lines.some((line) => lineDiscountOf(line).gt(0));
}

/** Paid and remaining, printed under the total once something has been paid. */
/// Money as a customer reads it on an invoice: two decimals.
///
/// The ledger keeps four, and the tax split out of a tax-inclusive price can
/// land on a fraction of a piaster (127.1930 + 17.8070). A printed invoice
/// says 127.19 and 17.81, and the two add up to the total the customer paid.
function money2(value: Prisma.Decimal): string {
  return value.toFixed(2);
}

function paidTotals(invoice: { totalAmount: Prisma.Decimal; paidAmount?: Prisma.Decimal | null }): ReportTable['totals'] {
  const paid = new Prisma.Decimal(String(invoice.paidAmount ?? 0));
  if (paid.lte(0)) return [];
  return [
    { labelEn: 'Paid', labelAr: 'المدفوع', value: money2(paid) },
    { labelEn: 'Remaining', labelAr: 'المتبقي', value: money2(invoice.totalAmount.minus(paid)) },
  ];
}

/** The part of a voucher not allocated to any invoice, as one printed row (none when fully allocated). */
function onAccountRow(total: Prisma.Decimal, allocated: Prisma.Decimal[], lang: 'ar' | 'en'): Array<Record<string, string>> {
  const rest = allocated.reduce((sum, a) => sum.minus(a), new Prisma.Decimal(String(total)));
  if (rest.lte(0)) return [];
  return [{ document: lang === 'ar' ? 'على الحساب (غير مخصص لفاتورة)' : 'On account (not allocated to an invoice)', amount: rest.toFixed(MONEY) }];
}

/** A review or approval time as the company clock shows it (Cairo), not raw UTC. */
function stamp(value: Date | null | undefined): string {
  if (!value) return '';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(value);
  return parts.replace(',', '');
}

@Injectable()
export class DocumentsService {
  constructor(private readonly prisma: PrismaService) {}

  spec(kind: string): DocumentSpec {
    if (!DOCUMENT_KINDS.includes(kind as DocumentKind)) {
      throw new BadRequestException({ code: 'EXPORT_DOC_UNKNOWN', message: `Unknown document "${kind}". Known: ${DOCUMENT_KINDS.join(', ')}.` });
    }
    return DOCUMENT_SPECS[kind as DocumentKind];
  }

  /// The sales invoice as the electronic-invoice XML file, for the company that
  /// has registered with the tax authority and wants the document now.
  ///
  /// Only the file is built here: no registration, no keys and no connection.
  /// A return is a credit note in the same format and names the invoice it
  /// gives back. The seller's tax registration number is required, and a
  /// company profile without one is refused with the sentence that says so.
  async etaInvoiceXml(
    companyId: string,
    id: string,
    branchScope: string[] | null = null,
  ): Promise<{ xml: string; fileName: string }> {
    const invoice = await this.prisma.salesInvoice.findFirst({
      where: {
        id,
        companyId,
        deletedAt: null,
        ...(branchScope !== null ? { branchId: { in: branchScope } } : {}),
      },
      include: {
        company: {
          select: {
            nameEn: true, nameAr: true, taxId: true, address: true, addressAr: true,
            phone: true, timezone: true, currency: true,
          },
        },
        customer: {
          select: { code: true, nameEn: true, nameAr: true, taxNumber: true, address: true, phone: true },
        },
        originalInvoice: { select: { invoiceNumber: true } },
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: { item: { select: { code: true, nameEn: true, nameAr: true, unit: true } } },
        },
      },
    });
    if (!invoice) throw new NotFoundException({ code: 'SALES_INVOICE_NOT_FOUND', message: 'Sales invoice not found' });

    const currency = invoice.currency || invoice.company?.currency || 'EGP';
    const source: EtaInvoiceSource = {
      kind: invoice.documentType === 'CREDIT_NOTE' ? 'credit-note' : 'invoice',
      invoiceNumber: invoice.invoiceNumber,
      documentId: invoice.id,
      issueDate: invoice.invoiceDate.toISOString().slice(0, 10),
      issueTime: this.issueTime(invoice.createdAt, invoice.company?.timezone ?? 'Africa/Cairo'),
      currency,
      seller: {
        name: invoice.company?.nameAr || invoice.company?.nameEn || '',
        taxId: invoice.company?.taxId || null,
        address: invoice.company?.addressAr || invoice.company?.address || null,
        phone: invoice.company?.phone ?? null,
      },
      buyer: {
        name: invoice.customer?.nameAr || invoice.customer?.nameEn || '',
        taxId: invoice.customer?.taxNumber || null,
        address: invoice.customer?.address || null,
        phone: invoice.customer?.phone ?? null,
      },
      originalInvoiceNumber: invoice.originalInvoice?.invoiceNumber ?? null,
      lines: invoice.lines.map((line) => ({
        lineNumber: line.lineNumber,
        description: line.description || line.item?.nameAr || line.item?.nameEn || '',
        itemCode: line.item?.code ?? null,
        quantity: (line.unitQuantity ?? line.quantity).toFixed(4),
        unitName: line.unitName ?? line.item?.unit ?? null,
        unitPrice: line.unitPrice.toFixed(4),
        lineNet: line.lineTotal.toFixed(4),
        taxRate: line.taxRate.toFixed(4),
        taxAmount: line.taxAmount.toFixed(4),
      })),
      totals: {
        taxExclusive: invoice.subTotal.toFixed(4),
        taxAmount: invoice.taxAmount.toFixed(4),
        taxInclusive: invoice.totalAmount.toFixed(4),
      },
    };

    try {
      return { xml: buildEtaInvoiceXml(source), fileName: etaInvoiceFileName(invoice.invoiceNumber, invoice.id) };
    } catch (error) {
      if (error instanceof Error && error.name === 'EtaSellerTaxIdMissing') {
        throw new UnprocessableEntityException({ code: 'ETA_SELLER_TAX_ID_MISSING', message: error.message });
      }
      throw error;
    }
  }

  /// The time the document was written, in the company's own clock: the
  /// authority reads a local time, and a server in another zone would print
  /// a different one.
  private issueTime(at: Date, timeZone: string): string {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(at);
    const read = (type: string) => parts.find((part) => part.type === type)?.value ?? '00';
    return `${read('hour')}:${read('minute')}:${read('second')}`;
  }

  async build(
    kind: DocumentKind,
    companyId: string,
    id: string,
    lang: 'ar' | 'en',
    branchScope: string[] | null = null,
    warehouseUser: WarehouseAccessUser | null = null,
  ): Promise<ReportTable> {
    switch (kind) {
      case 'sales-invoice':
        return this.salesInvoice(companyId, id, lang, branchScope);
      case 'purchase-invoice':
        return this.purchaseInvoice(companyId, id, lang, branchScope);
      case 'sales-order':
        return this.salesOrder(companyId, id, branchScope, lang);
      case 'purchase-order':
        return this.purchaseOrder(companyId, id, branchScope, lang);
      case 'sales-quotation':
        return this.salesQuotation(companyId, id, lang, branchScope);
      case 'cash-voucher':
        return this.cashVoucher(companyId, id, lang, branchScope);
      case 'stock-voucher':
        return this.stockVoucher(companyId, id, lang, branchScope, warehouseUser);
      case 'journal-entry':
        return this.journalEntry(companyId, id, lang, branchScope);
    }
  }

  private async stockVoucher(
    companyId: string,
    id: string,
    lang: 'ar' | 'en',
    branchScope: string[] | null,
    warehouseUser: WarehouseAccessUser | null = null,
  ): Promise<ReportTable> {
    const doc = await this.prisma.stockDocument.findFirst({
      where: {
        id,
        companyId,
        deletedAt: null,
        voucherKind: { not: null },
        ...(branchScope !== null ? { branchId: { in: branchScope } } : {}),
      },
      include: { toWarehouse:true, costCenter:true, branch:true,
        lines:{orderBy:{lineNumber:'asc'},include:{item:true}} },
    });
    if (!doc) throw new NotFoundException({ code: 'STOCK_VOUCHER_NOT_FOUND', message: 'Stock voucher not found' });
    // A person limited to some warehouses may print only vouchers of those.
    assertWarehouseAccess(warehouseUser, doc.toWarehouseId ?? doc.fromWarehouseId, 'view');
    const name = (row:{nameAr:string;nameEn:string} | null) =>
      row ? (lang === 'ar' ? row.nameAr || row.nameEn : row.nameEn || row.nameAr) : '';
    return {
      slug:'stock-voucher',
      titleEn:`${doc.voucherKind === 'RECEIPT' ? 'Stock receipt' : 'Stock issue'} ${doc.documentNumber}`,
      titleAr:`${doc.voucherKind === 'RECEIPT' ? 'إذن إضافة' : 'إذن صرف'} ${doc.documentNumber}`,
      meta:[
        {labelEn:'Number',labelAr:'الرقم',value:doc.documentNumber},
        {labelEn:'Date',labelAr:'التاريخ',value:doc.documentDate.toISOString().slice(0,10)},
        {labelEn:'Status',labelAr:'الحالة',value: statusText(doc.status, lang)},
        {labelEn:'Branch',labelAr:'الفرع',value:name(doc.branch)},
        {labelEn:'Warehouse',labelAr:'المخزن',value:name(doc.toWarehouse)},
        {labelEn:'Counterparty',labelAr:'الجهة',value:doc.counterpartyName ?? ''},
        {labelEn:'Reason',labelAr:'السبب',value:doc.reason ?? ''},
        {labelEn:'Cost center',labelAr:'مركز التكلفة',value:name(doc.costCenter)},
        {labelEn:'Reviewed',labelAr:'المراجعة',value:stamp(doc.reviewedAt)},
        {labelEn:'Approved',labelAr:'الاعتماد',value:stamp(doc.approvedAt)},
      ],
      columns:[
        {key:'lineNumber',labelEn:'#',labelAr:'م'},
        {key:'itemCode',labelEn:'Item code',labelAr:'كود الصنف'},
        {key:'itemName',labelEn:'Item',labelAr:'الصنف'},
        {key:'unit',labelEn:'Unit',labelAr:'الوحدة'},
        {key:'quantity',labelEn:'Quantity',labelAr:'الكمية',numeric:true},
        {key:'baseQuantity',labelEn:'Quantity in base unit',labelAr:'الكمية بالوحدة الأساسية',numeric:true},
        {key:'unitCost',labelEn:'Base unit cost',labelAr:'تكلفة الوحدة الأساسية',numeric:true},
        {key:'costValue',labelEn:'Line cost value',labelAr:'قيمة السطر بالتكلفة',numeric:true},
      ],
      rows:doc.lines.map(line => ({lineNumber:line.lineNumber,itemCode:line.item.code,itemName:name(line.item),
        unit:line.unitName ?? line.item.unit,quantity:(line.unitQuantity ?? line.quantity).toFixed(MONEY),
        // The cost is per BASE unit, so the line value is shown against the base quantity: 3 cartons of 10 at 7.50 is 225.00, not 22.50.
        baseQuantity:line.quantity.abs().toFixed(MONEY),unitCost:line.unitCost.toFixed(MONEY),
        costValue:line.quantity.abs().mul(line.unitCost).toFixed(MONEY)})),
      totals:[], notes:doc.notes ? [{en:doc.notes,ar:doc.notes}] : [],
    };
  }

  private async salesInvoice(
    companyId: string,
    id: string,
    lang: 'ar' | 'en',
    branchScope: string[] | null,
  ): Promise<ReportTable> {
    const invoice = await this.prisma.salesInvoice.findFirst({
      where: {
        id,
        companyId,
        deletedAt: null,
        ...(branchScope !== null ? { branchId: { in: branchScope } } : {}),
      },
      include: {
        customer: { select: { code: true, nameEn: true, nameAr: true } },
        branch: { select: { code: true, nameEn: true, nameAr: true } },
        originalInvoice: { select: { invoiceNumber: true } },
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: { item: { select: { code: true, nameEn: true, nameAr: true, unit: true } } },
        },
      },
    });
    if (!invoice) throw new NotFoundException({ code: 'SALES_INVOICE_NOT_FOUND', message: 'Sales invoice not found' });
    const party = invoice.customer;
    const partyName = lang === 'ar' ? party?.nameAr || party?.nameEn : party?.nameEn;
    return this.lineDocument({
      slug: 'sales-invoice',
      titleEn: `${invoice.documentType === 'CREDIT_NOTE' ? 'Credit note' : 'Sales invoice'} ${invoice.invoiceNumber}`,
      titleAr: `${invoice.documentType === 'CREDIT_NOTE' ? 'إشعار دائن (مرتجع بيع)' : 'فاتورة بيع'} ${invoice.invoiceNumber}`,
      meta: [
        { labelEn: 'Number', labelAr: 'الرقم', value: invoice.invoiceNumber },
        { labelEn: 'Date', labelAr: 'التاريخ', value: invoice.invoiceDate.toISOString().slice(0, 10) },
        ...(invoice.originalInvoice ? [{ labelEn: 'Original invoice', labelAr: 'الفاتورة الأصلية', value: invoice.originalInvoice.invoiceNumber }] : []),
        { labelEn: 'Status', labelAr: 'الحالة', value: statusText(invoice.status, lang) },
        { labelEn: 'Customer', labelAr: 'العميل', value: `${party?.code ?? ''} ${partyName ?? ''}`.trim() },
        {
          labelEn: 'Branch',
          labelAr: 'الفرع',
          value: lang === 'ar' ? invoice.branch?.nameAr || invoice.branch?.nameEn || '' : invoice.branch?.nameEn || '',
        },
        { labelEn: 'Notes', labelAr: 'ملاحظات', value: invoice.notes ?? '' },
      ],
      lines: invoice.lines.map((l) => ({
        lineNumber: String(l.lineNumber),
        itemCode: l.item?.code ?? '',
        description: l.description || (lang === 'ar' ? l.item?.nameAr || l.item?.nameEn : l.item?.nameEn) || '',
        // Show the unit the user chose and the quantity they typed, not the
        // internal base-unit conversion. Legacy rows fall back to item unit.
        unit: l.unitName ?? l.item?.unit ?? '',
        quantity: (l.unitQuantity ?? l.quantity).toFixed(MONEY),
        unitPrice: money2(l.unitPrice),
        ...(invoiceHasDiscount(invoice.lines) ? { discount: money2(lineDiscountOf(l)) } : {}),
        // A tax line that says 0.00 tells the customer nothing; the invoice
        // shows tax only when there is tax, and the split is net + tax = total.
        ...(invoice.taxAmount.greaterThan(0) ? { taxAmount: money2(l.taxAmount) } : {}),
        lineTotal: money2(l.lineTotal),
      })),
      totals: [
        { labelEn: 'Subtotal', labelAr: 'المجموع الفرعي', value: money2(invoice.subTotal) },
        ...(invoice.taxAmount.greaterThan(0)
          ? [{ labelEn: 'Tax', labelAr: 'الضريبة', value: money2(invoice.taxAmount) }]
          : []),
        { labelEn: 'Total', labelAr: 'الإجمالي', value: money2(invoice.totalAmount) },
        ...paidTotals(invoice),
      ],
    });
  }

  private async purchaseInvoice(
    companyId: string,
    id: string,
    lang: 'ar' | 'en',
    branchScope: string[] | null,
  ): Promise<ReportTable> {
    const invoice = await this.prisma.purchaseInvoice.findFirst({
      where: {
        id,
        companyId,
        deletedAt: null,
        ...(branchScope !== null ? { branchId: { in: branchScope } } : {}),
      },
      include: {
        supplier: { select: { code: true, nameEn: true, nameAr: true } },
        branch: { select: { code: true, nameEn: true, nameAr: true } },
        originalInvoice: { select: { invoiceNumber: true } },
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: { item: { select: { code: true, nameEn: true, nameAr: true, unit: true } } },
        },
      },
    });
    if (!invoice) throw new NotFoundException({ code: 'PURCHASE_INVOICE_NOT_FOUND', message: 'Purchase invoice not found' });
    const party = invoice.supplier;
    const partyName = lang === 'ar' ? party?.nameAr || party?.nameEn : party?.nameEn;
    return this.lineDocument({
      slug: 'purchase-invoice',
      titleEn: `${invoice.documentType === 'DEBIT_NOTE' ? 'Debit note' : 'Purchase invoice'} ${invoice.invoiceNumber}`,
      titleAr: `${invoice.documentType === 'DEBIT_NOTE' ? 'إشعار مدين (مرتجع شراء)' : 'فاتورة شراء'} ${invoice.invoiceNumber}`,
      meta: [
        { labelEn: 'Number', labelAr: 'الرقم', value: invoice.invoiceNumber },
        { labelEn: 'Date', labelAr: 'التاريخ', value: invoice.invoiceDate.toISOString().slice(0, 10) },
        ...(invoice.originalInvoice ? [{ labelEn: 'Original invoice', labelAr: 'الفاتورة الأصلية', value: invoice.originalInvoice.invoiceNumber }] : []),
        { labelEn: 'Status', labelAr: 'الحالة', value: statusText(invoice.status, lang) },
        { labelEn: 'Supplier', labelAr: 'المورد', value: `${party?.code ?? ''} ${partyName ?? ''}`.trim() },
        {
          labelEn: 'Branch',
          labelAr: 'الفرع',
          value: lang === 'ar' ? invoice.branch?.nameAr || invoice.branch?.nameEn || '' : invoice.branch?.nameEn || '',
        },
        { labelEn: 'Notes', labelAr: 'ملاحظات', value: invoice.notes ?? '' },
      ],
      lines: invoice.lines.map((l) => ({
        lineNumber: String(l.lineNumber),
        itemCode: l.item?.code ?? '',
        description: l.description || (lang === 'ar' ? l.item?.nameAr || l.item?.nameEn : l.item?.nameEn) || '',
        // Chosen unit and entered quantity; legacy rows fall back to base unit.
        unit: l.unitName ?? l.item?.unit ?? '',
        quantity: (l.unitQuantity ?? l.quantity).toFixed(MONEY),
        unitPrice: l.unitPrice.toFixed(MONEY),
        ...(invoiceHasDiscount(invoice.lines) ? { discount: lineDiscountOf(l).toFixed(MONEY) } : {}),
        taxAmount: l.taxAmount.toFixed(MONEY),
        lineTotal: l.lineTotal.toFixed(MONEY),
      })),
      totals: [
        { labelEn: 'Subtotal', labelAr: 'المجموع الفرعي', value: invoice.subTotal.toFixed(MONEY) },
        { labelEn: 'Tax', labelAr: 'الضريبة', value: invoice.taxAmount.toFixed(MONEY) },
        // Landed charges are part of what is owed, so they must show for the lines to add up to the total.
        ...(invoice.landedCostAmount && new Prisma.Decimal(String(invoice.landedCostAmount)).gt(0)
          ? [{ labelEn: 'Additional charges', labelAr: 'رسوم إضافية على الفاتورة', value: new Prisma.Decimal(String(invoice.landedCostAmount)).toFixed(MONEY) }]
          : []),
        { labelEn: 'Total', labelAr: 'الإجمالي', value: invoice.totalAmount.toFixed(MONEY) },
        ...paidTotals(invoice),
      ],
    });
  }

  private async salesOrder(
    companyId: string,
    id: string,
    branchScope: string[] | null,
    lang: 'ar' | 'en' = 'en',
  ): Promise<ReportTable> {
    const order = await this.prisma.salesOrder.findFirst({
      where: {
        id,
        companyId,
        deletedAt: null,
        ...(branchScope !== null ? { branchId: { in: branchScope } } : {}),
      },
      include: {
        customer: { select: { code: true, nameEn: true, nameAr: true } },
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: { item: { select: { code: true, nameEn: true, nameAr: true, unit: true } } },
        },
      },
    });
    if (!order) throw new NotFoundException({ code: 'SALES_ORDER_NOT_FOUND', message: 'Sales order not found' });
    return this.lineDocument({
      slug: 'sales-order',
      titleEn: `Sales order ${order.orderNumber}`,
      titleAr: `أمر بيع ${order.orderNumber}`,
      meta: [
        { labelEn: 'Number', labelAr: 'الرقم', value: order.orderNumber },
        { labelEn: 'Date', labelAr: 'التاريخ', value: order.orderDate.toISOString().slice(0, 10) },
        { labelEn: 'Status', labelAr: 'الحالة', value: statusText(order.status, lang) },
        {
          labelEn: 'Customer',
          labelAr: 'العميل',
          value: `${order.customer?.code ?? ''} ${(lang === 'ar' ? order.customer?.nameAr || order.customer?.nameEn : order.customer?.nameEn) ?? ''}`.trim(),
        },
      ],
      lines: order.lines.map((l) => ({
        lineNumber: String(l.lineNumber),
        itemCode: l.item?.code ?? '',
        description: l.description || (lang === 'ar' ? l.item?.nameAr || l.item?.nameEn : l.item?.nameEn) || '',
        unit: l.unitName ?? l.item?.unit ?? '',
        quantity: (l.unitQuantity ?? l.quantity).toFixed(MONEY),
        unitPrice: l.unitPrice.toFixed(MONEY),
        // Order line totals include tax, so the line's tax is the part of the total that the rate accounts for.
        taxAmount: l.lineTotal.mul(l.taxRate).div(l.taxRate.plus(100)).toDecimalPlaces(4).toFixed(MONEY),
        lineTotal: l.lineTotal.toFixed(MONEY),
      })),
      totals: [
        { labelEn: 'Tax', labelAr: 'الضريبة', value: order.taxAmount.toFixed(MONEY) },
        { labelEn: 'Total', labelAr: 'الإجمالي', value: order.totalAmount.toFixed(MONEY) },
      ],
    });
  }

  private async purchaseOrder(
    companyId: string,
    id: string,
    branchScope: string[] | null,
    lang: 'ar' | 'en' = 'en',
  ): Promise<ReportTable> {
    const order = await this.prisma.purchaseOrder.findFirst({
      where: {
        id,
        companyId,
        deletedAt: null,
        ...(branchScope !== null ? { branchId: { in: branchScope } } : {}),
      },
      include: {
        supplier: { select: { code: true, nameEn: true, nameAr: true } },
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: { item: { select: { code: true, nameEn: true, nameAr: true, unit: true } } },
        },
      },
    });
    if (!order) throw new NotFoundException({ code: 'PURCHASE_ORDER_NOT_FOUND', message: 'Purchase order not found' });
    return this.lineDocument({
      slug: 'purchase-order',
      titleEn: `Purchase order ${order.orderNumber}`,
      titleAr: `أمر شراء ${order.orderNumber}`,
      meta: [
        { labelEn: 'Number', labelAr: 'الرقم', value: order.orderNumber },
        { labelEn: 'Date', labelAr: 'التاريخ', value: order.orderDate.toISOString().slice(0, 10) },
        { labelEn: 'Status', labelAr: 'الحالة', value: statusText(order.status, lang) },
        {
          labelEn: 'Supplier',
          labelAr: 'المورد',
          value: `${order.supplier?.code ?? ''} ${(lang === 'ar' ? order.supplier?.nameAr || order.supplier?.nameEn : order.supplier?.nameEn) ?? ''}`.trim(),
        },
      ],
      lines: order.lines.map((l) => ({
        lineNumber: String(l.lineNumber),
        itemCode: l.item?.code ?? '',
        description: l.description || (lang === 'ar' ? l.item?.nameAr || l.item?.nameEn : l.item?.nameEn) || '',
        unit: l.unitName ?? l.item?.unit ?? '',
        quantity: (l.unitQuantity ?? l.quantity).toFixed(MONEY),
        unitPrice: l.unitPrice.toFixed(MONEY),
        // Order line totals include tax, so the line's tax is the part of the total that the rate accounts for.
        taxAmount: l.lineTotal.mul(l.taxRate).div(l.taxRate.plus(100)).toDecimalPlaces(4).toFixed(MONEY),
        lineTotal: l.lineTotal.toFixed(MONEY),
      })),
      totals: [
        { labelEn: 'Tax', labelAr: 'الضريبة', value: order.taxAmount.toFixed(MONEY) },
        { labelEn: 'Total', labelAr: 'الإجمالي', value: order.totalAmount.toFixed(MONEY) },
      ],
    });
  }

  /// A quotation as a file. The columns are the offer's own layout, in its
  /// own order and with its own labels, so the spreadsheet matches the printed
  /// page. A table title is added as the first column because a flat file
  /// loses the section headings the page shows.
  private async salesQuotation(
    companyId: string,
    id: string,
    lang: 'ar' | 'en',
    branchScope: string[] | null,
  ): Promise<ReportTable> {
    const quotation = await this.prisma.quotation.findFirst({
      where: {
        id,
        companyId,
        deletedAt: null,
        ...(branchScope !== null ? { branchId: { in: branchScope } } : {}),
      },
      include: {
        customer: { select: { code: true, nameEn: true, nameAr: true } },
        tables: {
          orderBy: { sortOrder: 'asc' },
          include: {
            lines: {
              orderBy: { lineNumber: 'asc' },
              include: { item: { select: { code: true, nameEn: true, nameAr: true } } },
            },
          },
        },
      },
    });
    if (!quotation) throw new NotFoundException({ code: 'QUOTATION_NOT_FOUND', message: 'Quotation not found' });

    const layout = normalizeColumns(quotation.columns).filter((column) => column.visible);
    const columns: TableColumn[] = [
      { key: 'table', labelEn: 'Table', labelAr: 'الجدول', width: 18 },
      ...layout.map((column) => ({
        key: column.key,
        labelEn: columnLabel(column, 'en'),
        labelAr: columnLabel(column, 'ar'),
        // Built-in money columns carry their flag in the layout; a
        // user-defined column is never looked up in the built-in catalogue,
        // where its key does not exist.
        numeric: column.numeric === true,
        width: Math.max(8, column.width * 6),
      })),
    ];

    const rows: Array<Record<string, unknown>> = [];
    for (const table of quotation.tables) {
      for (const line of table.lines) {
        const description =
          line.description ||
          (lang === 'ar' ? line.item?.nameAr || line.item?.nameEn : line.item?.nameEn) ||
          '';
        const row: Record<string, unknown> = {
          table: table.title,
          itemCode: line.item?.code ?? '',
          description,
          countryOfOrigin: line.countryOfOrigin ?? '',
          unit: line.unit ?? '',
          quantity: line.quantity.toFixed(MONEY),
          unitPrice: line.unitPrice.toFixed(MONEY),
          lineTotal: line.lineTotal.toFixed(MONEY),
        };
        // The value under each user-defined column is stored per line; a line
        // that left it blank must still produce a cell, not shift the row.
        const custom = (line.customValues as Record<string, unknown> | null) ?? {};
        for (const column of layout) {
          if (column.key in row) continue;
          const value = custom[column.key];
          row[column.key] =
            typeof value === 'string'
              ? value
              : value === undefined || value === null
                ? ''
                : String(value);
        }
        rows.push(row);
      }
    }

    const party = quotation.customer;
    const partyName = lang === 'ar' ? party?.nameAr || party?.nameEn : party?.nameEn;
    const tableDiscounts = quotation.tables.reduce(
      (sum: number, table: { discountTotal: unknown }) => sum + Number(table.discountTotal),
      0,
    );
    const quotationDiscount = Number(quotation.discountTotal) - tableDiscounts;
    return {
      slug: 'sales-quotation',
      titleEn: `Quotation ${quotation.quotationNumber}`,
      titleAr: `عرض سعر ${quotation.quotationNumber}`,
      meta: [
        { labelEn: 'Number', labelAr: 'الرقم', value: quotation.quotationNumber },
        { labelEn: 'Date', labelAr: 'التاريخ', value: quotation.quotationDate.toISOString().slice(0, 10) },
        {
          labelEn: 'Valid until',
          labelAr: 'صالح حتى',
          value: quotation.validUntil?.toISOString().slice(0, 10) ?? '',
        },
        {
          labelEn: 'Customer',
          labelAr: 'العميل',
          value: `${party?.code ?? ''} ${partyName ?? ''}`.trim(),
        },
        { labelEn: 'Subject', labelAr: 'الموضوع', value: quotation.subject ?? '' },
        { labelEn: 'Currency', labelAr: 'العملة', value: quotation.currency },
        { labelEn: 'Version', labelAr: 'الإصدار', value: String(quotation.version) },
        { labelEn: 'Status', labelAr: 'الحالة', value: statusText(quotation.status, lang) },
      ].filter((item) => item.value.trim().length > 0),
      columns,
      rows,
      totals: [
        { labelEn: 'Subtotal', labelAr: 'الإجمالي قبل الخصم', value: quotation.subTotal.toFixed(MONEY) },
        { labelEn: 'Table discounts', labelAr: 'خصومات الجداول', value: tableDiscounts.toFixed(MONEY) },
        {
          labelEn: 'Quotation discount',
          labelAr: 'خصم العرض',
          value: (quotationDiscount > 0 ? quotationDiscount : 0).toFixed(MONEY),
        },
        { labelEn: 'Total', labelAr: 'الإجمالي النهائي', value: quotation.totalAmount.toFixed(MONEY) },
      ],
      notes: [
        { en: 'This offer is not a tax invoice.', ar: 'هذا العرض ليس فاتورة ضريبية.' },
        ...(quotation.terms ? [{ en: quotation.terms, ar: quotation.terms }] : []),
      ],
    };
  }

  private async cashVoucher(
    companyId: string,
    id: string,
    lang: 'ar' | 'en',
    branchScope: string[] | null,
  ): Promise<ReportTable> {
    const voucher = await this.prisma.cashVoucher.findFirst({
      where: {
        id,
        companyId,
        deletedAt: null,
        ...(branchScope !== null ? { branchId: { in: branchScope } } : {}),
      },
      include: {
        cashAccount: { select: { code: true, nameEn: true, nameAr: true } },
        customer: { select: { code: true, nameEn: true, nameAr: true } },
        supplier: { select: { code: true, nameEn: true, nameAr: true } },
        allocations: {
          include: {
            salesInvoice: { select: { invoiceNumber: true, totalAmount: true } },
            purchaseInvoice: { select: { invoiceNumber: true, totalAmount: true } },
          },
        },
      },
    });
    if (!voucher) throw new NotFoundException({ code: 'CASH_VOUCHER_NOT_FOUND', message: 'Cash voucher not found' });
    const party =
      voucher.customer
        ? `${voucher.customer.code} ${lang === 'ar' ? voucher.customer.nameAr || voucher.customer.nameEn : voucher.customer.nameEn}`
        : voucher.supplier
          ? `${voucher.supplier.code} ${lang === 'ar' ? voucher.supplier.nameAr || voucher.supplier.nameEn : voucher.supplier.nameEn}`
          : '';
    const cashName =
      lang === 'ar'
        ? voucher.cashAccount.nameAr || voucher.cashAccount.nameEn
        : voucher.cashAccount.nameEn;
    return {
      slug: 'cash-voucher',
      titleEn: `${voucher.kind === 'RECEIPT' ? 'Receipt voucher' : 'Payment voucher'} ${voucher.voucherNumber}`,
      titleAr: `${voucher.kind === 'RECEIPT' ? 'سند قبض' : 'سند صرف'} ${voucher.voucherNumber}`,
      meta: [
        { labelEn: 'Number', labelAr: 'الرقم', value: voucher.voucherNumber },
        { labelEn: 'Date', labelAr: 'التاريخ', value: voucher.voucherDate.toISOString().slice(0, 10) },
        { labelEn: 'Kind', labelAr: 'النوع', value: voucher.kind === 'RECEIPT' ? (lang === 'ar' ? 'سند قبض' : 'Receipt voucher') : (lang === 'ar' ? 'سند صرف' : 'Payment voucher') },
        { labelEn: 'Status', labelAr: 'الحالة', value: statusText(voucher.status, lang) },
        { labelEn: 'Cash / bank', labelAr: 'الخزينة / البنك', value: `${voucher.cashAccount.code} ${cashName}` },
        { labelEn: 'Party', labelAr: 'الطرف', value: party },
        { labelEn: 'Description', labelAr: 'البيان', value: voucher.description ?? '' },
        { labelEn: 'Currency', labelAr: 'العملة', value: voucher.currency },
      ],
      columns: [
        { key: 'document', labelEn: 'Document', labelAr: 'المستند', width: 22 },
        { key: 'amount', labelEn: 'Amount', labelAr: 'المبلغ', numeric: true, width: 16 },
      ],
      rows:
        voucher.allocations.length > 0
          ? [
              ...voucher.allocations.map((a) => ({
                document: a.salesInvoice?.invoiceNumber || a.purchaseInvoice?.invoiceNumber || '',
                amount: a.amount.toFixed(MONEY),
              })),
              // Money received or paid that is not tied to an invoice, so the lines add up to the total.
              ...onAccountRow(voucher.amount, voucher.allocations.map((a) => a.amount), lang),
            ]
          : [{ document: voucher.description ?? voucher.voucherNumber, amount: voucher.amount.toFixed(MONEY) }],
      totals: [{ labelEn: 'Amount', labelAr: 'المبلغ', value: voucher.amount.toFixed(MONEY) }],
      notes: [],
    };
  }

  private async journalEntry(
    companyId: string,
    id: string,
    lang: 'ar' | 'en',
    branchScope: string[] | null,
  ): Promise<ReportTable> {
    const entry = await this.prisma.journalEntry.findFirst({
      where: {
        id,
        companyId,
        ...(branchScope !== null ? { branchId: { in: branchScope } } : {}),
      },
      include: {
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: { account: { select: { code: true, nameEn: true, nameAr: true } } },
        },
      },
    });
    if (!entry) throw new NotFoundException({ code: 'JOURNAL_ENTRY_NOT_FOUND', message: 'Journal entry not found' });
    return {
      slug: 'journal-entry',
      titleEn: `Journal ${entry.entryNumber}`,
      titleAr: `قيد يومية ${entry.entryNumber}`,
      meta: [
        { labelEn: 'Number', labelAr: 'الرقم', value: entry.entryNumber },
        { labelEn: 'Date', labelAr: 'التاريخ', value: entry.entryDate.toISOString().slice(0, 10) },
        { labelEn: 'Status', labelAr: 'الحالة', value: statusText(entry.status, lang) },
        { labelEn: 'Description', labelAr: 'البيان', value: entry.description ?? '' },
      ],
      columns: [
        { key: 'lineNumber', labelEn: '#', labelAr: '#', numeric: true, width: 6 },
        { key: 'account', labelEn: 'Account', labelAr: 'الحساب', width: 36 },
        { key: 'debit', labelEn: 'Debit', labelAr: 'مدين', numeric: true, width: 16 },
        { key: 'credit', labelEn: 'Credit', labelAr: 'دائن', numeric: true, width: 16 },
        { key: 'memo', labelEn: 'Memo', labelAr: 'البيان', width: 28 },
      ],
      rows: entry.lines.map((l) => ({
        lineNumber: String(l.lineNumber),
        account: `${l.account.code} ${lang === 'ar' ? l.account.nameAr || l.account.nameEn : l.account.nameEn}`,
        debit: l.debit.toFixed(MONEY),
        credit: l.credit.toFixed(MONEY),
        memo: l.description ?? '',
      })),
      totals: [
        { labelEn: 'Debit', labelAr: 'مدين', value: entry.totalDebit.toFixed(MONEY) },
        { labelEn: 'Credit', labelAr: 'دائن', value: entry.totalCredit.toFixed(MONEY) },
      ],
      notes: [],
    };
  }

  private lineDocument(input: {
    slug: string;
    titleEn: string;
    titleAr: string;
    meta: ReportTable['meta'];
    lines: Array<Record<string, string>>;
    totals: ReportTable['totals'];
  }): ReportTable {
    return {
      slug: input.slug,
      titleEn: input.titleEn,
      titleAr: input.titleAr,
      meta: input.meta,
      columns: [
        { key: 'lineNumber', labelEn: '#', labelAr: '#', numeric: true, width: 6 },
        { key: 'itemCode', labelEn: 'Item', labelAr: 'الصنف', width: 14 },
        { key: 'description', labelEn: 'Description', labelAr: 'الوصف', width: 32 },
        { key: 'unit', labelEn: 'Unit', labelAr: 'الوحدة', width: 10 },
        { key: 'quantity', labelEn: 'Qty', labelAr: 'الكمية', numeric: true, width: 12 },
        { key: 'unitPrice', labelEn: 'Price', labelAr: 'السعر', numeric: true, width: 14 },
        ...(input.lines.some((row) => row.discount !== undefined)
          ? [{ key: 'discount', labelEn: 'Discount', labelAr: 'الخصم', numeric: true, width: 12 }]
          : []),
        ...(input.lines.some((row) => row.taxAmount !== undefined && Number(row.taxAmount) > 0)
          ? [{ key: 'taxAmount', labelEn: 'Tax', labelAr: 'الضريبة', numeric: true, width: 12 }]
          : []),
        // The line's value before tax. «الإجمالي» belongs to the summary only:
        // a column with the same word beside the price reads as if the two
        // figures were the same thing.
        { key: 'lineTotal', labelEn: 'Net', labelAr: 'الصافي', numeric: true, width: 14 },
      ],
      rows: input.lines,
      totals: input.totals,
      notes: [],
    };
  }
}
