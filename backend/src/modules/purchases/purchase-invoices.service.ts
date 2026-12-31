import { companyTodayDate } from '../../common/time/company-today';
import { absorbRoundingIntoLastTaxedLine } from '../../common/pricing/tax-rounding';
import { documentInBase, resolveInvoiceFx, saveInvoiceFx } from '../sales/sales-invoice-fx';
import { branchWhere } from '../../common/auth/branch-read-scope';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  InvoiceDocumentType,
  InvoiceStatus,
  JournalStatus,
  OrderStatus,
  Prisma,
  PurchaseReceiptStatus,
  StockDirection,
} from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CompanySettingsService } from '../../common/settings/company-settings.module';
import { StockLedgerService } from '../../common/warehouse/stock-ledger.service';
import { WarehouseService } from '../../common/warehouse/warehouse.service';
import { historicalOrderUnit, orderUnitForInvoiceLine, TrustedOrderUnit } from '../../common/units/order-conversion-unit';
import { orderConversionIdentity } from '../../common/units/order-conversion-identity';
import { selectedOrderLineQuantities } from '../../common/units/order-conversion-selection';
import { planOrderReallocation } from '../../common/units/order-reallocation';
import { createHash } from 'node:crypto';
import { releaseOrderAllocations, syncPurchaseOrderStatusFromPosted } from '../../common/units/order-invoice-reconciliation';
import {
  defaultUnitPrice,
  parseDocumentQuantity,
  resolveUnitSelection,
} from '../../common/units/unit-math';
import { PriceListsService } from '../sales/price-lists.service';
import { BatchesService } from '../inventory/batches.service';
import { boundCoverageMissing, legacyIdentityAmbiguous, legacyIdentityError, receiptFor, receiptLotMovements, refreshLotPrimaryLocation, removeFromLotCost } from '../inventory/lot-primary-location';
import { batchPolicyOf, receiptProblems } from '../../common/warehouse/batch-policy';
import { AccountMapService } from '../accounting/account-map.service';
import { ensureReceiptAccounts } from './purchase-receipt-accounts';
import {
  cashSettlementLines,
  resolveInvoiceCashAccount,
  settledInItsOwnEntry,
  type CashSettlementAccount,
} from '../cash/invoice-cash-settlement';
import { splitInputVat } from './input-vat-split';
import { lineTaxAndCost } from './line-tax-cost';
import { DocumentNumberService } from '../accounting/document-number.service';
import { attributedLines } from '../accounting/cost-center-attribution';
import { PostingService } from '../accounting/posting.service';
import {
  allocateDocumentDiscount,
  assertDiscountLimit,
  DiscountError,
  DiscountInput,
  effectiveDiscountPercent,
  ResolvedDiscount,
  resolveDiscount,
} from '../../common/pricing/discount';
import { allocateLandedCostAmounts } from './landed-cost-allocation';
import {
  CreatePurchaseInvoiceDto,
  ListPurchaseInvoicesDto,
  PurchaseInvoiceLineDto,
} from './dto/purchase-invoice.dto';
import { postedReturnTotals } from '../sales/returned-totals';

const MONEY_SCALE = 4;
const RATE_SCALE = 4;

interface PreparedLandedCostCharge {
  description: string;
  amount: Prisma.Decimal;
  taxRate: Prisma.Decimal;
}

interface PreparedLine {
  lineNumber: number;
  itemId: string;
  description: string;
  quantity: Prisma.Decimal;
  unitPrice: Prisma.Decimal;
  taxRate: Prisma.Decimal;
  taxAmount: Prisma.Decimal;
  /// Net of both discounts: the taxable value and the inventory base.
  lineTotal: Prisma.Decimal;
  grossLineTotal: Prisma.Decimal;
  discountType: 'PERCENT' | 'AMOUNT' | null;
  discountPercent: Prisma.Decimal;
  discountAmount: Prisma.Decimal;
  invoiceDiscountAmount: Prisma.Decimal;
  landedCostAmount: Prisma.Decimal;
  /// The company may not claim this line's tax back, so it becomes part of the
  /// goods' cost instead of the VAT account.
  nonDeductibleTax: boolean;
  nonDeductibleTaxAmount: Prisma.Decimal;
  inventoryCostTotal: Prisma.Decimal;
  costCenterId: string | null;
  /// The shelf the goods are put on. Optional; validated against the posting warehouse.
  storageLocationId: string | null;
  /// The lot this line receives (required for a lot-controlled item at posting).
  batchNumber: string | null;
  batchProductionDate: string | null;
  batchExpiryDate: string | null;
  // Multi-unit snapshot. All null on a legacy/base-unit line; `quantity` is
  // always the internal base-unit quantity stock actually receives.
  unitName: string | null;
  unitFactor: Prisma.Decimal | null;
  unitQuantity: Prisma.Decimal | null;
}

interface PreparedInvoice {
  lines: PreparedLine[];
  documentDiscount: ResolvedDiscount;
  lineDiscountTotal: Prisma.Decimal;
}

