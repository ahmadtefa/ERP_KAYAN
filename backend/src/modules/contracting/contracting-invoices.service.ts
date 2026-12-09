import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AccountMapService } from '../accounting/account-map.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { PostingLine, PostingService } from '../accounting/posting.service';
import { ContractingGate } from './contracting.gate';
import { ContractingService } from './contracting.service';

const MONEY_SCALE = 4;
const HUNDRED = new Prisma.Decimal(100);

const round4 = (value: Prisma.Decimal) => value.toDecimalPlaces(MONEY_SCALE, Prisma.Decimal.ROUND_HALF_UP);
const money = (value: Prisma.Decimal | null | undefined) => (value ?? new Prisma.Decimal(0)).toFixed(2);

function decimalOf(value: unknown, field: string, options: { min?: number; allowZero?: boolean } = {}): Prisma.Decimal {
  const raw = value === null || value === undefined ? '' : String(value).trim();
  if (raw === '') {
    if (options.allowZero) return new Prisma.Decimal(0);
    throw fieldRefusal(field, 'مطلوب قيمة رقمية.');
  }
  let parsed: Prisma.Decimal;
  try {
    parsed = new Prisma.Decimal(raw);
  } catch {
    throw fieldRefusal(field, 'القيمة لازم تكون رقم.');
  }
  if (!parsed.isFinite()) throw fieldRefusal(field, 'القيمة لازم تكون رقم.');
  if (options.allowZero === false && parsed.isZero()) throw fieldRefusal(field, 'القيمة لازم تكون أكبر من صفر.');
  if (options.min !== undefined && parsed.lessThan(options.min)) throw fieldRefusal(field, `القيمة لازم تكون ${options.min} أو أكبر.`);
  return round4(parsed);
}

function fieldRefusal(field: string, messageAr: string): BadRequestException {
  return new BadRequestException({ code: 'CONTRACTING_FIELD_INVALID', message: messageAr, params: { field } });
}

function isoDate(value: unknown, field: string): string {
  const text = String(value ?? '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw fieldRefusal(field, 'التاريخ لازم يكون بصيغة سنة-شهر-يوم.');
  const parsed = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) throw fieldRefusal(field, 'التاريخ غير صحيح.');
  return text;
}

export interface ContractingInvoiceLineInput {
  itemId?: string;
  description?: string;
  quantity?: unknown;
  unitName?: string;
  unitPrice?: unknown;
  taxRate?: unknown;
}

export interface ContractingInvoiceInput {
  contractId?: string;
  invoiceDate?: string;
  pricingMode?: string;
  /// Whether the customer's copy prints a price on each item. Off unless asked.
  showItemPrices?: unknown;
  lumpAmount?: unknown;
  lumpTaxRate?: unknown;
  discountType?: string | null;
  discountPercent?: unknown;
  discountAmount?: unknown;
  notes?: string;
  lines?: ContractingInvoiceLineInput[];
}

export interface ContractingReturnInput {
  returnDate?: string;
  netAmount?: unknown;
  taxAmount?: unknown;
  reason?: string;
}

interface PricedLine {
  lineNumber: number;
  itemId: string;
  description: string | null;
  quantity: Prisma.Decimal;
  unitName: string | null;
  unitPrice: Prisma.Decimal;
  taxRate: Prisma.Decimal;
  lineTotal: Prisma.Decimal;
  taxAmount: Prisma.Decimal;
  grossLineTotal: Prisma.Decimal;
}

/**
 * «فاتورة توريد وتركيب»: the add-on's own sales document.
 *
 * It is not a sales invoice and it does not issue stock. What it supplies was
 * taken out of the store earlier, by an «إذن صرف» against the contract, and is
 * standing in work in progress. Posting this document sells that work: it
 * debits the customer, credits the station's revenue and tax, and takes the
 * whole of the work in progress standing for the contract onto its own cost,
 * which is what gives the invoice - and «ربح المحطة» - a margin.
 */