@Injectable()
export class PurchaseInvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly numbers: DocumentNumberService,
    private readonly posting: PostingService,
    private readonly accounts: AccountMapService,
    private readonly settings: CompanySettingsService,
    private readonly warehouses: WarehouseService,
    private readonly ledger: StockLedgerService,
    private readonly prices: PriceListsService,
    private readonly audit: AuditService,
    private readonly batches: BatchesService,
  ) {}

  async findAll(companyId: string, query: ListPurchaseInvoicesDto, mayReadCost = true, branchScope: string[] | null = null) {
    const page = Math.max(query.page ?? 1, 1);
    const pageSize = Math.min(Math.max(query.pageSize ?? 50, 1), 200);

    const where: Prisma.PurchaseInvoiceWhereInput = {
      companyId,
      deletedAt: null,
      documentType: InvoiceDocumentType.INVOICE,
      ...branchWhere(branchScope),
    };
    if (query.supplierId) where.supplierId = query.supplierId;
    if (query.status) {
      const status = query.status.toUpperCase() as InvoiceStatus;
      if (!Object.values(InvoiceStatus).includes(status)) {
        throw new BadRequestException({ code: 'PURCHASE_STATUS_UNKNOWN', message: `Unknown status: ${query.status}` });
      }
      where.status = status;
    }
    if (query.from || query.to) {
      where.invoiceDate = {};
      if (query.from) (where.invoiceDate as any).gte = new Date(query.from);
      if (query.to) (where.invoiceDate as any).lte = new Date(query.to);
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.purchaseInvoice.findMany({
        where,
        orderBy: [{ invoiceDate: 'desc' }, { invoiceNumber: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { supplier: { select: { code: true, nameEn: true, nameAr: true } } },
      }),
      this.prisma.purchaseInvoice.count({ where }),
    ]);

    return { items: await this.withReturns(companyId, items, mayReadCost), total, page, pageSize };
  }

  async findOne(companyId: string, id: string, mayReadCost = true, branchScope: string[] | null = null) {
    const invoice = await this.prisma.purchaseInvoice.findFirst({
      where: { id, companyId, deletedAt: null, ...branchWhere(branchScope) },
      include: {
        supplier: { select: { id: true, code: true, nameEn: true, nameAr: true } },
        branch: { select: { code: true, nameEn: true, nameAr: true } },
        cashAccount: { select: { id: true, code: true, nameEn: true, nameAr: true, kind: true } },
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: { item: { select: { code: true, nameEn: true, nameAr: true, unit: true } } },
        },
      },
    });
    if (!invoice) throw new NotFoundException({ code: 'PURCHASE_INVOICE_NOT_FOUND', message: 'Purchase invoice not found' });

    const [fxRow] = await this.prisma.$queryRaw<Array<{ currency: string; rate: Prisma.Decimal; rateSource: string; foreignSubTotal: Prisma.Decimal; foreignTaxAmount: Prisma.Decimal; foreignTotal: Prisma.Decimal; foreignPaid: Prisma.Decimal }>>(Prisma.sql`
      SELECT currency, rate, "rateSource", "foreignSubTotal", "foreignTaxAmount", "foreignTotal", "foreignPaid"
        FROM purchase_invoice_fx WHERE "invoiceId" = ${id}::uuid AND "companyId" = ${companyId}::uuid`);

    return {
      ...this.toSummary(invoice, mayReadCost, (await postedReturnTotals(this.prisma as never, 'purchases', companyId, [invoice.id])).get(invoice.id)),
      branch: invoice.branch,
      // Present only on a foreign-currency invoice. Every other figure on the invoice is
      // in the company currency, converted once at this rate.
      foreign: fxRow
        ? {
            currency: fxRow.currency,
            rate: new Prisma.Decimal(fxRow.rate).toFixed(8),
            rateSource: fxRow.rateSource,
            subTotal: new Prisma.Decimal(fxRow.foreignSubTotal).toFixed(MONEY_SCALE),
            taxAmount: new Prisma.Decimal(fxRow.foreignTaxAmount).toFixed(MONEY_SCALE),
            totalAmount: new Prisma.Decimal(fxRow.foreignTotal).toFixed(MONEY_SCALE),
            paidAmount: new Prisma.Decimal(fxRow.foreignPaid).toFixed(MONEY_SCALE),
          }
        : null,
      warehouseId: invoice.warehouseId ?? null,
      cashAccountId: invoice.cashAccountId ?? null,
      cashAccount: invoice.cashAccount ?? null,
      orderId: invoice.purchaseOrderId,
      updatedAt: invoice.updatedAt.toISOString(),
      notes: invoice.notes,
      supplierReference: invoice.supplierReference,
      landedCostAmount: mayReadCost ? invoice.landedCostAmount.toFixed(MONEY_SCALE) : null,
      journalEntryId: invoice.journalEntryId,
      postedAt: invoice.postedAt?.toISOString() ?? null,
      lines: invoice.lines.map((l) => ({
        id: l.id,
        orderLineId: l.orderLineId,
        lineNumber: l.lineNumber,
        itemId: l.itemId,
        itemCode: l.item?.code ?? null,
        itemNameEn: l.item?.nameEn ?? null,
        itemNameAr: l.item?.nameAr ?? null,
        // Chosen unit with legacy fallback to the item base unit.
        unit: l.unitName ?? l.item?.unit ?? null,
        unitName: l.unitName ?? null,
        unitFactor: l.unitFactor === null || l.unitFactor === undefined ? null : l.unitFactor.toFixed(6),
        // Entered quantity in the chosen unit; legacy rows fall back to stored.
        unitQuantity: (l.unitQuantity ?? l.quantity).toFixed(MONEY_SCALE),
        description: l.description,
        // Internal base-unit quantity received into stock.
        quantity: l.quantity.toFixed(MONEY_SCALE),
        baseQuantity: l.quantity.toFixed(MONEY_SCALE),
        returnedQuantity: l.returnedQuantity.toFixed(MONEY_SCALE),
        unitPrice: l.unitPrice.toFixed(MONEY_SCALE),
        taxRate: l.taxRate.toFixed(RATE_SCALE),
        taxAmount: l.taxAmount.toFixed(MONEY_SCALE),
        lineTotal: l.lineTotal.toFixed(MONEY_SCALE),
        grossLineTotal: (l.grossLineTotal ?? l.lineTotal).toFixed(MONEY_SCALE),
        discountType: l.discountType ?? null,
        discountPercent: l.discountPercent.toFixed(RATE_SCALE),
        discountAmount: l.discountAmount.toFixed(MONEY_SCALE),
        invoiceDiscountAmount: l.invoiceDiscountAmount.toFixed(MONEY_SCALE),
        landedCostAmount: mayReadCost ? l.landedCostAmount.toFixed(MONEY_SCALE) : null,
        // The flag is the company's own decision about this line, so the screen
        // can show it back; the amount behind it is a cost figure.
        nonDeductibleTax: l.nonDeductibleTax,
        nonDeductibleTaxAmount: mayReadCost ? l.nonDeductibleTaxAmount.toFixed(MONEY_SCALE) : null,
        inventoryCostTotal: mayReadCost ? l.inventoryCostTotal.toFixed(MONEY_SCALE) : null,
        costCenterId: l.costCenterId ?? null,
        storageLocationId: l.storageLocationId ?? null,
        batchNumber: l.batchNumber ?? null,
        batchProductionDate: l.batchProductionDate ? l.batchProductionDate.toISOString().slice(0, 10) : null,
        batchExpiryDate: l.batchExpiryDate ? l.batchExpiryDate.toISOString().slice(0, 10) : null,
        returnedCostTotal: mayReadCost ? l.returnedCostTotal.toFixed(MONEY_SCALE) : null,
      })),
    };
  }

  async create(
    companyId: string,
    branchId: string | null,
    userId: string,
    dto: CreatePurchaseInvoiceDto,
    orderUnits?: readonly TrustedOrderUnit[],
    mayReadCost = true,
  ) {
    const created = await this.prisma.$transaction((tx) =>
      this.createInTransaction(companyId, branchId, userId, dto, tx, orderUnits),
    { maxWait: 10000, timeout: 30000 });

    await this.audit.record({
      companyId,
      userId,
      action: 'CREATE',
      entity: 'purchase_invoices',
      entityId: created.id,
      after: {
        invoiceNumber: created.invoiceNumber,
        totalAmount: created.totalAmount.toFixed(MONEY_SCALE),
      },
    });

    return this.findOne(companyId, created.id, mayReadCost);
  }

  /** Internal: caller owns the transaction and any required audit records. */
  async createInTransaction(
    companyId: string,
    branchId: string | null,
    userId: string,
    dto: CreatePurchaseInvoiceDto,
    tx: Prisma.TransactionClient,
    orderUnits?: readonly TrustedOrderUnit[],
  ) {
    if (!branchId) {
      throw new BadRequestException({ code: 'USER_NO_BRANCH', message: 'The signed-in user is not assigned to a branch' });
    }

    assertInvoiceDateNotFuture(dto.invoiceDate);

    const supplier = await tx.supplier.findFirst({
      where: { id: dto.supplierId, companyId, deletedAt: null },
      select: { id: true, isActive: true },
    });
    if (!supplier) throw new BadRequestException({ code: 'SUPPLIER_MISSING', message: 'The supplier does not exist' });
    if (!supplier.isActive) throw new BadRequestException({ code: 'SUPPLIER_INACTIVE', message: 'The supplier is inactive' });
    await this.assertSupplierReferenceFree(tx, companyId, dto.supplierId, dto.supplierReference, null);

    // A foreign-currency invoice is priced twice: once as the supplier billed it, and once
    // converted at the rate, which is what the books and every report use.
    const fx = await resolveInvoiceFx(tx, companyId, dto);
    const foreignPrepared = fx ? await this.foreignFigures(companyId, dto, orderUnits, tx) : null;
    if (fx) dto = documentInBase(dto, fx.rate);

    const landedCosts = this.prepareLandedCosts(dto);
    const landedCostAmount = landedCosts.total;
    const prepared = await this.prepareLines(
      companyId,
      dto.lines,
      dto.supplierId,
      landedCostAmount,
      { type: dto.discountType, percent: dto.discountPercent, amount: dto.discountAmount },
      orderUnits,
      tx,
      landedCosts.tax,
    );
    await this.assertLineShelves(tx, companyId, dto.warehouseId ?? null, prepared.lines);
    const lines = prepared.lines;
    const subTotal = lines.reduce((s, l) => s.plus(l.lineTotal), new Prisma.Decimal(0));
    const taxAmount = lines.reduce((s, l) => s.plus(l.taxAmount), new Prisma.Decimal(0));
    const totalAmount = subTotal.plus(taxAmount).plus(landedCostAmount);

      const invoiceNumber = await this.numbers.next(
        tx,
        companyId,
        'PURCHASE_INVOICE',
        'PI',
      );

      // A «كاش» bill names the box it was paid out of; nothing is read from the
      // settings unless the form asked to settle in cash.
      const cash = await this.resolveCash(tx, companyId, dto);
      const createdInvoice = await tx.purchaseInvoice.create({
        data: {
          warehouseId: dto.warehouseId ?? null,
          companyId,
          branchId,
          invoiceNumber,
          cashAccountId: cash?.id ?? null,
          supplierReference: dto.supplierReference ?? null,
          invoiceDate: new Date(dto.invoiceDate),
          dueDate: dto.dueDate
            ? new Date(dto.dueDate)
            : (await this.dueDateFromTerms(companyId, dto.supplierId, new Date(dto.invoiceDate), tx)),
          supplierId: dto.supplierId,
          status: InvoiceStatus.DRAFT,
          discountType: prepared.documentDiscount.type,
          discountPercent: prepared.documentDiscount.percent,
          discountAmount: prepared.documentDiscount.amount,
          lineDiscountTotal: prepared.lineDiscountTotal,
          subTotal,
          taxAmount,
          totalAmount,
          landedCostAmount,
          landedCostCharges: this.serializeLandedCosts(landedCosts.charges),
          notes: dto.notes ?? null,
          createdBy: userId,
          lines: {
            create: lines.map((l) => ({
              lineNumber: l.lineNumber,
              itemId: l.itemId,
              description: l.description,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
              taxRate: l.taxRate,
              taxAmount: l.taxAmount,
              lineTotal: l.lineTotal,
              grossLineTotal: l.grossLineTotal,
              discountType: l.discountType,
              discountPercent: l.discountPercent,
              discountAmount: l.discountAmount,
              invoiceDiscountAmount: l.invoiceDiscountAmount,
              landedCostAmount: l.landedCostAmount,
              nonDeductibleTax: l.nonDeductibleTax,
              nonDeductibleTaxAmount: l.nonDeductibleTaxAmount,
              inventoryCostTotal: l.inventoryCostTotal,
              costCenterId: l.costCenterId,
              storageLocationId: l.storageLocationId,
              batchNumber: l.batchNumber,
              batchProductionDate: l.batchProductionDate ? new Date(l.batchProductionDate) : null,
              batchExpiryDate: l.batchExpiryDate ? new Date(l.batchExpiryDate) : null,
              unitName: l.unitName,
              unitFactor: l.unitFactor,
              unitQuantity: l.unitQuantity,
            })),
          },
        },
        include: { lines: { orderBy: { lineNumber: 'asc' } } },
      });
      if (fx) await saveInvoiceFx(tx, companyId, createdInvoice.id, fx, foreignPrepared, 'PURCHASE');
      return createdInvoice;
  }

  /// The figures as the supplier billed them, in the foreign currency, before conversion.
  /// Freight and other landed costs stay in the company currency and are not part of a
  /// foreign supplier invoice, so they are refused here instead of being converted by guess.
  private async foreignFigures(
    companyId: string,
    dto: CreatePurchaseInvoiceDto,
    orderUnits: readonly TrustedOrderUnit[] | undefined,
    q: Prisma.TransactionClient | PrismaService,
  ) {
    const landed = this.prepareLandedCosts(dto);
    if (landed.total.greaterThan(0)) {
      throw new BadRequestException({ code: 'INVOICE_FX_LANDED_COST', message: 'A foreign-currency purchase invoice cannot carry landed costs' });
    }
    const prepared = await this.prepareLines(
      companyId,
      dto.lines,
      dto.supplierId,
      landed.total,
      { type: dto.discountType, percent: dto.discountPercent, amount: dto.discountAmount },
      orderUnits,
      q,
      landed.tax,
    );
    // Decision D-7: whole-piastre total, the difference sits in the tax (also on the last taxed line).
    return absorbRoundingIntoLastTaxedLine(prepared.lines);
  }

  /**
   * Replace a draft purchase invoice. Posted documents are immutable: changing
   * their cost after stock/accounting has been posted would silently change
   * inventory value without changing the ledger. For drafts, the line set and
   * header are replaced under a row lock in one transaction.
   */
  async updateDraft(
    companyId: string,
    branchId: string | null,
    userId: string,
    id: string,
    dto: CreatePurchaseInvoiceDto,
    mayReadCost = true,
  ) {
    if (!branchId) {
      throw new BadRequestException({ code: 'USER_NO_BRANCH', message: 'The signed-in user is not assigned to a branch' });
    }
    // Last writer must not win silently: the page says which version of the invoice it opened.
    if (typeof dto.expectedUpdatedAt !== 'string' || !Number.isFinite(Date.parse(dto.expectedUpdatedAt))) {
      throw new BadRequestException({ code: 'FIELD_REQUIRED', message: 'expectedUpdatedAt is required', field: 'expectedUpdatedAt' });
    }
    const invoice = await this.prisma.purchaseInvoice.findFirst({
      where: { id, companyId, deletedAt: null },
      include: { lines: { orderBy: { lineNumber: 'asc' } } },
    });
    if (!invoice) throw new NotFoundException({ code: 'PURCHASE_INVOICE_NOT_FOUND', message: 'Purchase invoice not found' });
    if (invoice.updatedAt.toISOString() !== new Date(dto.expectedUpdatedAt).toISOString()) {
      throw new ConflictException({ code: 'PURCHASE_CHANGED_RELOAD', message: 'This invoice was changed by someone else after you opened it. Reload it before editing.' });
    }
    if (invoice.purchaseOrderId) throw new BadRequestException({ code: 'ORDER_REVIEW_REQUIRED', message: 'Order-linked draft editing requires allocation reconciliation; manual review required' });
    if (invoice.documentType !== InvoiceDocumentType.INVOICE) {
      throw new BadRequestException({ code: 'PURCHASE_RETURN_NOT_EDITABLE', message: 'Return documents cannot be edited as purchase invoices' });
    }
    if (invoice.status !== InvoiceStatus.DRAFT) {
      throw new BadRequestException({ code: 'PURCHASE_NOT_DRAFT_EDIT', message: 'Only a draft purchase invoice can be edited' });
    }
    if (invoice.branchId !== branchId) {
      throw new BadRequestException({ code: 'PURCHASE_OTHER_BRANCH_EDIT', message: 'A draft can only be edited from its assigned branch' });
    }

    const supplier = await this.prisma.supplier.findFirst({
      where: { id: dto.supplierId, companyId, deletedAt: null },
      select: { id: true, isActive: true },
    });
    if (!supplier) throw new BadRequestException({ code: 'SUPPLIER_MISSING', message: 'The supplier does not exist' });
    if (!supplier.isActive) throw new BadRequestException({ code: 'SUPPLIER_INACTIVE', message: 'The supplier is inactive' });
    await this.assertSupplierReferenceFree(this.prisma, companyId, dto.supplierId, dto.supplierReference, id);

    const fx = await resolveInvoiceFx(this.prisma, companyId, dto);
    const foreignPrepared = fx ? await this.foreignFigures(companyId, dto, undefined, this.prisma) : null;
    if (fx) dto = documentInBase(dto, fx.rate);

    const landedCosts = this.prepareLandedCosts(dto);
    const landedCostAmount = landedCosts.total;
    const prepared = await this.prepareLines(
      companyId,
      dto.lines,
      dto.supplierId,
      landedCostAmount,
      { type: dto.discountType, percent: dto.discountPercent, amount: dto.discountAmount },
      undefined,
      this.prisma,
      landedCosts.tax,
    );
    await this.assertLineShelves(this.prisma, companyId, dto.warehouseId ?? invoice.warehouseId ?? null, prepared.lines);
    const lines = prepared.lines;
    const subTotal = lines.reduce((sum, line) => sum.plus(line.lineTotal), new Prisma.Decimal(0));
    const taxAmount = lines.reduce((sum, line) => sum.plus(line.taxAmount), new Prisma.Decimal(0));
    const totalAmount = subTotal.plus(taxAmount).plus(landedCostAmount);
    assertInvoiceDateNotFuture(dto.invoiceDate);
    const invoiceDate = new Date(dto.invoiceDate);
    const dueDate = dto.dueDate
      ? new Date(dto.dueDate)
      : await this.dueDateFromTerms(companyId, dto.supplierId, invoiceDate);

    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ status: InvoiceStatus; purchaseOrderId: string | null }>>(Prisma.sql`
        SELECT status, "purchaseOrderId"
          FROM purchase_invoices
         WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid AND "deletedAt" IS NULL
         FOR UPDATE
      `);
      if (locked.length !== 1 || locked[0].status !== InvoiceStatus.DRAFT) {
        throw new BadRequestException({ code: 'INVOICE_CHANGED_RELOAD', message: 'This invoice was posted or changed by someone else. Reload it before editing.' });
      }

      if (locked[0].purchaseOrderId) throw new BadRequestException({ code: 'ORDER_REVIEW_REQUIRED', message: 'Order-linked draft editing requires allocation reconciliation; manual review required' });

      await saveInvoiceFx(tx, companyId, id, fx, foreignPrepared, 'PURCHASE');
      // The draft is replaced whole, so clearing the tick box puts it back on
      // credit.
      const cash = await this.resolveCash(tx, companyId, dto);
      await tx.purchaseInvoice.update({
        where: { id },
        data: {
          supplierId: dto.supplierId,
          cashAccountId: cash?.id ?? null,
          supplierReference: dto.supplierReference ?? null,
          invoiceDate,
          dueDate,
          warehouseId: dto.warehouseId ?? invoice.warehouseId,
          discountType: prepared.documentDiscount.type,
          discountPercent: prepared.documentDiscount.percent,
          discountAmount: prepared.documentDiscount.amount,
          lineDiscountTotal: prepared.lineDiscountTotal,
          subTotal,
          taxAmount,
          totalAmount,
          landedCostAmount,
          landedCostCharges: this.serializeLandedCosts(landedCosts.charges),
          notes: dto.notes ?? null,
          lines: {
            deleteMany: {},
            create: lines.map((line) => ({
              lineNumber: line.lineNumber,
              itemId: line.itemId,
              description: line.description,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              taxRate: line.taxRate,
              taxAmount: line.taxAmount,
              lineTotal: line.lineTotal,
              grossLineTotal: line.grossLineTotal,
              discountType: line.discountType,
              discountPercent: line.discountPercent,
              discountAmount: line.discountAmount,
              invoiceDiscountAmount: line.invoiceDiscountAmount,
              landedCostAmount: line.landedCostAmount,
              nonDeductibleTax: line.nonDeductibleTax,
              nonDeductibleTaxAmount: line.nonDeductibleTaxAmount,
              inventoryCostTotal: line.inventoryCostTotal,
              costCenterId: line.costCenterId,
              storageLocationId: line.storageLocationId,
              batchNumber: line.batchNumber,
              batchProductionDate: line.batchProductionDate ? new Date(line.batchProductionDate) : null,
              batchExpiryDate: line.batchExpiryDate ? new Date(line.batchExpiryDate) : null,
              unitName: line.unitName,
              unitFactor: line.unitFactor,
              unitQuantity: line.unitQuantity,
            })),
          },
        },
      });
    }, { maxWait: 10000, timeout: 30000 });

    await this.audit.record({
      companyId,
      userId,
      action: 'UPDATE',
      entity: 'purchase_invoices',
      entityId: id,
      before: {
        status: invoice.status,
        totalAmount: invoice.totalAmount.toFixed(MONEY_SCALE),
        landedCostAmount: invoice.landedCostAmount.toFixed(MONEY_SCALE),
      },
      after: {
        status: InvoiceStatus.DRAFT,
        totalAmount: totalAmount.toFixed(MONEY_SCALE),
        landedCostAmount: landedCostAmount.toFixed(MONEY_SCALE),
      },
    });
    return this.findOne(companyId, id, mayReadCost);
  }

  /** Replace the allocation of an order-linked draft without changing its original conversion identity. */
  async updateOrderAllocation(companyId: string, branchId: string | null, userId: string, id: string, dto: Record<string, unknown>, mayReadCost = true) {
    if (!branchId) throw new BadRequestException({ code: 'USER_NO_BRANCH', message: 'The signed-in user is not assigned to a branch' });
    const before = await this.prisma.purchaseInvoice.findFirst({
      where: { id, companyId, branchId, deletedAt: null }, select: { purchaseOrderId: true },
    });
    if (!before?.purchaseOrderId) throw new BadRequestException({ code: 'INVOICE_NO_ORDER', message: 'Invoice is not linked to an order' });
    const orderId = before.purchaseOrderId;
    if (typeof dto.expectedUpdatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(dto.expectedUpdatedAt)) {
      throw new BadRequestException({ code: 'FIELD_REQUIRED', message: 'expectedUpdatedAt is required', field: 'expectedUpdatedAt' });
    }
    const expectedUpdatedAt = dto.expectedUpdatedAt;
    await this.prisma.$transaction(async (tx) => {
      // Lock in the same order as conversion, cancellation and reversal.
      const lockedOrder = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM purchase_orders WHERE id = ${orderId}::uuid AND "companyId" = ${companyId}::uuid
          AND "branchId" = ${branchId}::uuid AND "deletedAt" IS NULL FOR UPDATE
      `);
      if (lockedOrder.length !== 1) throw new NotFoundException({ code: 'PURCHASE_ORDER_NOT_FOUND', message: 'Purchase order not found' });
      const lockedInvoice = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM purchase_invoices WHERE id = ${id}::uuid AND "companyId" = ${companyId}::uuid
          AND "branchId" = ${branchId}::uuid AND "deletedAt" IS NULL FOR UPDATE
      `);
      if (lockedInvoice.length !== 1) throw new NotFoundException({ code: 'PURCHASE_INVOICE_NOT_FOUND', message: 'Purchase invoice not found' });
      const invoice = await tx.purchaseInvoice.findFirst({
        where: { id, companyId, branchId, deletedAt: null }, include: { lines: { orderBy: { lineNumber: 'asc' } } },
      });
      const order = await tx.purchaseOrder.findFirst({
        where: { id: orderId, companyId, branchId, deletedAt: null }, include: { lines: { orderBy: { lineNumber: 'asc' } } },
      });
      if (!invoice || !order || invoice.purchaseOrderId !== orderId) throw new BadRequestException({ code: 'INVOICE_CHANGED_RELOAD', message: 'Order allocation changed; reload' });
      const requested = selectedOrderLineQuantities(dto.lines, order.lines);
      const identity = orderConversionIdentity(dto, requested);
      const hash = createHash('sha256').update(JSON.stringify({ selection: identity.hash, expectedUpdatedAt })).digest('hex');
      const previous = await tx.auditLog.findFirst({
        where: { companyId, entity: 'purchase_invoices', entityId: id, action: 'AMEND_ORDER_ALLOCATION',
          afterJson: { path: ['amendmentKey'], equals: identity.key } },
      });
      if (previous) {
        const after = previous.afterJson as { amendmentHash?: string } | null;
        if (after?.amendmentHash !== hash) throw new ConflictException({ code: 'REQUEST_KEY_REUSED', message: 'The idempotency key was used for a different amendment' });
        if (invoice.status !== InvoiceStatus.DRAFT) throw new ConflictException({ code: 'INVOICE_NOT_DRAFT_EDIT', message: 'The amended invoice is no longer a draft' });
        return;
      }
      if (invoice.status !== InvoiceStatus.DRAFT || invoice.documentType !== InvoiceDocumentType.INVOICE) {
        throw new BadRequestException({ code: 'INVOICE_NOT_DRAFT_EDIT', message: 'Only an active draft invoice can be amended' });
      }
      if (invoice.updatedAt.toISOString() !== expectedUpdatedAt) throw new ConflictException({ code: 'PURCHASE_CHANGED_RELOAD', message: 'The invoice changed; reload before editing' });
      if (order.status === OrderStatus.CANCELLED || order.status === OrderStatus.DRAFT) throw new BadRequestException({ code: 'ORDER_NOT_AMENDABLE', message: 'Related order cannot be amended' });
      if (!invoice.discountAmount.isZero() || !invoice.discountPercent.isZero() || !invoice.landedCostAmount.isZero()) {
        throw new BadRequestException({ code: 'ORDER_REVIEW_REQUIRED', message: 'This invoice has additional charges or discounts; manual review required' });
      }
      const counters = planOrderReallocation(order.lines, invoice.lines, requested);
      const prior = new Map<string, typeof invoice.lines[number]>();
      for (const old of invoice.lines) {
        if (!old.orderLineId || prior.has(old.orderLineId) || old.discountType === 'AMOUNT' || !old.returnedQuantity.isZero() || !old.landedCostAmount.isZero() || !old.inventoryCostTotal.equals(old.lineTotal)) {
          throw new BadRequestException({ code: 'ORDER_REVIEW_REQUIRED', message: 'Historical invoice lines require manual review' });
        }
        prior.set(old.orderLineId, old);
      }
      const selected = order.lines.filter((line) => requested.has(line.id));
      const units: TrustedOrderUnit[] = [];
      const rawLines = selected.map((line) => {
        const existing = prior.get(line.id);
        if (existing && existing.itemId !== line.itemId) throw new BadRequestException({ code: 'ORDER_REVIEW_REQUIRED', message: 'Historical order item changed; manual review required' });
        // Existing lines keep the invoice snapshot even if the order was
        // changed later. Newly selected lines use the agreed order snapshot.
        const source = existing ?? line;
        const historical = historicalOrderUnit({ label: `Line ${line.lineNumber}`, unitName: source.unitName,
          unitFactor: source.unitFactor, baseQuantity: requested.get(line.id)! });
        units.push({ itemId: line.itemId, resolved: historical });
        return { itemId: line.itemId, description: source.description,
          quantity: (historical.snapshot.unitQuantity ?? historical.baseQuantity).toFixed(MONEY_SCALE),
          unitPrice: source.unitPrice.toFixed(MONEY_SCALE), taxRate: source.taxRate.toFixed(MONEY_SCALE),
          discountPercent: source.discountPercent.toFixed(MONEY_SCALE), unitName: source.unitName ?? undefined,
          costCenterId: existing?.costCenterId ?? undefined };
      });
      const prepared = await this.prepareLines(companyId, rawLines, invoice.supplierId, new Prisma.Decimal(0), {}, units, tx);
      const subTotal = prepared.lines.reduce((sum, line) => sum.plus(line.lineTotal), new Prisma.Decimal(0));
      const taxAmount = prepared.lines.reduce((sum, line) => sum.plus(line.taxAmount), new Prisma.Decimal(0));
      const totalAmount = subTotal.plus(taxAmount);
      await tx.purchaseInvoice.update({
        where: { id }, data: { subTotal, taxAmount, totalAmount,
          discountType: prepared.documentDiscount.type, discountPercent: prepared.documentDiscount.percent,
          discountAmount: prepared.documentDiscount.amount, lineDiscountTotal: prepared.lineDiscountTotal,
          lines: { deleteMany: {}, create: prepared.lines.map((line, index) => ({
            orderLineId: selected[index].id, lineNumber: line.lineNumber, itemId: line.itemId,
            description: line.description, quantity: line.quantity, unitPrice: line.unitPrice,
            taxRate: line.taxRate, taxAmount: line.taxAmount, lineTotal: line.lineTotal,
            grossLineTotal: line.grossLineTotal, discountType: line.discountType,
            discountPercent: line.discountPercent, discountAmount: line.discountAmount,
            invoiceDiscountAmount: line.invoiceDiscountAmount, landedCostAmount: line.landedCostAmount,
            nonDeductibleTax: line.nonDeductibleTax, nonDeductibleTaxAmount: line.nonDeductibleTaxAmount,
            inventoryCostTotal: line.inventoryCostTotal,
            costCenterId: line.costCenterId, unitName: line.unitName, unitFactor: line.unitFactor, unitQuantity: line.unitQuantity,
          })) },
        },
      });
      for (const line of order.lines) await tx.purchaseOrderLine.update({
        where: { id: line.id }, data: { invoicedQuantity: counters.get(line.id)! },
      });
      // A draft edit never moves the order status: it comes from posted
      // invoices only. Re-syncing also repairs orders whose status was
      // advanced by an older draft.
      await syncPurchaseOrderStatusFromPosted(tx, companyId, orderId);
      await this.audit.recordRequired({
        companyId, userId, action: 'AMEND_ORDER_ALLOCATION', entity: 'purchase_invoices', entityId: id,
        before: { totalAmount: invoice.totalAmount.toFixed(MONEY_SCALE), allocations: invoice.lines.map((line) => ({ orderLineId: line.orderLineId, quantity: line.quantity.toFixed(MONEY_SCALE) })) },
        after: { amendmentKey: identity.key, amendmentHash: hash, totalAmount: totalAmount.toFixed(MONEY_SCALE),
          allocations: selected.map((line) => ({ orderLineId: line.id, quantity: requested.get(line.id)!.toFixed(MONEY_SCALE) })) },
      }, tx);
    }, { maxWait: 10000, timeout: 30000 });
    return this.findOne(companyId, id, mayReadCost);
  }

  /** Cancel a draft without deleting its historical identity or retry key. */
  async cancelDraft(companyId: string, branchId: string | null, userId: string, id: string) {
    if (!branchId) throw new BadRequestException({ code: 'USER_NO_BRANCH', message: 'The signed-in user is not assigned to a branch' });
    await this.prisma.$transaction(async (tx) => {
      let invoice = await tx.purchaseInvoice.findFirst({
        where: { id, companyId, branchId, deletedAt: null },
        include: { lines: { orderBy: { lineNumber: 'asc' } } },
      });
      if (!invoice) throw new NotFoundException({ code: 'PURCHASE_INVOICE_NOT_FOUND', message: 'Purchase invoice not found' });
      if (invoice.documentType !== InvoiceDocumentType.INVOICE || invoice.status !== InvoiceStatus.DRAFT) {
        throw new BadRequestException({ code: 'PURCHASE_NOT_DRAFT_CANCEL', message: 'Only a draft invoice can be cancelled' });
      }
      if (invoice.purchaseOrderId) {
        // An amendment can commit while we wait for the order lock. Reload
        // its allocation afterwards; releasing the pre-lock snapshot corrupts
        // the order counters even though both operations are transactions.
        const orderId = invoice.purchaseOrderId;
        const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT id FROM purchase_orders WHERE id = ${orderId}::uuid AND "companyId" = ${companyId}::uuid
            AND "deletedAt" IS NULL FOR UPDATE
        `);
        if (locked.length !== 1) throw new BadRequestException({ code: 'ORDER_REVIEW_REQUIRED', message: 'Related order is missing; manual review required' });
        invoice = await tx.purchaseInvoice.findFirst({
          where: { id, companyId, branchId, deletedAt: null },
          include: { lines: { orderBy: { lineNumber: 'asc' } } },
        });
        if (!invoice || invoice.purchaseOrderId !== orderId || invoice.status !== InvoiceStatus.DRAFT) {
          throw new BadRequestException({ code: 'INVOICE_CHANGED_RELOAD', message: 'Invoice was posted or cancelled concurrently' });
        }
        await releaseOrderAllocations(tx, 'purchase', companyId, orderId, invoice.lines);
        await syncPurchaseOrderStatusFromPosted(tx, companyId, orderId);
      }
      const claimed = await tx.purchaseInvoice.updateMany({
        where: { id, companyId, branchId, status: InvoiceStatus.DRAFT, deletedAt: null },
        data: { deletedAt: new Date() },
      });
      if (claimed.count !== 1) throw new BadRequestException({ code: 'INVOICE_CHANGED_RELOAD', message: 'Invoice was posted or cancelled concurrently' });
      await this.audit.recordRequired({ companyId, userId, action: 'CANCEL_DRAFT',
        entity: 'purchase_invoices', entityId: id, after: { invoiceNumber: invoice.invoiceNumber } }, tx);
    }, { maxWait: 10000, timeout: 30000 });
    return { id, cancelled: true };
  }

  async post(companyId: string, userId: string, id: string, mayReadCost = true, branchScope: string[] | null = null) {
    const invoice = await this.prisma.purchaseInvoice.findFirst({
      where: { id, companyId, deletedAt: null, ...branchWhere(branchScope) },
      select: { status: true },
    });
    if (!invoice) throw new NotFoundException({ code: 'PURCHASE_INVOICE_NOT_FOUND', message: 'Purchase invoice not found' });
    if (invoice.status !== InvoiceStatus.DRAFT) {
      throw new BadRequestException({ code: 'INVOICE_NOT_DRAFT_POST', message: `Only draft invoices can be posted (current status: ${invoice.status})` });
    }

    await this.prisma.$transaction(async (tx) => {
      // The document's own day decides its period, and a closed one has to be
      // refused before the claim: the database refuses it too, but its message
      // names no period and offers no way to open it.
      const header = await tx.purchaseInvoice.findFirst({
        where: { id, companyId, deletedAt: null },
        select: { invoiceDate: true },
      });
      if (header) await this.posting.assertPeriodOpen(tx, companyId, header.invoiceDate);

      // Claim the document before anything else happens: two simultaneous
      // posts must not both receive the same goods into stock.
      const claimed = await tx.purchaseInvoice.updateMany({
        where: { id, companyId, status: InvoiceStatus.DRAFT, deletedAt: null },
        data: { status: InvoiceStatus.POSTED, postedAt: new Date(), postedBy: userId },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException({ code: 'INVOICE_CHANGED_RELOAD', message: 'This invoice was posted by someone else a moment ago. Reload it to see the current state.' });
      }

      // The draft may have been edited while this request waited for the row
      // lock. Read both the header and lines only after the guarded claim, on
      // the same transaction, so stock and journal use the committed version.
      const invoice = await tx.purchaseInvoice.findFirst({
        where: { id, companyId, deletedAt: null },
        include: {
          lines: { orderBy: { lineNumber: 'asc' } },
          supplier: { select: { code: true, nameEn: true } },
        },
      });
      if (!invoice) throw new NotFoundException({ code: 'PURCHASE_INVOICE_NOT_FOUND', message: 'Purchase invoice not found' });

      const accounts = await this.accounts.resolve(tx, companyId, [
        'accountsPayable',
        'inventory',
        'vatReceivable',
      ]);

      // Counting what arrived is off for every company that has not asked for
      // it, and off means this posting is the one it has always been: the goods
      // go into stock here, on this invoice, and no other account is touched.
      // With it on, the goods wait on their own account until the store counts
      // them, and the store's count is what enters stock.
      const counting = (await this.settings.get(companyId, tx)).purchaseReceiptCounting === true;
      const awaitingReceipt = counting
        ? (
            await ensureReceiptAccounts(tx, companyId, this.accounts, userId, [
              'goodsAwaitingReceipt',
            ])
          ).goodsAwaitingReceipt
        : null;

      // The box the money came out of, re-read under the transaction: a box
      // switched off between saving and posting is refused here rather than
      // credited on the cash screen with no way to see it.
      const cash =
        invoice.cashAccountId && invoice.documentType === InvoiceDocumentType.INVOICE
          ? await resolveInvoiceCashAccount(
              tx,
              companyId,
              { isCash: true, cashAccountId: invoice.cashAccountId },
              null,
            )
          : null;

      // Which pile the goods arrived in; the branch's default when the
      // document names none.
      const warehouseId = await this.warehouses.resolve(
        tx,
        companyId,
        invoice.branchId,
        invoice.warehouseId,
      );
      if (!invoice.warehouseId && warehouseId) {
        await tx.purchaseInvoice.update({
          where: { id: invoice.id },
          data: { warehouseId },
        });
      }

      // One fixed lock order for every item on the document, taken before any
      // stock row or lot is touched (same key as sales, moves and write-offs).
      if (warehouseId) {
        await this.batches.lockItemsStock(
          tx,
          warehouseId,
          invoice.lines.flatMap((l) => (l.itemId ? [l.itemId] : [])),
        );
      }
      await this.assertLineShelves(tx, companyId, warehouseId, invoice.lines);

      for (const line of invoice.lines) {
        if (!line.itemId) {
          throw new BadRequestException({ code: 'PURCHASE_LINE_NO_ITEM', message: 'A purchase invoice line has no item, so it cannot be posted to stock' });
        }
        const item = await tx.item.findFirst({
          where: { id: line.itemId, companyId, deletedAt: null },
          select: {
            id: true, code: true, isStockTracked: true, unit: true, requiresBatch: true,
            requiresProductionDate: true, requiresExpiryDate: true, useFefo: true,
            allowExpiredIssue: true, expiredIssueNeedsApproval: true,
          },
        });
        if (!item) throw new BadRequestException({ code: 'LINE_ITEM_MISSING', message: 'An invoice line references a missing item' });
        if (!item.isStockTracked) {
          throw new BadRequestException({ code: 'PURCHASE_ITEM_NOT_TRACKED', message: `Item ${item.code} is not stock-tracked, so it cannot be purchased through a ` +
              'purchase invoice. Record a journal entry for it instead.', params: { code: item.code } });
        }

        // The purchase price becomes the cost of what is received.
        const costTotal = line.inventoryCostTotal;
        const unitCost = costTotal.div(line.quantity).toDecimalPlaces(MONEY_SCALE);

        // Counting on: the goods are not in the store yet, so nothing is
        // received here - no lot, no movement, no branch or shelf balance. The
        // count that follows decides what actually arrives, and that is the
        // only thing that moves stock.
        if (!counting) {
        // A lot-controlled item (or a line that names a lot) receives into a
        // real lot, so the goods can later be issued by FEFO. A lot-less IN for
        // such an item would sit in the ledger where no sale could ever take it.
        const policy = batchPolicyOf(item);
        let lotId: string | null = null;
        if (policy.requiresBatch || policy.requiresProductionDate || policy.requiresExpiryDate || line.batchNumber || line.batchExpiryDate || line.batchProductionDate) {
          if (!warehouseId) {
            throw new BadRequestException({
              code: 'PURCHASE_LOT_NEEDS_WAREHOUSE',
              message:
                `السطر ${line.lineNumber}: الصنف ${item.code} يُستلم في دفعة لكن الفرع بلا مخزن. أضف مخزنًا للفرع أو للفاتورة ثم رحّل من جديد؛ بيانات الفاتورة محفوظة. / ` +
                `Line ${line.lineNumber}: item ${item.code} is received into a lot but the branch has no warehouse. Add a warehouse to the branch or the invoice, then post again; the invoice data is kept.`,
              errors: { lineNumber: String(line.lineNumber), itemCode: item.code.slice(0, 64) },
            });
          }
          const problems = receiptProblems(
            {
              batchNumber: line.batchNumber,
              productionDate: line.batchProductionDate,
              expiryDate: line.batchExpiryDate,
            },
            policy,
          );
          if (problems.length > 0) {
            throw new BadRequestException({
              code: 'PURCHASE_LOT_DETAILS_REQUIRED',
              message:
                `السطر ${line.lineNumber} (${item.code}): ${problems.join(' ')} أدخلها في السطر ثم رحّل من جديد؛ بيانات الفاتورة محفوظة. / ` +
                `Line ${line.lineNumber} (${item.code}): ${problems.join(' ')} Enter it on the line, then post again; the invoice data is kept.`,
              errors: { lineNumber: String(line.lineNumber), itemCode: item.code.slice(0, 64) },
            });
          }
          const lot = await this.batches.recordLotInTx(tx, {
            companyId,
            userId,
            warehouse: { id: warehouseId, branchId: invoice.branchId },
            item,
            batchNumber: line.batchNumber,
            productionDate: line.batchProductionDate ? line.batchProductionDate.toISOString().slice(0, 10) : null,
            expiryDate: line.batchExpiryDate ? line.batchExpiryDate.toISOString().slice(0, 10) : null,
            quantity: line.quantity,
            unitCost,
            storageLocationId: line.storageLocationId,
            sourceType: 'PURCHASE_INVOICE',
            sourceId: invoice.id,
            sourceNumber: invoice.invoiceNumber,
            date: invoice.invoiceDate,
          });
          lotId = lot.batchId;
        }

        await tx.stockMovement.create({
          // sourceLineId needs the regenerated Prisma client; the cast keeps
          // the file compiling before and after `prisma generate`.
          data: {
            companyId,
            branchId: invoice.branchId,
            warehouseId,
            itemId: item.id,
            batchId: lotId,
            sourceLineId: line.id,
            storageLocationId: line.storageLocationId ?? null,
            movementDate: invoice.invoiceDate,
            direction: StockDirection.IN,
            quantity: line.quantity,
            unitCost,
            totalCost: costTotal,
            referenceType: 'PURCHASE_INVOICE',
            referenceId: invoice.id,
            referenceNumber: invoice.invoiceNumber,
            createdBy: userId,
          } as never,
        });
        if (lotId) await refreshLotPrimaryLocation(tx, companyId, lotId, null);

        // The branch book and the shelf book are moved by the one ledger every
        // other stock-writing path uses. Writing `stock_balances` by hand here
        // - which is what this code used to do - left `warehouse_stock_balances`
        // without a row, so a purchase put 10 on the branch and 0 on the shelf.
        // Every later transfer or sale out of that shelf was then refused with
        // "0.0000 available" while the warehouse report said 10. The ledger
        // writes both levels in the same transaction, so the two can no longer
        // disagree.
        await this.ledger.post(tx, {
          companyId,
          branchId: invoice.branchId,
          warehouseId,
          itemId: item.id,
          quantity: line.quantity,
          value: costTotal,
        });
        }
      }

      // Input VAT is not always deductible: the rate's own setting says how much
      // of it may be claimed and where the rest belongs. With no setting the
      // whole amount goes to the mapped receivable account, as it always has.
      const inputVat = invoice.taxAmount.isZero()
        ? [{ accountId: accounts.vatReceivable, debit: invoice.taxAmount, description: 'VAT on purchases' }]
        : splitInputVat({
            // Only the claimable part: what the company may not claim is already
            // inside the goods' cost on the inventory line below.
            lines: invoice.lines.map((line) => ({
              taxRate: line.taxRate,
              taxAmount: line.taxAmount.minus(line.nonDeductibleTaxAmount),
            })),
            configs: (await this.settings.get(companyId, tx)).inputVatAccounts ?? [],
            receivableAccountId: accounts.vatReceivable,
          });

      const journal = await this.posting.post(tx, {
        companyId,
        branchId: invoice.branchId,
        userId,
        entryDate: invoice.invoiceDate,
        description: `Purchase invoice from ${invoice.supplier.nameEn} (${invoice.supplier.code})`,
        sourceType: 'PURCHASE_INVOICE',
        sourceId: invoice.id,
        sourceNumber: invoice.invoiceNumber,
        lines: [
          // The received value (including landed cost) is attributed to the
          // centres named on the lines; anything unnamed stays unallocated.
          ...attributedLines(
            awaitingReceipt ?? accounts.inventory,
            'debit',
            counting ? 'Goods awaiting receipt' : 'Inventory and landed costs received',
            invoice.lines.map((line) => ({
              costCenterId: line.costCenterId,
              amount: line.inventoryCostTotal,
            })),
          ),
          ...inputVat,
          { accountId: accounts.accountsPayable, credit: invoice.totalAmount, description: 'Supplier balance' },
          // The settlement of a «كاش» bill, in the same entry: the supplier is
          // debited and the box credited with the total, so the payable this
          // entry raised is closed by the entry that raised it. Input VAT keeps
          // its own line.
          ...(cash
            ? cashSettlementLines({
                direction: 'PURCHASE',
                cashAccountId: cash.accountId,
                partnerAccountId: accounts.accountsPayable,
                amount: invoice.totalAmount,
                boxName: cash.nameEn,
              })
            : []),
        ],
      });

      // The transaction claimed the invoice as POSTED before touching stock.
      // Do not write its status a second time: the database transition guard
      // intentionally permits only DRAFT -> POSTED for purchase invoices.
      await tx.purchaseInvoice.update({
        where: { id: invoice.id },
        data: {
          journalEntryId: journal.id,
          // Posted while counting was on: the store still owes a count. Off,
          // the status stays NOT_REQUIRED and the goods are already in stock.
          ...(counting ? { receiptStatus: PurchaseReceiptStatus.AWAITING } : {}),
          // Nothing is owed on a cash bill: the settlement above paid it in
          // full, so the ageing report leaves it out.
          ...(cash ? { paidAmount: invoice.totalAmount } : {}),
        },
      });

      if (invoice.purchaseOrderId) {
        // Goods are received now, so the order advances: its status comes from
        // posted invoices only, never from drafts.
        await syncPurchaseOrderStatusFromPosted(tx, companyId, invoice.purchaseOrderId);
      }

      await this.audit.recordRequired({
        companyId, userId, action: 'POST', entity: 'purchase_invoices', entityId: id,
        before: { status: InvoiceStatus.DRAFT },
        after: {
          status: InvoiceStatus.POSTED,
          journalEntryId: journal.id,
          journalNumber: journal.entryNumber,
          ...(cash ? { cashAccount: cash.code, cashSettled: invoice.totalAmount.toFixed(MONEY_SCALE) } : {}),
        },
      }, tx);
    }, { maxWait: 10000, timeout: 30000 });

    const document = await this.findOne(companyId, id, mayReadCost);
    // A purchase dated before stock that has already moved cannot re-cost it.
    // Posting is still allowed - the goods and the money are real - but the
    // reader is told, in the same response, what the new average does and does
    // not touch.
    const warning = await this.backdatedWarning(companyId, id);
    return warning ? { ...(document as object), warnings: [warning] } : document;
  }

  /**
   * Whether this invoice is dated before stock that already moved.
   *
   * Nothing here changes a figure: it exists so the person posting is told
   * that the new cost applies from today forward, that earlier documents keep
   * the cost frozen on their lines and their posted entries, and that a
   * correction of an earlier period needs an explicit adjusting entry.
   */
  private async backdatedWarning(companyId: string, invoiceId: string) {
    const invoice = await this.prisma.purchaseInvoice.findFirst({
      where: { id: invoiceId, companyId },
      select: { invoiceDate: true, invoiceNumber: true },
    });
    if (!invoice) return null;
    const lines = await this.prisma.purchaseInvoiceLine.findMany({
      where: { invoiceId },
      select: { itemId: true },
    });
    const itemIds = [
      ...new Set(lines.map((line) => line.itemId).filter((id): id is string => Boolean(id))),
    ];
    if (itemIds.length === 0) return null;

    const [row] = await this.prisma.$queryRaw<Array<{ items: number; latest: Date | null }>>(Prisma.sql`
      SELECT COUNT(DISTINCT m."itemId")::int AS items, MAX(m."movementDate") AS latest
        FROM stock_movements m
       WHERE m."companyId" = ${companyId}::uuid
         AND m."itemId" = ANY(${itemIds}::uuid[])
         AND m."movementDate" > ${invoice.invoiceDate}::date
         AND NOT (m."referenceType" = 'PURCHASE_INVOICE' AND m."referenceId" = ${invoiceId}::uuid)
    `);
    const affected = Number(row?.items ?? 0);
    if (affected === 0) return null;

    const dated = invoice.invoiceDate.toISOString().slice(0, 10);
    const latest = row?.latest ? row.latest.toISOString().slice(0, 10) : dated;
    return {
      code: 'PURCHASE_BACKDATED',
      params: { items: String(affected), date: dated, latest },
      message:
        `This invoice is dated ${dated}, but ${affected} of its items already moved after that date (the latest movement is ${latest}). ` +
        'The new cost applies from this posting forward: earlier documents keep the cost frozen on their lines and keep their posted entries, ' +
        'and nothing already posted is re-costed. To correct an earlier period, post an explicit adjusting entry.',
      messageAr:
        `تاريخ الفاتورة ${dated} أقدم من حركات مخزون موجودة على ${affected} من أصنافها (آخر حركة ${latest}). ` +
        'التكلفة الجديدة تسري من الترحيل وطالع: المستندات السابقة بتحتفظ بتكلفتها المجمّدة على سطورها وقيودها المرحّلة، ومفيش أي إعادة تقييم لحركة قديمة. ' +
        'لو محتاج تصحيح فترة قديمة، اعمله بقيد تسوية صريح.',
    };
  }

  async reverse(companyId: string, userId: string, id: string, mayReadCost = true, branchScope: string[] | null = null) {
    const invoice = await this.prisma.purchaseInvoice.findFirst({
      where: { id, companyId, deletedAt: null, ...branchWhere(branchScope) },
      include: { lines: { orderBy: { lineNumber: 'asc' } } },
    });
    if (!invoice) throw new NotFoundException({ code: 'PURCHASE_INVOICE_NOT_FOUND', message: 'Purchase invoice not found' });
    if (invoice.status !== InvoiceStatus.POSTED) {
      throw new BadRequestException({ code: 'ONLY_POSTED_REVERSE', message: 'Only posted invoices can be reversed' });
    }
    if (!invoice.journalEntryId) {
      throw new BadRequestException({ code: 'INVOICE_NO_JOURNAL', message: 'This invoice has no journal entry to reverse' });
    }

    const original = await this.prisma.journalEntry.findFirst({
      where: { id: invoice.journalEntryId, companyId },
      include: {
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: { allocations: true },
        },
      },
    });
    if (!original) throw new NotFoundException({ code: 'PURCHASE_ENTRY_MISSING', message: 'The original journal entry is missing' });
    if (original.status === JournalStatus.REVERSED) {
      throw new BadRequestException({ code: 'ALREADY_REVERSED', message: 'This invoice has already been reversed' });
    }

    // A paid invoice cannot be reversed under its payment: the receipt/payment would be left pointing at a cancelled document.
    // A «كاش» bill is the exception: its settlement is inside its own entry, so
    // reversing that entry puts the money back in the box with the goods.
    const paidInItsOwnEntry = settledInItsOwnEntry(invoice);
    if (new Prisma.Decimal((invoice as { paidAmount?: Prisma.Decimal.Value }).paidAmount ?? 0).gt(0) && !paidInItsOwnEntry) {
      throw new BadRequestException({ code: 'INVOICE_HAS_PAYMENTS_REVERSE_FIRST', message: 'This invoice has payments recorded against it. Reverse its payments first, then reverse the invoice.', params: { paid: new Prisma.Decimal(invoice.paidAmount).toFixed(MONEY_SCALE) } });
    }

    await this.prisma.$transaction(async (tx) => {
      if (invoice.purchaseOrderId) {
        await releaseOrderAllocations(tx, 'purchase', companyId, invoice.purchaseOrderId, invoice.lines);
      }
      const claimedInvoice = await tx.purchaseInvoice.updateMany({
        where: { id: invoice.id, companyId, status: InvoiceStatus.POSTED, deletedAt: null },
        data: {
          status: InvoiceStatus.REVERSED,
          // The mirror entry gives the money back, so the bill no longer reads
          // as paid.
          ...(paidInItsOwnEntry ? { paidAmount: new Prisma.Decimal(0) } : {}),
        },
      });
      if (claimedInvoice.count !== 1) {
        throw new BadRequestException({ code: 'ALREADY_REVERSED', message: 'This invoice has already been reversed' });
      }
      if (invoice.purchaseOrderId) {
        // The invoice no longer counts as received; the order falls back to
        // what the remaining posted invoices cover.
        await syncPurchaseOrderStatusFromPosted(tx, companyId, invoice.purchaseOrderId);
      }
      const activeReturns = await tx.purchaseInvoice.count({
        where: {
          companyId,
          originalInvoiceId: invoice.id,
          documentType: InvoiceDocumentType.DEBIT_NOTE,
          status: InvoiceStatus.POSTED,
          deletedAt: null,
        },
      });
      if (activeReturns > 0) {
        throw new BadRequestException({ code: 'PURCHASE_HAS_RETURNS', message: 'Reverse the posted purchase returns before reversing their source invoice.' });
      }
      const warehouseId = await this.warehouses.resolveForReversal(
        tx,
        companyId,
        invoice.branchId,
        invoice.warehouseId,
      );
      if (!invoice.warehouseId && warehouseId) {
        await tx.purchaseInvoice.update({
          where: { id: invoice.id },
          data: { warehouseId },
        });
      }
      // The journal claim itself happens inside PostingService.reverse,
      // below, in the same transaction as the stock going back out.

      if (warehouseId) {
        await this.batches.lockItemsStock(
          tx,
          warehouseId,
          invoice.lines.flatMap((l) => (l.itemId ? [l.itemId] : [])),
        );
      }

      // Receipt movements already matched to an earlier line of this reversal,
      // so two lines of one item (same shelf, same size) take two different receipts.
      const usedReceipts = new Set<string>();
      // What the reversal cannot give back because the shelf no longer carries
      // the original cost. It is posted on the inventory-difference account, and
      // the invoice records which lines were valued at the current average.
      let valuationRecovery = new Prisma.Decimal(0);
      const valuedAtAverage: Array<{
        lineNumber: number;
        original: Prisma.Decimal;
        book: Prisma.Decimal;
        recovered: Prisma.Decimal;
      }> = [];
      for (const line of invoice.lines) {
        if (!line.itemId) {
          throw new BadRequestException({ code: 'PURCHASE_LINE_NO_ITEM', message: 'A purchase invoice line has no item, so its stock cannot be returned' });
        }
        const lockedBalances = await tx.$queryRaw<
          Array<{ quantity: Prisma.Decimal; value: Prisma.Decimal }>
        >(Prisma.sql`
          SELECT "quantity", "value"
            FROM "stock_balances"
           WHERE "companyId" = ${companyId}::uuid
             AND "branchId" = ${invoice.branchId}::uuid
             AND "itemId" = ${line.itemId}::uuid
           FOR UPDATE
        `);
        const balance = lockedBalances[0] ?? null;
        const qtyOnHand = balance?.quantity ?? new Prisma.Decimal(0);
        const inventoryCostTotal = line.inventoryCostTotal.isZero() && !line.lineTotal.isZero()
          ? line.lineTotal
          : line.inventoryCostTotal;
        if (qtyOnHand.lessThan(line.quantity) || (balance && balance.value.lessThan(inventoryCostTotal))) {
          throw new BadRequestException({ code: 'PURCHASE_STOCK_ALREADY_USED', message: 'Cannot reverse this purchase: part of the stock has already been sold or ' +
              'moved, so returning it would leave a negative balance.' });
        }

        // The shelf must be able to give the goods back, not just the branch.
        // A purchase reversed after its stock was moved to another warehouse
        // would otherwise take the branch to zero while driving this shelf
        // negative. The same guard the transfer and sale paths use answers
        // here, and it locks the warehouse row so a concurrent transfer
        // cannot pass the check at the same time.
        await this.warehouses.assertWarehouseAvailable({
          tx,
          companyId,
          warehouseId,
          itemId: line.itemId,
          quantity: line.quantity,
          allowNegative: false,
          reference: invoice.invoiceNumber,
        });

        // The receipt went in at its original cost; the reversal takes goods
        // back out of a shelf that may no longer carry that cost. Once part of
        // the goods has been issued, or a cheaper receipt has pulled the average
        // down, removing the original cost drives the shelf's average below
        // every price that was ever paid (10 at 10 and 10 at 20 average 15; an
        // issue of 5 leaves 15 units worth 225; reversing the 200 receipt would
        // leave 5 units worth 25 - an average of 5).
        //
        // The book therefore gives up what the shelf actually carries for these
        // units - its current average times the quantity - and the rest of the
        // original cost is a valuation recovery on the inventory-difference
        // account, exactly as a purchase return already treats it.
        let bookCost = inventoryCostTotal;
        if (warehouseId) {
          const shelf = await this.ledger.position(tx, {
            companyId,
            branchId: invoice.branchId,
            warehouseId,
            itemId: line.itemId,
          }, { forUpdate: true });
          if (shelf.quantity.greaterThan(0)) {
            const averageShare = shelf.value
              .mul(line.quantity)
              .div(shelf.quantity)
              .toDecimalPlaces(MONEY_SCALE);
            if (averageShare.lessThan(bookCost)) {
              const recovered = bookCost.minus(averageShare);
              valuationRecovery = valuationRecovery.plus(recovered);
              valuedAtAverage.push({
                lineNumber: line.lineNumber,
                original: bookCost,
                book: averageShare.greaterThan(0) ? averageShare : new Prisma.Decimal(0),
                recovered,
              });
              bookCost = averageShare.greaterThan(0) ? averageShare : new Prisma.Decimal(0);
            }
          }
        }

        // The receipt went into a lot and onto a shelf; the reversal takes it
        // from exactly those, or says plainly why it cannot.
        let reverseLotId: string | null = null;
        let reverseLotName: string = line.batchNumber ?? '';
        if (warehouseId) {
          // The lot is the one the receipt movement itself recorded. A lot the
          // system named (dates given, no number) leaves line.batchNumber empty,
          // so the line cannot identify it; the original IN movement can.
          const received = await receiptLotMovements(tx, companyId, invoice.id, line.itemId);
          if (legacyIdentityAmbiguous(received) || boundCoverageMissing(received, line.id)) {
            throw legacyIdentityError('PURCHASE_REVERSE_LEGACY_AMBIGUOUS', invoice.invoiceNumber, line.lineNumber);
          }
          const picked = receiptFor(received, line, 0, usedReceipts);
          if (picked) usedReceipts.add(picked.id);
          let lot: { id: string; remainingQuantity: Prisma.Decimal; batchNumber?: string } | null = null;
          if (picked?.batchId) {
            lot = await tx.itemBatch.findFirst({
              where: { id: picked.batchId, companyId },
              select: { id: true, remainingQuantity: true, batchNumber: true },
            });
          } else if (line.batchNumber) {
            lot = await tx.itemBatch.findFirst({
              where: { companyId, warehouseId, itemId: line.itemId, batchNumber: line.batchNumber, deletedAt: null },
              select: { id: true, remainingQuantity: true, batchNumber: true },
            });
          }
          if (lot) {
            reverseLotName = lot.batchNumber ?? reverseLotName;
            if (lot.remainingQuantity.lessThan(line.quantity)) {
              throw new BadRequestException({
                code: 'PURCHASE_REVERSE_LOT_USED',
                message:
                  `لا يمكن عكس السطر ${line.lineNumber}: الدفعة ${reverseLotName} المتبقي منها ${lot.remainingQuantity.toFixed(MONEY_SCALE)} فقط والمطلوب ${line.quantity.toFixed(MONEY_SCALE)} لأن جزءًا منها بِيع أو نُقل. أرجع مبيعات هذه الدفعة أولًا أو استخدم مرتجع مشتريات بالكمية المتبقية. / ` +
                  `Cannot reverse line ${line.lineNumber}: lot ${reverseLotName} has only ${lot.remainingQuantity.toFixed(MONEY_SCALE)} left, not ${line.quantity.toFixed(MONEY_SCALE)}, because part of it was sold or moved. Undo those sales first, or use a purchase return for the remaining quantity.`,
                errors: { lineNumber: String(line.lineNumber), lot: reverseLotName.slice(0, 60), remaining: lot.remainingQuantity.toFixed(MONEY_SCALE) },
              });
            }
            reverseLotId = lot.id;
            if (picked) await removeFromLotCost(tx, lot.id, line.quantity, new Prisma.Decimal(picked.unitCost));
          }
        }
        if (line.storageLocationId && warehouseId) {
          const there = await tx.$queryRaw<Array<{ quantity: Prisma.Decimal | null }>>(Prisma.sql`
            SELECT SUM(CASE WHEN "direction" = 'IN' THEN "quantity" ELSE -"quantity" END) AS "quantity"
              FROM "stock_movements"
             WHERE "companyId" = ${companyId}::uuid
               AND "warehouseId" = ${warehouseId}::uuid
               AND "itemId" = ${line.itemId}::uuid
               AND "storageLocationId" = ${line.storageLocationId}::uuid
               ${reverseLotId ? Prisma.sql`AND "batchId" = ${reverseLotId}::uuid` : Prisma.empty}
          `);
          const have = new Prisma.Decimal(there[0]?.quantity ?? 0);
          if (have.lessThan(line.quantity)) {
            throw new BadRequestException({
              code: 'PURCHASE_REVERSE_SHELF_SHORT',
              message:
                `لا يمكن عكس السطر ${line.lineNumber}: الموقع المسجل في السطر يحوي ${have.toFixed(MONEY_SCALE)} فقط والمطلوب ${line.quantity.toFixed(MONEY_SCALE)}، فالبضاعة نُقلت من موقعها. أعدها إلى الموقع بنقل مواقع ثم أعد العكس. / ` +
                `Cannot reverse line ${line.lineNumber}: the line's location holds only ${have.toFixed(MONEY_SCALE)}, not ${line.quantity.toFixed(MONEY_SCALE)}, because the goods were moved off it. Move them back to that location, then reverse again.`,
              errors: { lineNumber: String(line.lineNumber), available: have.toFixed(MONEY_SCALE), quantity: line.quantity.toFixed(MONEY_SCALE) },
            });
          }
        }
        if (reverseLotId) {
          const claimed = await tx.itemBatch.updateMany({
            where: { id: reverseLotId, remainingQuantity: { gte: line.quantity } },
            data: { remainingQuantity: { decrement: line.quantity } },
          });
          if (claimed.count !== 1) {
            throw new BadRequestException({
              code: 'PURCHASE_REVERSE_LOT_CHANGED',
              message: 'The lot changed during the reversal; try again.',
            });
          }
          await tx.itemBatch.updateMany({
            where: { id: reverseLotId, remainingQuantity: { lte: 0 }, status: 'OPEN' },
            data: { status: 'CLOSED' },
          });
        }

        await tx.stockMovement.create({
          data: {
            companyId,
            branchId: invoice.branchId,
            itemId: line.itemId,
            warehouseId,
            batchId: reverseLotId,
            storageLocationId: line.storageLocationId ?? null,
            movementDate: companyTodayDate(),
            direction: StockDirection.OUT,
            quantity: line.quantity,
            unitCost: bookCost.div(line.quantity).toDecimalPlaces(MONEY_SCALE),
            totalCost: bookCost,
            referenceType: 'PURCHASE_INVOICE_REVERSAL',
            referenceId: invoice.id,
            referenceNumber: invoice.invoiceNumber,
            notes: `Reversal of ${invoice.invoiceNumber}`,
            createdBy: userId,
          },
        });
        if (reverseLotId) await refreshLotPrimaryLocation(tx, companyId, reverseLotId, null);

        // Same ledger as the receipt, in the opposite direction, so the shelf
        // book is decremented by exactly the amount the receipt incremented it.
        await this.ledger.post(tx, {
          companyId,
          branchId: invoice.branchId,
          warehouseId,
          itemId: line.itemId,
          quantity: line.quantity.negated(),
          value: bookCost.negated(),
        });
      }

      // One reversal path for the whole system: it claims the original,
      // refuses a closed period with a readable message (instead of the
      // database trigger surfacing as a 500), and stamps the mirror with
      // the invoice as its source so a ledger reader can drill back to it.
      const reversal = await this.posting.reverse(
        tx,
        companyId,
        userId,
        original.id,
        `Reversal of purchase invoice ${invoice.invoiceNumber}`,
      );

      // The original entry gives back the original cost; the stock book gives
      // back only what the shelf carried. The difference is posted here, on the
      // inventory-difference account, so the stock figure and the ledger cannot
      // drift apart by a value nobody can point at.
      if (valuationRecovery.greaterThan(0)) {
        const recoveryAccounts = await this.accounts.resolve(tx, companyId, [
          'inventory',
          'inventoryDifference',
        ]);
        await this.posting.post(tx, {
          companyId,
          branchId: invoice.branchId,
          userId,
          entryDate: invoice.invoiceDate,
          description: `Reversal valuation recovery ${invoice.invoiceNumber}`,
          // Its own source type: the invoice's own entry already holds
          // (PURCHASE_INVOICE, invoice.id), and one document may only post one
          // entry of a kind. This is the second, separate entry the reversal
          // needs to keep the goods' value and the ledger in step.
          sourceType: 'REVERSAL_VALUATION',
          sourceId: invoice.id,
          sourceNumber: invoice.invoiceNumber,
          lines: [
            {
              accountId: recoveryAccounts.inventory,
              debit: valuationRecovery,
              description: 'Reversal valued at the shelf average: value the shelf still carries',
            },
            {
              accountId: recoveryAccounts.inventoryDifference,
              credit: valuationRecovery,
              description: 'Reversal valuation recovery: original cost above the shelf average',
            },
          ],
        });
        const linesText = valuedAtAverage
          .map(
            (entry) =>
              `سطر ${entry.lineNumber}: ${entry.original.toFixed(MONEY_SCALE)} ← ${entry.book.toFixed(MONEY_SCALE)}`,
          )
          .join('، ');
        const note =
          `عُكس هذا المستند بتكلفة متوسط الرف الحالي لا بالتكلفة الأصلية، لأن البضاعة لم تبقَ بقيمتها الأصلية: ${linesText}. ` +
          `الفرق ${valuationRecovery.toFixed(MONEY_SCALE)} سُجّل على حساب فروق تقييم المخزون ولم يُخفَ في قيمة المخزون. / ` +
          `Reversed at the shelf's current average rather than the original cost, because the goods no longer hold their original value: ${linesText}. ` +
          `The difference of ${valuationRecovery.toFixed(MONEY_SCALE)} is posted to inventory differences, not absorbed into the stock value.`;
        await tx.purchaseInvoice.update({
          where: { id },
          data: { notes: invoice.notes ? `${invoice.notes}\n${note}` : note },
        });
      }
      await this.audit.recordRequired({
        companyId, userId, action: 'REVERSE', entity: 'purchase_invoices', entityId: id,
        after: {
          reversalJournalNumber: reversal.entryNumber,
          ...(valuationRecovery.greaterThan(0)
            ? {
                valuedAtShelfAverage: valuedAtAverage.map((entry) => ({
                  lineNumber: entry.lineNumber,
                  originalCost: entry.original.toFixed(MONEY_SCALE),
                  bookCost: entry.book.toFixed(MONEY_SCALE),
                })),
                valuationRecovery: valuationRecovery.toFixed(MONEY_SCALE),
              }
            : {}),
        },
      }, tx);
    }, { maxWait: 10000, timeout: 30000 });

    return this.findOne(companyId, id, mayReadCost);
  }

  /// The supplier's own invoice number is entered once per supplier: the same
  /// bill keyed twice would be paid twice.
  private async assertSupplierReferenceFree(
    client: { purchaseInvoice: { findFirst: Prisma.TransactionClient['purchaseInvoice']['findFirst'] } },
    companyId: string,
    supplierId: string,
    reference: string | null | undefined,
    exceptId: string | null,
  ) {
    const ref = reference?.trim();
    if (!ref) return;
    const clash = await client.purchaseInvoice.findFirst({
      where: {
        companyId,
        supplierId,
        deletedAt: null,
        documentType: InvoiceDocumentType.INVOICE,
        status: { not: InvoiceStatus.REVERSED },
        supplierReference: { equals: ref, mode: 'insensitive' },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { invoiceNumber: true },
    });
    if (clash) {
      throw new BadRequestException({ code: 'SUPPLIER_INVOICE_DUPLICATE', message: `This supplier's invoice number is already recorded on ${clash.invoiceNumber}`, params: { number: clash.invoiceNumber } });
    }
  }

  /// The due date the supplier's payment terms imply, or null when they have
  /// none.
  private async dueDateFromTerms(
    companyId: string,
    supplierId: string,
    invoiceDate: Date,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<Date | null> {
    const supplier = await client.supplier.findFirst({
      where: { id: supplierId, companyId },
      select: { paymentTermDays: true },
    });
    const days = supplier?.paymentTermDays ?? 0;
    if (days <= 0) return null;
    const due = new Date(invoiceDate.getTime());
    due.setUTCDate(due.getUTCDate() + days);
    return due;
  }

  private prepareLandedCosts(dto: CreatePurchaseInvoiceDto): {
    total: Prisma.Decimal;
    tax: Prisma.Decimal;
    charges: PreparedLandedCostCharge[];
  } {
    const legacyTotal = dto.landedCostAmount === undefined
      ? null
      : this.nonNegative(dto.landedCostAmount, 'landedCostAmount');

    if (dto.landedCostCharges !== undefined) {
      if (!Array.isArray(dto.landedCostCharges) || dto.landedCostCharges.length > 50) {
        throw new BadRequestException({ code: 'PURCHASE_TOO_MANY_CHARGES', message: 'A purchase invoice may contain at most 50 landed-cost charges' });
      }
      const charges = dto.landedCostCharges.map((raw, index) => {
        const description = String(raw?.description ?? '').trim();
        if (!description || description.length > 120) {
          throw new BadRequestException({ code: 'PURCHASE_CHARGE_DESCRIPTION', message: `Landed-cost charge ${index + 1} needs a description of 1–120 characters` });
        }
        return {
          description,
          amount: this.nonNegative(raw.amount, `Landed-cost charge ${index + 1} amount`),
          taxRate: this.rate(raw.taxRate?.trim() || '0', `Landed-cost charge ${index + 1} tax rate`),
        };
      });
      const total = charges.reduce(
        (sum, charge) => sum.plus(charge.amount),
        new Prisma.Decimal(0),
      );
      if (legacyTotal !== null && !legacyTotal.equals(total)) {
        throw new BadRequestException({ code: 'PURCHASE_CHARGES_MISMATCH', message: `landedCostAmount (${legacyTotal.toFixed(MONEY_SCALE)}) must equal the sum of named charges (${total.toFixed(MONEY_SCALE)})` });
      }
      const tax = charges.reduce(
        (sum, charge) => sum.plus(charge.amount.mul(charge.taxRate).div(100).toDecimalPlaces(MONEY_SCALE)),
        new Prisma.Decimal(0),
      );
      return { total, tax, charges };
    }

    const total = legacyTotal ?? new Prisma.Decimal(0);
    return {
      total,
      tax: new Prisma.Decimal(0),
      charges: total.isZero()
        ? []
        : [{ description: 'Other landed costs', amount: total, taxRate: new Prisma.Decimal(0) }],
    };
  }

  private serializeLandedCosts(charges: PreparedLandedCostCharge[]): Prisma.InputJsonValue {
    return charges.map((charge) => ({
      description: charge.description,
      amount: charge.amount.toFixed(MONEY_SCALE),
      ...(charge.taxRate.isZero() ? {} : { taxRate: charge.taxRate.toFixed(RATE_SCALE) }),
    })) as Prisma.InputJsonValue;
  }

  /// A shelf named on a line must exist, be active, and belong to the warehouse
  /// the goods arrive in. The messages say what is wrong, where, and the fix;
  /// the invoice the user typed is never discarded.
  private async assertLineShelves(
    client: Prisma.TransactionClient,
    companyId: string,
    warehouseId: string | null,
    lines: Array<{ lineNumber: number; storageLocationId: string | null }>,
  ) {
    for (const line of lines) {
      if (!line.storageLocationId) continue;
      const shelf = await client.storageLocation.findFirst({
        where: { id: line.storageLocationId, companyId, deletedAt: null },
        select: { id: true, code: true, isActive: true, warehouseId: true },
      });
      if (!shelf) {
        throw new BadRequestException({
          code: 'PURCHASE_LOCATION_NOT_FOUND',
          message:
            `السطر ${line.lineNumber}: موقع التخزين غير موجود. اختر موقعًا آخر أو اتركه فارغًا؛ بيانات الفاتورة محفوظة. / ` +
            `Line ${line.lineNumber}: the storage location does not exist. Choose another location or leave it empty; the invoice data is kept.`,
          errors: { lineNumber: String(line.lineNumber) },
        });
      }
      if (!shelf.isActive) {
        throw new BadRequestException({
          code: 'PURCHASE_LOCATION_INACTIVE',
          message:
            `السطر ${line.lineNumber}: الموقع ${shelf.code} غير مفعّل. فعّله أو اختر موقعًا آخر؛ بيانات الفاتورة محفوظة. / ` +
            `Line ${line.lineNumber}: location ${shelf.code} is inactive. Activate it or choose another; the invoice data is kept.`,
          errors: { lineNumber: String(line.lineNumber), locationCode: shelf.code.slice(0, 64) },
        });
      }
      if (warehouseId && shelf.warehouseId !== warehouseId) {
        throw new BadRequestException({
          code: 'PURCHASE_LOCATION_WRONG_WAREHOUSE',
          message:
            `السطر ${line.lineNumber}: الموقع ${shelf.code} يتبع مخزنًا آخر غير مخزن الفاتورة. اختر موقعًا من مخزن الفاتورة أو غيّر مخزن الفاتورة؛ بيانات الفاتورة محفوظة. / ` +
            `Line ${line.lineNumber}: location ${shelf.code} belongs to a different warehouse than the invoice. Choose a location of the invoice warehouse, or change the invoice warehouse; the invoice data is kept.`,
          errors: { lineNumber: String(line.lineNumber), locationCode: shelf.code.slice(0, 64) },
        });
      }
      // Goods go on the lowest level only. A receipt onto a zone or an aisle
      // leaves stock that the picking paths never look at, and the location
      // can then be neither disabled nor deleted.
      const below = typeof client.storageLocation.count === 'function'
        ? await client.storageLocation.count({
            where: { companyId, parentId: shelf.id, deletedAt: null },
          })
        : 0;
      if (below > 0) {
        throw new BadRequestException({
          code: 'STOCK_DOC_LOCATION_NOT_LEAF',
          message:
            `السطر ${line.lineNumber}: الموقع ${shelf.code} يحتوي مواقع أصغر منه، ولا تُوضع البضاعة إلا في الموقع الأدنى. اختر أحد المواقع التي بداخله؛ بيانات الفاتورة محفوظة. / ` +
            `Line ${line.lineNumber}: location ${shelf.code} has smaller locations inside it, and goods can only be put on the lowest level. Choose one of the locations inside it; the invoice data is kept.`,
          errors: { lineNumber: String(line.lineNumber), locationCode: shelf.code.slice(0, 64) },
        });
      }
    }
  }

  private async prepareLines(
    companyId: string,
    input: PurchaseInvoiceLineDto[],
    supplierId: string | null | undefined,
    landedCostAmount: Prisma.Decimal,
    documentDiscount: DiscountInput,
    orderUnits?: readonly TrustedOrderUnit[],
    client: Prisma.TransactionClient = this.prisma,
    landedCostTax: Prisma.Decimal = new Prisma.Decimal(0),
  ): Promise<PreparedInvoice> {
    const prepared: PreparedLine[] = [];
    const settings = await this.settings.get(companyId, client);

    if (orderUnits && orderUnits.length !== input.length) {
      throw new BadRequestException({ code: 'PURCHASE_UNIT_SNAPSHOT', message: 'Order invoice unit snapshots do not match its lines' });
    }
    for (const [index, raw] of input.entries()) {
      const item = await client.item.findFirst({
        where: { id: raw.itemId, companyId, deletedAt: null },
        select: {
          code: true,
          nameEn: true,
          nameAr: true,
          taxRate: true,
          isActive: true,
          purchasePrice: true,
          unit: true,
          units: true,
        },
      });
      if (!item) {
        throw new BadRequestException({ code: 'LINE_ITEM_MISSING', message: `Line ${index + 1}: the item does not exist` });
      }
      if (!item.isActive) {
        throw new BadRequestException({ code: 'LINE_ITEM_INACTIVE', message: `Line ${index + 1}: the item is inactive` });
      }

      const quantity = parseDocumentQuantity(raw.quantity, `Line ${index + 1} quantity`);
      if (quantity.lessThanOrEqualTo(0)) throw new BadRequestException({ code: 'LINE_QTY_POSITIVE', message: `Line ${index + 1} quantity must be greater than zero` });

      // Resolve the chosen unit. The entered quantity is expressed in it; the
      // base quantity is what is received into stock and drives unit cost.
      const resolved = orderUnitForInvoiceLine(orderUnits, index, raw.itemId, quantity) ?? resolveUnitSelection({
        lineLabel: `Line ${index + 1}`,
        requestedUnitId: raw.unitId,
        requestedUnitName: raw.unitName,
        enteredQuantity: quantity,
        baseUnitName: item.unit,
        units: (item as { units?: any[] }).units ?? [],
      });
      const enteredQuantity = resolved.snapshot.unitQuantity ?? quantity;

      // A price typed on the line is the cost of one CHOSEN unit. When nobody
      // typed one, the supplier's agreed list speaks (for the chosen unit),
      // then the unit's own purchase price, then the item's purchase price.
      let unitPrice =
        raw.unitPrice === undefined || raw.unitPrice === null || raw.unitPrice === ''
          ? null
          : this.nonNegative(raw.unitPrice, `Line ${index + 1} unitPrice`);
      if (unitPrice === null) {
        const chosenUnitName = resolved.snapshot.unitName ?? item.unit;
        const listed = await this.prices.resolvePrice(client, companyId, {
          partyId: supplierId ?? null,
          partyKind: 'SUPPLIER',
          itemId: raw.itemId,
          unit: chosenUnitName,
          quantity: enteredQuantity,
        });
        unitPrice = listed
          ? listed.price
          : defaultUnitPrice('purchase', resolved.row, item.purchasePrice);
      }
      if (unitPrice === null) {
        throw new BadRequestException({ code: 'PURCHASE_PRICE_REQUIRED', message: `Line ${index + 1}: enter a purchase unit price; this item has no saved default price` });
      }

      // Missing or cleared tax is zero. Conversion callers pass the stored
      // rate explicitly so historical document snapshots are preserved.
      const taxRate: Prisma.Decimal =
        raw.taxRate === undefined || raw.taxRate === null || (typeof raw.taxRate === 'string' && raw.taxRate.trim() === '')
          ? new Prisma.Decimal(0)
          : this.rate(String(raw.taxRate), `Line ${index + 1} taxRate`);

      // The discount is taken from the goods value, before tax, and the tax
      // is then charged on what is actually being paid for the goods. Money
      // follows the entered quantity in the chosen unit; stock uses the base
      // quantity computed above.
      const grossLineTotal = enteredQuantity.mul(unitPrice).toDecimalPlaces(MONEY_SCALE);
      const lineDiscount = this.lineDiscount(
        grossLineTotal,
        raw,
        index,
        new Prisma.Decimal(orderUnits ? '100' : settings.maxDiscountPercent),
      );

      // The centre must exist, belong to this company and still be active.
      let costCenterId: string | null = raw.costCenterId ?? null;
      if (costCenterId) {
        const center = await client.costCenter.findFirst({
          where: { id: costCenterId, companyId, deletedAt: null },
          select: { id: true, isActive: true, code: true },
        });
        if (!center) {
          throw new BadRequestException({ code: 'COST_CENTER_MISSING', message: `Line ${index + 1}: the cost center does not exist` });
        }
        if (!center.isActive) {
          throw new BadRequestException({ code: 'COST_CENTER_INACTIVE', message: `Line ${index + 1}: cost center ${center.code} is inactive` });
        }
      }

      prepared.push({
        lineNumber: index + 1,
        itemId: raw.itemId,
        description: raw.description ?? `${item.code} ${item.nameEn}`,
        // Internal base-unit quantity received into stock.
        quantity: resolved.baseQuantity,
        unitPrice,
        taxRate,
        taxAmount: new Prisma.Decimal(0),
        lineTotal: lineDiscount.net,
        grossLineTotal,
        discountType: lineDiscount.type,
        discountPercent: lineDiscount.percent,
        discountAmount: lineDiscount.amount,
        invoiceDiscountAmount: new Prisma.Decimal(0),
        landedCostAmount: new Prisma.Decimal(0),
        nonDeductibleTax: raw.nonDeductibleTax === true,
        nonDeductibleTaxAmount: new Prisma.Decimal(0),
        inventoryCostTotal: lineDiscount.net,
        costCenterId,
        storageLocationId: raw.storageLocationId ?? null,
        batchNumber: raw.batchNumber?.trim() || null,
        batchProductionDate: raw.batchProductionDate ?? null,
        batchExpiryDate: raw.batchExpiryDate ?? null,
        unitName: resolved.snapshot.unitName,
        unitFactor: resolved.snapshot.unitFactor,
        unitQuantity: resolved.snapshot.unitQuantity,
      });
    }

    let allocation: ReturnType<typeof allocateDocumentDiscount>;
    try {
      allocation = allocateDocumentDiscount(
        prepared.map((line) => line.lineTotal),
        documentDiscount,
      );
    } catch (error) {
      throw this.discountFailure(error, 'Invoice');
    }

    const grossTotal = prepared.reduce(
      (sum, line) => sum.plus(line.grossLineTotal),
      new Prisma.Decimal(0),
    );
    const lineDiscountTotal = prepared.reduce(
      (sum, line) => sum.plus(line.discountAmount),
      new Prisma.Decimal(0),
    );
    try {
      assertDiscountLimit(
        effectiveDiscountPercent(
          grossTotal,
          lineDiscountTotal.plus(allocation.discount.amount),
        ),
        new Prisma.Decimal(orderUnits ? '100' : settings.maxDiscountPercent),
        'Document',
      );
    } catch (error) {
      throw this.discountFailure(error, 'Invoice');
    }

    // The landed cost is spread over what the goods now cost after discounts:
    // freight does not become cheaper because the supplier gave a discount, it
    // is simply allocated over a smaller base.
    const discounted = prepared.map((line, index) => ({
      ...line,
      invoiceDiscountAmount: allocation.shares[index],
      lineTotal: line.lineTotal.minus(allocation.shares[index]),
    }));

    let allocated: string[];
    let allocatedTax: string[];
    try {
      const weights = discounted.map((line) => line.lineTotal.toFixed(MONEY_SCALE));
      allocated = allocateLandedCostAmounts(weights, landedCostAmount.toFixed(MONEY_SCALE));
      allocatedTax = allocateLandedCostAmounts(weights, landedCostTax.toFixed(MONEY_SCALE));
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException({
        code: 'LANDED_ALLOCATION_FAILED',
        message: error instanceof Error ? error.message : 'Landed costs could not be allocated',
      });
    }

    const lines = discounted.map((line, index) => {
      const lineLandedCost = new Prisma.Decimal(allocated[index]);
      // Tax the company may not claim back becomes part of the goods' cost, so
      // the line carries both the tax and the higher inventory value.
      const tax = lineTaxAndCost({
        lineTotal: line.lineTotal,
        landedCostAmount: lineLandedCost,
        taxRate: line.taxRate,
        allocatedTax: allocatedTax[index],
        nonDeductibleTax: line.nonDeductibleTax,
      });
      return {
        ...line,
        taxAmount: tax.taxAmount,
        nonDeductibleTaxAmount: tax.nonDeductibleTaxAmount,
        landedCostAmount: lineLandedCost,
        inventoryCostTotal: tax.inventoryCostTotal,
      };
    });
    return { lines, documentDiscount: allocation.discount, lineDiscountTotal };
  }

  private lineDiscount(
    base: Prisma.Decimal,
    raw: PurchaseInvoiceLineDto,
    index: number,
    maximum: Prisma.Decimal,
  ): ResolvedDiscount {
    try {
      const resolved = resolveDiscount(base, {
        type: raw.discountType,
        percent: raw.discountPercent,
        amount: raw.discountAmount,
      });
      assertDiscountLimit(resolved.percent, maximum, `Line ${index + 1}`);
      return resolved;
    } catch (error) {
      throw this.discountFailure(error, `Line ${index + 1}`);
    }
  }

  /// A refused discount keeps its reviewed code and values; anything else is
  /// reported with the place it happened.
  private discountFailure(error: unknown, subject: string): Error {
    if (error instanceof DiscountError) return error;
    return new BadRequestException({ code: 'DISCOUNT_NOT_APPLIED', message: this.discountMessage(error, subject) });
  }

  private discountMessage(error: unknown, subject: string): string {
    if (error instanceof DiscountError) return `${subject}: ${error.message}`;
    if (error instanceof Error) return `${subject}: ${error.message}`;
    return `${subject}: the discount could not be applied`;
  }

  private positive(value: string, field: string): Prisma.Decimal {
    const d = this.decimal(value, field);
    if (d.lessThanOrEqualTo(0)) {
      throw new BadRequestException({ code: 'FIELD_POSITIVE', message: `${field} must be greater than zero`, field });
    }
    return d;
  }

  private nonNegative(value: string, field: string): Prisma.Decimal {
    const d = this.decimal(value, field);
    if (d.isNegative()) throw new BadRequestException({ code: 'FIELD_NOT_NEGATIVE', message: `${field} cannot be negative`, field });
    return d;
  }

  private rate(value: string, field: string): Prisma.Decimal {
    const d = this.decimal(value, field, RATE_SCALE);
    if (d.isNegative() || d.greaterThan(100)) {
      throw new BadRequestException({ code: 'PURCHASE_PERCENT_RANGE', message: `${field} must be between 0 and 100` });
    }
    return d;
  }

  private decimal(value: string, field: string, scale = MONEY_SCALE): Prisma.Decimal {
    try {
      return new Prisma.Decimal(value).toDecimalPlaces(scale);
    } catch {
      throw new BadRequestException({ code: 'PURCHASE_NUMBER_INVALID', message: `${field} is not a valid number: ${value}` });
    }
  }

  private toLandedCostCharges(value: Prisma.JsonValue): Array<{ description: string; amount: string; taxRate?: string }> {
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry) => {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return [];
      const row = entry as Prisma.JsonObject;
      if (typeof row.description !== 'string') return [];
      if (typeof row.amount !== 'string' && typeof row.amount !== 'number') return [];
      try {
        return [{
          description: row.description,
          amount: new Prisma.Decimal(String(row.amount)).toFixed(MONEY_SCALE),
          ...(typeof row.taxRate === 'string' ? { taxRate: row.taxRate } : {}),
        }];
      } catch {
        return [];
      }
    });
  }

  private async withReturns<T extends { id: string }>(companyId: string, items: T[], mayReadCost: boolean) {
    const returned = await postedReturnTotals(this.prisma as never, 'purchases', companyId, items.map((i) => i.id));
    return items.map((i) => this.toSummary(i as never, mayReadCost, returned.get(i.id)));
  }

  /// Which box this bill settles out of, or null when it is on credit.
  ///
  /// The company's default box is read only when the form asked to settle in
  /// cash, so an ordinary bill never touches the settings row.
  private async resolveCash(
    client: Pick<Prisma.TransactionClient, 'cashAccount'>,
    companyId: string,
    dto: { isCash?: boolean | null; cashAccountId?: string | null },
  ): Promise<CashSettlementAccount | null> {
    if (dto.isCash !== true && !dto.cashAccountId) return null;
    const fallback = dto.cashAccountId
      ? null
      : (await this.settings.get(companyId, client as never)).defaultCashAccountId;
    return resolveInvoiceCashAccount(client, companyId, dto, fallback);
  }

  private toSummary(invoice: {
    id: string;
    branchId: string;
    invoiceNumber: string;
    supplierReference: string | null;
    invoiceDate: Date;
    dueDate: Date | null;
    status: InvoiceStatus;
    currency: string;
    discountType?: string | null;
    discountPercent?: Prisma.Decimal;
    discountAmount?: Prisma.Decimal;
    lineDiscountTotal?: Prisma.Decimal;
    subTotal: Prisma.Decimal;
    taxAmount: Prisma.Decimal;
    totalAmount: Prisma.Decimal;
    landedCostAmount: Prisma.Decimal;
    landedCostCharges: Prisma.JsonValue;
    paidAmount: Prisma.Decimal;
    cashAccountId?: string | null;
    createdAt: Date;
    supplier?: { id?: string; code: string; nameEn: string; nameAr: string };
  }, mayReadCost = true, returned: Prisma.Decimal = new Prisma.Decimal(0)) {
    return {
      id: invoice.id,
      branchId: invoice.branchId,
      invoiceNumber: invoice.invoiceNumber,
      supplierReference: invoice.supplierReference,
      invoiceDate: invoice.invoiceDate.toISOString().slice(0, 10),
      dueDate: invoice.dueDate?.toISOString().slice(0, 10) ?? null,
      status: invoice.status.toLowerCase(),
      currency: invoice.currency,
      supplier: invoice.supplier,
      discountType: invoice.discountType ?? null,
      discountPercent: (invoice.discountPercent ?? new Prisma.Decimal(0)).toFixed(RATE_SCALE),
      discountAmount: (invoice.discountAmount ?? new Prisma.Decimal(0)).toFixed(MONEY_SCALE),
      lineDiscountTotal: (invoice.lineDiscountTotal ?? new Prisma.Decimal(0)).toFixed(MONEY_SCALE),
      subTotal: invoice.subTotal.toFixed(MONEY_SCALE),
      taxAmount: invoice.taxAmount.toFixed(MONEY_SCALE),
      totalAmount: invoice.totalAmount.toFixed(MONEY_SCALE),
      landedCostAmount: mayReadCost ? invoice.landedCostAmount.toFixed(MONEY_SCALE) : null,
      landedCostCharges: mayReadCost ? this.toLandedCostCharges(invoice.landedCostCharges) : null,
      paidAmount: invoice.paidAmount.toFixed(MONEY_SCALE),
      /// The bill was paid out of a box or bank as it was entered, so its own
      /// entry carries the settlement and nothing is still owed on it.
      isCash: Boolean(invoice.cashAccountId),
      returnedAmount: returned.toFixed(MONEY_SCALE),
      // What is still owed: the total less what was paid and less what posted returns took off.
      // A reversed or cancelled document owes nothing.
      balanceDue: ['REVERSED', 'CANCELLED'].includes(String(invoice.status))
        ? new Prisma.Decimal(0).toFixed(MONEY_SCALE)
        : Prisma.Decimal.max(invoice.totalAmount.minus(invoice.paidAmount).minus(returned), new Prisma.Decimal(0)).toFixed(MONEY_SCALE),
      createdAt: invoice.createdAt.toISOString(),
    };
  }
}

/// A purchase invoice records goods already received. One day of slack keeps a
/// user ahead of the server's clock (Cairo is ahead of UTC) from being refused.
function assertInvoiceDateNotFuture(value: string): void {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return;
  const limit = new Date();
  limit.setUTCHours(0, 0, 0, 0);
  limit.setUTCDate(limit.getUTCDate() + 1);
  if (date > limit) {
    throw new BadRequestException({ code: 'PURCHASE_INVOICE_DATE_FUTURE', message: 'The invoice date cannot be in the future' });
  }
}