@Injectable()
export class ContractingInvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly gate: ContractingGate,
    private readonly contracting: ContractingService,
    private readonly numbers: DocumentNumberService,
    private readonly accounts: AccountMapService,
    private readonly posting: PostingService,
  ) {}

  // ── creating a draft ───────────────────────────────────────────────────

  async create(companyId: string, branchId: string | null, userId: string, input: ContractingInvoiceInput) {
    const state = await this.gate.require(companyId);
    if (!branchId) {
      throw new BadRequestException({ code: 'USER_NO_BRANCH', message: 'المستخدم المسجّل مش مربوط بفرع، فمش ممكن تترحّل الفاتورة.' });
    }
    const contractId = String(input.contractId ?? '').trim();
    if (!contractId) throw fieldRefusal('contractId', 'اختار العقد.');
    const contract = await this.contracting.contractRow(this.prisma, companyId, contractId);
    const invoiceDate = isoDate(input.invoiceDate, 'invoiceDate');
    const pricingMode = String(input.pricingMode ?? '').trim().toUpperCase();
    if (pricingMode !== 'LUMP' && pricingMode !== 'ITEMIZED') {
      throw fieldRefusal('pricingMode', 'اختار طريقة التسعير: مبلغ إجمالي للمحطة أو سعر لكل بند.');
    }
    // A separate decision from how the total is worked out: the station is sold
    // as one job, so the customer's copy shows no item prices unless the
    // invoice says so.
    const showItemPrices =
      input.showItemPrices === true || String(input.showItemPrices ?? '').trim().toLowerCase() === 'true';
    const rawLines = Array.isArray(input.lines) ? input.lines : [];
    if (rawLines.length === 0) {
      throw fieldRefusal('lines', 'الفاتورة لازم يكون فيها بند واحد على الأقل (الصنف والكمية والوحدة).');
    }
    const lines = await this.priceLines(companyId, rawLines, pricingMode);
    const totals = this.totalsOf(pricingMode, lines, input);

    const created = await this.prisma.$transaction(async (tx) => {
      const invoiceNumber = await this.numbers.next(tx, companyId, 'CONTRACTING_INVOICE', 'TI');
      const id = randomUUID();
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "contracting_invoices" (
          "id", "companyId", "branchId", "contractId", "customerId", "invoiceNumber", "invoiceDate", "pricingMode", "showItemPrices",
          "lumpAmount", "lumpTaxRate", "discountType", "discountPercent", "discountAmount",
          "subTotal", "taxAmount", "totalAmount", "notes", "createdBy")
        VALUES (${id}::uuid, ${companyId}::uuid, ${branchId}::uuid, ${contractId}::uuid, ${contract.customerId}::uuid,
          ${invoiceNumber}, ${invoiceDate}::date, ${pricingMode}, ${showItemPrices},
          ${totals.lumpAmount.toFixed(4)}::numeric, ${totals.lumpTaxRate.toFixed(4)}::numeric,
          ${totals.discountType}, ${totals.discountPercent.toFixed(4)}::numeric, ${totals.discountAmount.toFixed(4)}::numeric,
          ${totals.subTotal.toFixed(4)}::numeric, ${totals.taxAmount.toFixed(4)}::numeric, ${totals.totalAmount.toFixed(4)}::numeric,
          ${String(input.notes ?? '').trim().slice(0, 1000) || null}, ${userId}::uuid)`);
      for (const line of lines) {
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "contracting_invoice_lines" (
            "id", "invoiceId", "lineNumber", "itemId", "description", "quantity", "unitName",
            "unitPrice", "taxRate", "lineTotal", "taxAmount", "grossLineTotal")
          VALUES (${randomUUID()}::uuid, ${id}::uuid, ${line.lineNumber}, ${line.itemId}::uuid, ${line.description},
            ${line.quantity.toFixed(4)}::numeric, ${line.unitName},
            ${line.unitPrice.toFixed(4)}::numeric, ${line.taxRate.toFixed(4)}::numeric,
            ${line.lineTotal.toFixed(4)}::numeric, ${line.taxAmount.toFixed(4)}::numeric, ${line.grossLineTotal.toFixed(4)}::numeric)`);
      }
      return id;
    }, { maxWait: 10000, timeout: 30000 });

    await this.audit.record({
      companyId,
      userId,
      action: 'CREATE',
      entity: 'contracting_invoices',
      entityId: created,
      after: { contractId, pricingMode, showItemPrices, totalAmount: totals.totalAmount.toFixed(2) },
    });
    return this.get(companyId, created);
  }

  /**
   * Prices the lines.
   *
   * In lump mode the items carry a quantity and a unit and no price at all: the
   * money is one figure for the station, and a price on a line would print a
   * number the owner never agreed to. In itemized mode each line carries its
   * own price and rate.
   */
  private async priceLines(companyId: string, rawLines: ContractingInvoiceLineInput[], pricingMode: string): Promise<PricedLine[]> {
    const itemIds = [...new Set(rawLines.map((line) => String(line.itemId ?? '').trim()).filter(Boolean))];
    const items = itemIds.length
      ? await this.prisma.item.findMany({ where: { companyId, id: { in: itemIds }, deletedAt: null }, select: { id: true, nameAr: true, unit: true } })
      : [];
    const byId = new Map(items.map((item) => [item.id, item]));

    return rawLines.map((raw, index) => {
      const itemId = String(raw.itemId ?? '').trim();
      const item = byId.get(itemId);
      if (!item) {
        throw fieldRefusal(`lines[${index}].itemId`, `البند رقم ${index + 1}: اختار صنف من أصناف الشركة.`);
      }
      const quantity = decimalOf(raw.quantity, `lines[${index}].quantity`, { min: 0 });
      if (quantity.lessThanOrEqualTo(0)) {
        throw fieldRefusal(`lines[${index}].quantity`, `البند رقم ${index + 1}: الكمية لازم تكون أكبر من صفر.`);
      }
      const unitName = String(raw.unitName ?? '').trim().slice(0, 40) || item.unit || null;
      const description = String(raw.description ?? '').trim().slice(0, 500) || item.nameAr;
      if (pricingMode === 'LUMP') {
        return {
          lineNumber: index + 1,
          itemId,
          description,
          quantity,
          unitName,
          unitPrice: new Prisma.Decimal(0),
          taxRate: new Prisma.Decimal(0),
          lineTotal: new Prisma.Decimal(0),
          taxAmount: new Prisma.Decimal(0),
          grossLineTotal: new Prisma.Decimal(0),
        };
      }
      const unitPrice = decimalOf(raw.unitPrice, `lines[${index}].unitPrice`, { min: 0 });
      const taxRate = decimalOf(raw.taxRate ?? 0, `lines[${index}].taxRate`, { min: 0, allowZero: true });
      if (taxRate.greaterThan(HUNDRED)) throw fieldRefusal(`lines[${index}].taxRate`, `البند رقم ${index + 1}: نسبة الضريبة لازم تكون بين 0 و100.`);
      const grossLineTotal = round4(quantity.mul(unitPrice));
      return {
        lineNumber: index + 1,
        itemId,
        description,
        quantity,
        unitName,
        unitPrice,
        taxRate,
        lineTotal: grossLineTotal,
        taxAmount: round4(grossLineTotal.mul(taxRate).div(HUNDRED)),
        grossLineTotal,
      };
    });
  }

  /**
   * The document's totals.
   *
   * Lump mode computes tax once, on the total after the discount, and never on
   * the items. Itemized mode takes the discount off the sum and shares it over
   * the lines in proportion to their value, so the line taxes still add up to
   * the document's tax to the piastre.
   */
  private totalsOf(pricingMode: string, lines: PricedLine[], input: ContractingInvoiceInput) {
    const discountType = input.discountType ? String(input.discountType).trim().toUpperCase() : null;
    const discountPercent = decimalOf(input.discountPercent ?? 0, 'discountPercent', { min: 0, allowZero: true });
    const discountAmountInput = decimalOf(input.discountAmount ?? 0, 'discountAmount', { min: 0, allowZero: true });
    if (discountPercent.greaterThan(HUNDRED)) throw fieldRefusal('discountPercent', 'نسبة الخصم لازم تكون بين 0 و100.');

    if (pricingMode === 'LUMP') {
      const lumpAmount = decimalOf(input.lumpAmount, 'lumpAmount', { min: 0 });
      if (lumpAmount.lessThanOrEqualTo(0)) throw fieldRefusal('lumpAmount', 'اكتب إجمالي قيمة التوريد والتركيب.');
      const lumpTaxRate = decimalOf(input.lumpTaxRate ?? 0, 'lumpTaxRate', { min: 0, allowZero: true });
      if (lumpTaxRate.greaterThan(HUNDRED)) throw fieldRefusal('lumpTaxRate', 'نسبة الضريبة لازم تكون بين 0 و100.');
      const discountAmount = this.discountValue(lumpAmount, discountType, discountPercent, discountAmountInput);
      const subTotal = round4(lumpAmount.minus(discountAmount));
      const taxAmount = round4(subTotal.mul(lumpTaxRate).div(HUNDRED));
      return {
        lumpAmount,
        lumpTaxRate,
        discountType: discountAmount.isZero() ? null : discountType,
        discountPercent: discountType === 'PERCENT' ? discountPercent : new Prisma.Decimal(0),
        discountAmount,
        subTotal,
        taxAmount,
        totalAmount: round4(subTotal.plus(taxAmount)),
      };
    }

    const gross = lines.reduce((sum, line) => sum.plus(line.grossLineTotal), new Prisma.Decimal(0));
    const discountAmount = this.discountValue(gross, discountType, discountPercent, discountAmountInput);
    const net = round4(gross.minus(discountAmount));
    // The discount is shared over the lines by value, with the rounding
    // remainder on the last line, so the lines always add up to the document.
    let allocated = new Prisma.Decimal(0);
    let taxTotal = new Prisma.Decimal(0);
    lines.forEach((line, index) => {
      const share = index === lines.length - 1
        ? round4(discountAmount.minus(allocated))
        : round4(gross.isZero() ? new Prisma.Decimal(0) : discountAmount.mul(line.grossLineTotal).div(gross));
      allocated = allocated.plus(share);
      line.lineTotal = round4(line.grossLineTotal.minus(share));
      line.taxAmount = round4(line.lineTotal.mul(line.taxRate).div(HUNDRED));
      taxTotal = taxTotal.plus(line.taxAmount);
    });
    return {
      lumpAmount: new Prisma.Decimal(0),
      lumpTaxRate: new Prisma.Decimal(0),
      discountType: discountAmount.isZero() ? null : discountType,
      discountPercent: discountType === 'PERCENT' ? discountPercent : new Prisma.Decimal(0),
      discountAmount,
      subTotal: net,
      taxAmount: round4(taxTotal),
      totalAmount: round4(net.plus(taxTotal)),
    };
  }

  private discountValue(base: Prisma.Decimal, type: string | null, percent: Prisma.Decimal, amount: Prisma.Decimal): Prisma.Decimal {
    if (!type || type === 'NONE') return new Prisma.Decimal(0);
    if (type === 'PERCENT') return round4(base.mul(percent).div(HUNDRED));
    if (type === 'AMOUNT') {
      if (amount.greaterThan(base)) throw fieldRefusal('discountAmount', 'الخصم أكبر من قيمة الفاتورة.');
      return round4(amount);
    }
    throw fieldRefusal('discountType', 'نوع الخصم لازم يكون نسبة أو مبلغ.');
  }

  // ── reading ────────────────────────────────────────────────────────────

  async list(companyId: string, contractId?: string) {
    await this.gate.require(companyId);
    const scope = contractId ? Prisma.sql`AND i."contractId" = ${contractId}::uuid` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<{
      id: string; invoiceNumber: string; invoiceDate: Date; contractId: string; contractCode: string; titleAr: string;
      customerName: string | null; pricingMode: string; subTotal: Prisma.Decimal; taxAmount: Prisma.Decimal;
      totalAmount: Prisma.Decimal; wipClosed: Prisma.Decimal; status: string;
    }[]>(Prisma.sql`
      SELECT i.id, i."invoiceNumber", i."invoiceDate", i."contractId", c.code AS "contractCode", c."titleAr",
             cu."nameAr" AS "customerName", i."pricingMode", i."subTotal", i."taxAmount", i."totalAmount", i."wipClosed", i.status
        FROM "contracting_invoices" i
        JOIN contracts c ON c.id = i."contractId"
        LEFT JOIN customers cu ON cu.id = i."customerId"
       WHERE i."companyId" = ${companyId}::uuid ${scope}
       ORDER BY i."invoiceDate" DESC, i."invoiceNumber" DESC`);
    return {
      items: rows.map((row) => ({
        id: row.id,
        invoiceNumber: row.invoiceNumber,
        invoiceDate: row.invoiceDate.toISOString().slice(0, 10),
        contractId: row.contractId,
        contractCode: row.contractCode,
        titleAr: row.titleAr,
        customerName: row.customerName,
        pricingMode: row.pricingMode,
        subTotal: money(row.subTotal),
        taxAmount: money(row.taxAmount),
        totalAmount: money(row.totalAmount),
        wipClosed: money(row.wipClosed),
        status: row.status,
      })),
    };
  }

  async get(companyId: string, id: string) {
    await this.gate.require(companyId);
    const rows = await this.prisma.$queryRaw<{
      id: string; invoiceNumber: string; invoiceDate: Date; contractId: string; contractCode: string; titleAr: string;
      customerId: string; customerName: string | null; pricingMode: string; showItemPrices: boolean;
      lumpAmount: Prisma.Decimal; lumpTaxRate: Prisma.Decimal;
      discountType: string | null; discountPercent: Prisma.Decimal; discountAmount: Prisma.Decimal;
      subTotal: Prisma.Decimal; taxAmount: Prisma.Decimal; totalAmount: Prisma.Decimal; wipClosed: Prisma.Decimal;
      status: string; journalEntryId: string | null; notes: string | null; postedAt: Date | null;
    }[]>(Prisma.sql`
      SELECT i.*, c.code AS "contractCode", c."titleAr", cu."nameAr" AS "customerName"
        FROM "contracting_invoices" i
        JOIN contracts c ON c.id = i."contractId"
        LEFT JOIN customers cu ON cu.id = i."customerId"
       WHERE i.id = ${id}::uuid AND i."companyId" = ${companyId}::uuid`);
    const invoice = rows[0];
    if (!invoice) throw new NotFoundException({ code: 'CONTRACTING_INVOICE_NOT_FOUND', message: 'الفاتورة مش موجودة.' });
    const lines = await this.prisma.$queryRaw<{
      id: string; lineNumber: number; itemId: string | null; itemName: string | null; description: string | null;
      quantity: Prisma.Decimal; unitName: string | null; unitPrice: Prisma.Decimal; taxRate: Prisma.Decimal;
      lineTotal: Prisma.Decimal; taxAmount: Prisma.Decimal; grossLineTotal: Prisma.Decimal;
    }[]>(Prisma.sql`
      SELECT l.*, it."nameAr" AS "itemName"
        FROM "contracting_invoice_lines" l LEFT JOIN items it ON it.id = l."itemId"
       WHERE l."invoiceId" = ${id}::uuid ORDER BY l."lineNumber"`);

    const returns = await this.prisma.$queryRaw<{
      id: string; returnNumber: string; returnDate: Date; net: Prisma.Decimal; tax: Prisma.Decimal;
      total: Prisma.Decimal; cost: Prisma.Decimal; reason: string | null; journalEntryId: string | null;
    }[]>(Prisma.sql`
      SELECT id, "returnNumber", "returnDate", net, tax, total, cost, reason, "journalEntryId"
        FROM "contracting_invoice_returns"
       WHERE "invoiceId" = ${id}::uuid AND "companyId" = ${companyId}::uuid
       ORDER BY "returnDate", "createdAt"`);
    const returnedNet = returns.reduce((sum, row) => sum.plus(row.net), new Prisma.Decimal(0));
    const returnedTax = returns.reduce((sum, row) => sum.plus(row.tax), new Prisma.Decimal(0));
    const returnedCost = returns.reduce((sum, row) => sum.plus(row.cost), new Prisma.Decimal(0));

    // Per-line margin: what is left of the invoice's own cost and of its own
    // sale once the returns have come off, shared over the lines by their
    // value, with the remainder on the last line, so the line margins always
    // add up to the invoice's margin.
    const netTotal = invoice.subTotal;
    const effectiveCost = round4(invoice.wipClosed.minus(returnedCost));
    const effectiveNet = round4(invoice.subTotal.minus(returnedNet));
    let allocatedCost = new Prisma.Decimal(0);
    let allocatedReturn = new Prisma.Decimal(0);
    const priced = lines.map((line, index) => {
      const last = index === lines.length - 1;
      const share = last
        ? round4(effectiveCost.minus(allocatedCost))
        : round4(netTotal.isZero() ? new Prisma.Decimal(0) : effectiveCost.mul(line.lineTotal).div(netTotal));
      const returnedShare = last
        ? round4(returnedNet.minus(allocatedReturn))
        : round4(netTotal.isZero() ? new Prisma.Decimal(0) : returnedNet.mul(line.lineTotal).div(netTotal));
      allocatedCost = allocatedCost.plus(share);
      allocatedReturn = allocatedReturn.plus(returnedShare);
      return {
        id: line.id,
        lineNumber: line.lineNumber,
        itemId: line.itemId,
        itemName: line.itemName,
        description: line.description,
        quantity: line.quantity.toFixed(4),
        unitName: line.unitName,
        unitPrice: money(line.unitPrice),
        taxRate: Number(line.taxRate),
        lineTotal: money(line.lineTotal),
        taxAmount: money(line.taxAmount),
        grossLineTotal: money(line.grossLineTotal),
        costShare: money(share),
        returnedNet: money(returnedShare),
        margin: money(round4(line.lineTotal.minus(returnedShare).minus(share))),
      };
    });

    return {
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      invoiceDate: invoice.invoiceDate.toISOString().slice(0, 10),
      contractId: invoice.contractId,
      contractCode: invoice.contractCode,
      titleAr: invoice.titleAr,
      customerId: invoice.customerId,
      customerName: invoice.customerName,
      pricingMode: invoice.pricingMode,
      showItemPrices: Boolean(invoice.showItemPrices),
      lumpAmount: money(invoice.lumpAmount),
      lumpTaxRate: Number(invoice.lumpTaxRate),
      discountType: invoice.discountType,
      discountPercent: Number(invoice.discountPercent),
      discountAmount: money(invoice.discountAmount),
      subTotal: money(invoice.subTotal),
      taxAmount: money(invoice.taxAmount),
      totalAmount: money(invoice.totalAmount),
      wipClosed: money(invoice.wipClosed),
      returnedNet: money(returnedNet),
      returnedTax: money(returnedTax),
      returnedCost: money(returnedCost),
      netOfReturns: money(effectiveNet),
      margin: money(round4(effectiveNet.minus(effectiveCost))),
      status: invoice.status,
      journalEntryId: invoice.journalEntryId,
      notes: invoice.notes,
      postedAt: invoice.postedAt ? invoice.postedAt.toISOString() : null,
      lines: priced,
      returns: returns.map((row) => ({
        id: row.id,
        returnNumber: row.returnNumber,
        returnDate: row.returnDate.toISOString().slice(0, 10),
        net: money(row.net),
        tax: money(row.tax),
        total: money(row.total),
        cost: money(row.cost),
        reason: row.reason,
        journalEntryId: row.journalEntryId,
      })),
    };
  }

  // ── a sales return on a posted invoice ─────────────────────────────────

  /**
   * «مردود على فاتورة توريد وتركيب».
   *
   * The customer gives back part of the work. The sale and its tax come off the
   * invoice, and the cost that invoice had taken onto itself goes back into the
   * contract's work in progress. Nothing about the contract changes state: the
   * next invoice on the contract closes that cost again, which is what keeps a
   * station that was invoiced and partly returned from staying closed.
   */
  async returnInvoice(companyId: string, userId: string, id: string, input: ContractingReturnInput) {
    const state = await this.gate.require(companyId);
    const wipAccountId = state.wipAccountId;
    if (!wipAccountId) {
      throw new BadRequestException({ code: 'CONTRACTING_ADDON_OFF', message: 'إضافة المقاولات مقفولة للشركة دي.' });
    }
    const returnDate = isoDate(input.returnDate, 'returnDate');
    const requestedNet = decimalOf(input.netAmount, 'netAmount', { min: 0 });
    if (requestedNet.lessThanOrEqualTo(0)) {
      throw fieldRefusal('netAmount', 'قيمة المردود لازم تكون أكبر من صفر.');
    }
    const reason = String(input.reason ?? '').trim().slice(0, 1000) || null;

    const result = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; branchId: string; contractId: string; customerId: string; invoiceNumber: string;
        invoiceDate: Date; subTotal: Prisma.Decimal; taxAmount: Prisma.Decimal; wipClosed: Prisma.Decimal; status: string;
      }[]>(Prisma.sql`
        SELECT id, "branchId", "contractId", "customerId", "invoiceNumber", "invoiceDate",
               "subTotal", "taxAmount", "wipClosed", status
          FROM "contracting_invoices" WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid FOR UPDATE`);
      const invoice = rows[0];
      if (!invoice) throw new NotFoundException({ code: 'CONTRACTING_INVOICE_NOT_FOUND', message: 'الفاتورة مش موجودة.' });
      if (invoice.status !== 'POSTED') {
        throw new BadRequestException({
          code: 'CONTRACTING_INVOICE_NOT_POSTED',
          message: `الفاتورة ${invoice.invoiceNumber} مش مترحّلة، فمفيش مردود عليها.`,
        });
      }
      const sums = await tx.$queryRaw<{ net: Prisma.Decimal; tax: Prisma.Decimal; cost: Prisma.Decimal }[]>(Prisma.sql`
        SELECT COALESCE(SUM(net), 0) AS net, COALESCE(SUM(tax), 0) AS tax, COALESCE(SUM(cost), 0) AS cost
          FROM "contracting_invoice_returns"
         WHERE "invoiceId" = ${invoice.id}::uuid AND "companyId" = ${companyId}::uuid`);
      const returnedNet = new Prisma.Decimal(sums[0]?.net ?? 0);
      const returnedTax = new Prisma.Decimal(sums[0]?.tax ?? 0);
      const returnedCost = new Prisma.Decimal(sums[0]?.cost ?? 0);

      const remainingNet = round4(invoice.subTotal.minus(returnedNet));
      if (requestedNet.greaterThan(remainingNet)) {
        throw new BadRequestException({
          code: 'CONTRACTING_RETURN_OVER_NET',
          message: `المردود أكبر من الباقي من الفاتورة: الباقي ${remainingNet.toFixed(2)}.`,
        });
      }
      const remainingTax = round4(invoice.taxAmount.minus(returnedTax));
      const rawTax = input.taxAmount;
      const tax = rawTax === undefined || rawTax === null || String(rawTax).trim() === ''
        ? (invoice.subTotal.isZero() ? new Prisma.Decimal(0) : round4(invoice.taxAmount.mul(requestedNet).div(invoice.subTotal)))
        : decimalOf(rawTax, 'taxAmount', { min: 0, allowZero: true });
      if (tax.greaterThan(remainingTax)) {
        throw new BadRequestException({
          code: 'CONTRACTING_RETURN_OVER_TAX',
          message: `ضريبة المردود أكبر من الباقي من ضريبة الفاتورة: الباقي ${remainingTax.toFixed(2)}.`,
        });
      }
      // The cost comes back in the same proportion the sale did, and never
      // beyond what this invoice actually closed.
      const remainingCost = round4(invoice.wipClosed.minus(returnedCost));
      const proportionalCost = invoice.subTotal.isZero()
        ? new Prisma.Decimal(0)
        : round4(invoice.wipClosed.mul(requestedNet).div(invoice.subTotal));
      const costBack = proportionalCost.greaterThan(remainingCost) ? remainingCost : proportionalCost;
      const total = round4(requestedNet.plus(tax));

      const contract = await this.contracting.contractRow(tx, companyId, invoice.contractId);
      const costCenterId = contract.costCenterId ?? (await this.contracting.costCenterOf(companyId, userId, contract.id));
      const accounts = await this.accounts.resolve(tx, companyId, [
        'salesReturns',
        'vatPayable',
        'accountsReceivable',
        'costOfGoodsSold',
      ]);
      const returnNumber = await this.numbers.next(tx, companyId, 'CONTRACTING_INVOICE_RETURN', 'TR');
      const returnId = randomUUID();

      const lines: PostingLine[] = [
        {
          accountId: accounts.salesReturns,
          debit: requestedNet,
          description: `مردود فاتورة توريد وتركيب ${invoice.invoiceNumber}`,
          costCenterId,
        },
      ];
      if (tax.greaterThan(0)) {
        lines.push({ accountId: accounts.vatPayable, debit: tax, description: `ضريبة مردود ${invoice.invoiceNumber}` });
      }
      lines.push({
        accountId: accounts.accountsReceivable,
        credit: total,
        description: `مردود ${returnNumber} - ${contract.code}`,
      });
      if (costBack.greaterThan(0)) {
        lines.push(
          { accountId: wipAccountId, debit: costBack, description: `رجوع تكلفة المحطة - ${contract.code}`, costCenterId },
          { accountId: accounts.costOfGoodsSold, credit: costBack, description: `عكس تكلفة ${invoice.invoiceNumber}`, costCenterId },
        );
      }

      const journal = await this.posting.post(tx, {
        companyId,
        branchId: invoice.branchId,
        userId,
        entryDate: new Date(`${returnDate}T00:00:00Z`),
        description: `مردود فاتورة توريد وتركيب ${invoice.invoiceNumber} - ${contract.code}`,
        sourceType: 'CONTRACTING_INVOICE_RETURN',
        sourceId: returnId,
        sourceNumber: returnNumber,
        lines,
      });

      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "contracting_invoice_returns" (
          "id", "companyId", "branchId", "invoiceId", "contractId", "returnNumber", "returnDate",
          "net", "tax", "total", "cost", "reason", "journalEntryId", "postedAt", "createdBy")
        VALUES (${returnId}::uuid, ${companyId}::uuid, ${invoice.branchId}::uuid, ${invoice.id}::uuid,
          ${invoice.contractId}::uuid, ${returnNumber}, ${returnDate}::date,
          ${requestedNet.toFixed(4)}::numeric, ${tax.toFixed(4)}::numeric, ${total.toFixed(4)}::numeric,
          ${costBack.toFixed(4)}::numeric, ${reason}, ${journal.id}::uuid, now(), ${userId}::uuid)`);

      return { id: returnId, returnNumber, journalId: journal.id, net: requestedNet, tax, cost: costBack };
    }, { maxWait: 10000, timeout: 30000 });

    await this.audit.record({
      companyId,
      userId,
      action: 'RETURN',
      entity: 'contracting_invoice_returns',
      entityId: result.id,
      after: {
        invoiceId: id,
        returnNumber: result.returnNumber,
        net: result.net.toFixed(2),
        costBack: result.cost.toFixed(2),
        journalEntryId: result.journalId,
      },
    });
    return this.get(companyId, id);
  }

  // ── posting ────────────────────────────────────────────────────────────

  /**
   * Posts the invoice and closes the contract's work in progress onto it.
   *
   * Everything the contract's vouchers put into work in progress, less what
   * came back, less what earlier invoices already took, moves to cost of sales
   * in this invoice's own entry. The balance therefore stands at zero for the
   * contract right after this posts, and a later invoice takes whatever
   * accumulated since.
   */
  async post(companyId: string, userId: string, id: string) {
    const state = await this.gate.require(companyId);
    const wipAccountId = state.wipAccountId;
    if (!wipAccountId) {
      throw new BadRequestException({ code: 'CONTRACTING_ADDON_OFF', message: 'إضافة المقاولات مقفولة للشركة دي.' });
    }
    const result = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; branchId: string; contractId: string; customerId: string; invoiceNumber: string; invoiceDate: Date;
        pricingMode: string; subTotal: Prisma.Decimal; taxAmount: Prisma.Decimal; totalAmount: Prisma.Decimal; status: string;
      }[]>(Prisma.sql`
        SELECT id, "branchId", "contractId", "customerId", "invoiceNumber", "invoiceDate", "pricingMode",
               "subTotal", "taxAmount", "totalAmount", status
          FROM "contracting_invoices" WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid FOR UPDATE`);
      const invoice = rows[0];
      if (!invoice) throw new NotFoundException({ code: 'CONTRACTING_INVOICE_NOT_FOUND', message: 'الفاتورة مش موجودة.' });
      if (invoice.status !== 'DRAFT') {
        throw new BadRequestException({
          code: 'CONTRACTING_INVOICE_NOT_DRAFT',
          message: `الفاتورة ${invoice.invoiceNumber} مش مسودة (حالتها ${invoice.status})، فمش ممكن تترحّل تاني.`,
        });
      }
      const contract = await this.contracting.contractRow(tx, companyId, invoice.contractId);
      const costCenterId = contract.costCenterId
        ?? (await this.contracting.costCenterOf(companyId, userId, contract.id));

      const standing = await this.contracting.standingWip(tx, companyId, contract.id, wipAccountId);
      const closeAmount = standing.greaterThan(0) ? round4(standing) : new Prisma.Decimal(0);

      const accounts = await this.accounts.resolve(tx, companyId, [
        'accountsReceivable',
        'salesRevenue',
        'vatPayable',
        'costOfGoodsSold',
      ]);
      const lines: PostingLine[] = [
        { accountId: accounts.accountsReceivable, debit: invoice.totalAmount, description: `فاتورة توريد وتركيب ${invoice.invoiceNumber}` },
        { accountId: accounts.salesRevenue, credit: invoice.subTotal, description: contract.titleAr, costCenterId },
      ];
      if (invoice.taxAmount.greaterThan(0)) {
        lines.push({ accountId: accounts.vatPayable, credit: invoice.taxAmount, description: `ضريبة فاتورة ${invoice.invoiceNumber}` });
      }
      if (closeAmount.greaterThan(0)) {
        lines.push(
          { accountId: accounts.costOfGoodsSold, debit: closeAmount, description: `تكلفة المحطة - ${contract.code}`, costCenterId },
          { accountId: wipAccountId, credit: closeAmount, description: `إقفال أعمال تحت التنفيذ - ${contract.code}`, costCenterId },
        );
      }

      const journal = await this.posting.post(tx, {
        companyId,
        branchId: invoice.branchId,
        userId,
        entryDate: invoice.invoiceDate,
        description: `فاتورة توريد وتركيب ${invoice.invoiceNumber} - ${contract.code}`,
        sourceType: 'CONTRACTING_INVOICE',
        sourceId: invoice.id,
        sourceNumber: invoice.invoiceNumber,
        lines,
      });

      await tx.$executeRaw(Prisma.sql`
        UPDATE "contracting_invoices"
           SET status = 'POSTED', "wipClosed" = ${closeAmount.toFixed(4)}::numeric,
               "journalEntryId" = ${journal.id}::uuid, "postedAt" = now(), "postedBy" = ${userId}::uuid
         WHERE id = ${invoice.id}::uuid AND status = 'DRAFT'`);
      return { id: invoice.id, journalId: journal.id, closeAmount };
    }, { maxWait: 10000, timeout: 30000 });

    await this.audit.record({
      companyId,
      userId,
      action: 'POST',
      entity: 'contracting_invoices',
      entityId: id,
      after: { journalEntryId: result.journalId, wipClosed: result.closeAmount.toFixed(2) },
    });
    return this.get(companyId, id);
  }

  /** Cancels a draft. A posted invoice is undone by its own reversal, not by this. */
  async cancel(companyId: string, userId: string, id: string) {
    await this.gate.require(companyId);
    const cancelled = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "contracting_invoices" SET status = 'CANCELLED', "cancelledAt" = now(), "cancelledBy" = ${userId}::uuid
       WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid AND status = 'DRAFT'`);
    if (cancelled !== 1) {
      throw new BadRequestException({
        code: 'CONTRACTING_INVOICE_NOT_DRAFT',
        message: 'الفاتورة مش مسودة، فمش ممكن تتلغي. الفاتورة المترحّلة بتتعكس بقيد عكسي.',
      });
    }
    await this.audit.record({ companyId, userId, action: 'CANCEL', entity: 'contracting_invoices', entityId: id });
    return this.get(companyId, id);
  }
}
