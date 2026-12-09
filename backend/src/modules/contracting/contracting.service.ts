import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AccountMapService } from '../accounting/account-map.service';
import { ContractingGate } from './contracting.gate';

/** «أعمال تحت التنفيذ»: the account a station's cost sits in until it is invoiced. */
export const WIP_ACCOUNT_NAME_AR = 'أعمال تحت التنفيذ';
export const WIP_ACCOUNT_NAME_EN = 'Work in progress - contracting';
export const NO_ISSUES_NOTE_AR = 'مفيش صرف مسجّل على العقد';

const MONEY_SCALE = 4;
const n4 = (value: Prisma.Decimal | string | number) => new Prisma.Decimal(value).toDecimalPlaces(MONEY_SCALE);
const money = (value: Prisma.Decimal | null | undefined) => (value ?? new Prisma.Decimal(0)).toFixed(2);

export interface ContractRow {
  id: string;
  code: string;
  titleAr: string;
  customerId: string;
  costCenterId: string | null;
  status: string;
  contractValue: Prisma.Decimal;
}

export interface VoucherFigures {
  issuedCost: Prisma.Decimal;
  returnedCost: Prisma.Decimal;
  wipBalance: Prisma.Decimal;
  issueDocuments: number;
}

export interface InvoiceFigures {
  invoicedNet: Prisma.Decimal;
  invoicedTax: Prisma.Decimal;
  invoicedTotal: Prisma.Decimal;
  closedCost: Prisma.Decimal;
  invoiceCount: number;
  returnedNet: Prisma.Decimal;
  returnedTax: Prisma.Decimal;
  returnedTotal: Prisma.Decimal;
  returnedCost: Prisma.Decimal;
}

export interface ContractFigures {
  /** Value of what was issued to the station, from the vouchers' own postings. */
  issuedCost: Prisma.Decimal;
  /** Value of what came back from the station. */
  returnedCost: Prisma.Decimal;
  /** What stands in work in progress: issued - returned - closed onto invoices. */
  openWip: Prisma.Decimal;
  closedCost: Prisma.Decimal;
  invoicedNet: Prisma.Decimal;
  invoicedTax: Prisma.Decimal;
  invoicedTotal: Prisma.Decimal;
  invoiceCount: number;
  issueDocuments: number;
}

/**
 * The contracting add-on's own bookkeeping: whether it is on, which account it
 * posts to, which vouchers belong to which contract, and the figures the
 * contract screen and «ربح المحطة» show.
 *
 * It reads the program's tables and never writes to them, except for the one
 * thing the add-on owns: a cost centre for a contract that has none, so that
 * every figure of a station can be read per contract.
 */
@Injectable()
export class ContractingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly gate: ContractingGate,
    private readonly accounts: AccountMapService,
  ) {}

  /** The cost centre this contract's figures are read by. */
  async costCenterOf(companyId: string, userId: string, contractId: string): Promise<string> {
    const contract = await this.contractRow(this.prisma, companyId, contractId);
    if (contract.costCenterId) return contract.costCenterId;
    return this.prisma.$transaction((tx) => this.attachCostCenter(tx, companyId, userId, contract));
  }

  /** One cost centre per contract, so every figure of a station reads per contract. */
  private async attachCostCenter(
    tx: Prisma.TransactionClient,
    companyId: string,
    userId: string,
    contract: ContractRow,
  ): Promise<string> {
    const taken = await tx.costCenter.findFirst({
      where: { companyId, code: contract.code },
      select: { id: true },
    });
    if (taken) {
      await tx.$executeRaw(Prisma.sql`
        UPDATE contracts SET "costCenterId" = ${taken.id}::uuid, "updatedAt" = now()
         WHERE id = ${contract.id}::uuid AND "companyId" = ${companyId}::uuid`);
      return taken.id;
    }
    const created = await tx.costCenter.create({
      data: {
        companyId,
        code: contract.code,
        nameAr: contract.titleAr,
        nameEn: contract.code,
        createdBy: userId,
        updatedBy: userId,
      },
      select: { id: true },
    });
    await tx.$executeRaw(Prisma.sql`
      UPDATE contracts SET "costCenterId" = ${created.id}::uuid, "updatedAt" = now()
       WHERE id = ${contract.id}::uuid AND "companyId" = ${companyId}::uuid`);
    return created.id;
  }

  async contractRow(
    client: Pick<Prisma.TransactionClient, '$queryRaw'>,
    companyId: string,
    contractId: string,
  ): Promise<ContractRow> {
    const rows = await client.$queryRaw<ContractRow[]>(Prisma.sql`
      SELECT id, code, "titleAr", "customerId", "costCenterId", status, "contractValue"
        FROM contracts WHERE id = ${contractId}::uuid AND "companyId" = ${companyId}::uuid`);
    if (!rows[0]) throw new NotFoundException({ code: 'CONTRACT_NOT_FOUND', message: 'Contract not found' });
    return rows[0];
  }

  // ── the link from a voucher to a contract ──────────────────────────────

  /**
   * Records that a stock voucher belongs to a contract.
   *
   * Only a draft issue or receipt voucher can be linked: a posted document has
   * already decided where its counterpart went, and a link added afterwards
   * would describe an entry that does not exist.
   */
  async link(companyId: string, userId: string, stockDocumentId: string, contractId: string) {
    await this.gate.require(companyId);
    const rows = await this.prisma.$queryRaw<{ id: string; kind: string; voucherKind: string | null; status: string; documentNumber: string }[]>(Prisma.sql`
      SELECT id, kind, "voucherKind", status, "documentNumber" FROM stock_documents
       WHERE id = ${stockDocumentId}::uuid AND "companyId" = ${companyId}::uuid AND "deletedAt" IS NULL`);
    const document = rows[0];
    if (!document) throw new NotFoundException({ code: 'STOCK_DOCUMENT_NOT_FOUND', message: 'Stock document not found' });
    if (!document.voucherKind || !['ISSUE', 'RECEIPT'].includes(document.voucherKind)) {
      throw new BadRequestException({
        code: 'CONTRACTING_LINK_NOT_VOUCHER',
        message: 'العقد بيتربط بـ«إذن صرف» أو «إذن إضافة» بس. الإصلاح: اربط العقد من شاشة الإذن نفسه.',
      });
    }
    if (document.status !== 'DRAFT') {
      throw new BadRequestException({
        code: 'CONTRACTING_LINK_POSTED',
        message: `الإذن ${document.documentNumber} اترحّل خلاص، ومش ممكن يتغيّر عقده بعد الترحيل. الإصلاح: اربط العقد على إذن لسه مسودة.`,
      });
    }
    await this.contractRow(this.prisma, companyId, contractId);
    await this.costCenterOf(companyId, userId, contractId);
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO "contracting_stock_links" ("stockDocumentId", "companyId", "contractId", "createdBy")
      VALUES (${stockDocumentId}::uuid, ${companyId}::uuid, ${contractId}::uuid, ${userId}::uuid)
      ON CONFLICT ("stockDocumentId") DO UPDATE
         SET "contractId" = ${contractId}::uuid, "createdBy" = ${userId}::uuid, "createdAt" = now()`);
    await this.audit.record({
      companyId,
      userId,
      action: 'CONTRACTING_LINK',
      entity: 'contracting_stock_links',
      entityId: stockDocumentId,
      after: { contractId, documentNumber: document.documentNumber },
    });
    return { stockDocumentId, contractId };
  }

  async unlink(companyId: string, userId: string, stockDocumentId: string) {
    await this.gate.require(companyId);
    const deleted = await this.prisma.$executeRaw(Prisma.sql`
      DELETE FROM "contracting_stock_links"
       WHERE "stockDocumentId" = ${stockDocumentId}::uuid AND "companyId" = ${companyId}::uuid`);
    if (deleted > 0) {
      await this.audit.record({
        companyId,
        userId,
        action: 'CONTRACTING_UNLINK',
        entity: 'contracting_stock_links',
        entityId: stockDocumentId,
      });
    }
    return { stockDocumentId, contractId: null };
  }

  /** The contract a voucher is linked to, for the voucher screen. */
  async linkOf(companyId: string, stockDocumentId: string) {
    await this.gate.require(companyId);
    const rows = await this.prisma.$queryRaw<{ contractId: string; code: string; titleAr: string }[]>(Prisma.sql`
      SELECT k."contractId", c.code, c."titleAr"
        FROM "contracting_stock_links" k JOIN contracts c ON c.id = k."contractId"
       WHERE k."stockDocumentId" = ${stockDocumentId}::uuid AND k."companyId" = ${companyId}::uuid`);
    return { contract: rows[0] ?? null };
  }

  /** Contracts that can still take a voucher or an invoice. */
  async openContracts(companyId: string) {
    await this.gate.require(companyId);
    const rows = await this.prisma.$queryRaw<{ id: string; code: string; titleAr: string; customerId: string }[]>(Prisma.sql`
      SELECT id, code, "titleAr", "customerId" FROM contracts
       WHERE "companyId" = ${companyId}::uuid AND status = 'OPEN'
       ORDER BY code`);
    return { items: rows };
  }

  // ── figures ────────────────────────────────────────────────────────────

  /**
   * What the vouchers of these contracts put into work in progress, what came
   * back, and what is still standing.
   *
   * The figures are read from the ledger lines the vouchers themselves posted,
   * not recomputed from quantities and prices: the ledger is what the books
   * say, and a reversal is already netted out there.
   */
  private async voucherFigures(
    client: Pick<Prisma.TransactionClient, '$queryRaw'>,
    companyId: string,
    wipAccountId: string,
    contractId?: string,
  ): Promise<Map<string, VoucherFigures>> {
    const scope = contractId ? Prisma.sql`AND k."contractId" = ${contractId}::uuid` : Prisma.empty;
    const rows = await client.$queryRaw<{
      contractId: string;
      issuedCost: Prisma.Decimal;
      returnedCost: Prisma.Decimal;
      wipBalance: Prisma.Decimal;
      issueDocuments: bigint;
    }[]>(Prisma.sql`
      SELECT k."contractId",
             COALESCE(SUM(l.debit - l.credit) FILTER (WHERE d."voucherKind" = 'ISSUE'), 0) AS "issuedCost",
             COALESCE(SUM(l.credit - l.debit) FILTER (WHERE d."voucherKind" = 'RECEIPT'), 0) AS "returnedCost",
             COALESCE(SUM(l.debit - l.credit), 0) AS "wipBalance",
             COUNT(DISTINCT d.id) FILTER (WHERE d."voucherKind" = 'ISSUE') AS "issueDocuments"
        FROM "contracting_stock_links" k
        JOIN stock_documents d ON d.id = k."stockDocumentId" AND d."companyId" = k."companyId"
        LEFT JOIN journal_entries e ON e."sourceType" = 'STOCK_DOCUMENT' AND e."sourceId" = d.id
                                   AND e."companyId" = k."companyId" AND e.status = 'POSTED'
        LEFT JOIN journal_lines l ON l."journalEntryId" = e.id AND l."accountId" = ${wipAccountId}::uuid
       WHERE k."companyId" = ${companyId}::uuid ${scope}
       GROUP BY k."contractId"`);
    const map = new Map<string, VoucherFigures>();
    for (const row of rows) {
      map.set(row.contractId, {
        issuedCost: n4(row.issuedCost),
        returnedCost: n4(row.returnedCost),
        wipBalance: n4(row.wipBalance),
        issueDocuments: Number(row.issueDocuments),
      });
    }
    return map;
  }

  /**
   * What the posted invoices of these contracts closed onto their own cost, and
   * what came back off them.
   *
   * Both sides are read gross here and netted in `figuresOf`: the accountant's
   * two cost columns are «المصروف على العقد» (issued less what came back) and
   * «المحمّل على الفواتير» (closed less what a return gave back), and sales and
   * margin are read on the same net basis.
   */
  private async invoiceFigures(
    client: Pick<Prisma.TransactionClient, '$queryRaw'>,
    companyId: string,
    contractId?: string,
  ): Promise<Map<string, InvoiceFigures>> {
    const scope = contractId ? Prisma.sql`AND "contractId" = ${contractId}::uuid` : Prisma.empty;
    const rows = await client.$queryRaw<{
      contractId: string;
      invoicedNet: Prisma.Decimal;
      invoicedTax: Prisma.Decimal;
      invoicedTotal: Prisma.Decimal;
      closedCost: Prisma.Decimal;
      invoiceCount: bigint;
    }[]>(Prisma.sql`
      SELECT "contractId",
             COALESCE(SUM("subTotal"), 0) AS "invoicedNet",
             COALESCE(SUM("taxAmount"), 0) AS "invoicedTax",
             COALESCE(SUM("totalAmount"), 0) AS "invoicedTotal",
             COALESCE(SUM("wipClosed"), 0) AS "closedCost",
             COUNT(*) AS "invoiceCount"
        FROM "contracting_invoices"
       WHERE "companyId" = ${companyId}::uuid AND status = 'POSTED' ${scope}
       GROUP BY "contractId"`);
    const returnScope = contractId ? Prisma.sql`AND i."contractId" = ${contractId}::uuid` : Prisma.empty;
    const returns = await client.$queryRaw<{
      contractId: string;
      returnedNet: Prisma.Decimal;
      returnedTax: Prisma.Decimal;
      returnedTotal: Prisma.Decimal;
      returnedCost: Prisma.Decimal;
    }[]>(Prisma.sql`
      SELECT i."contractId",
             COALESCE(SUM(r.net), 0) AS "returnedNet",
             COALESCE(SUM(r.tax), 0) AS "returnedTax",
             COALESCE(SUM(r.total), 0) AS "returnedTotal",
             COALESCE(SUM(r.cost), 0) AS "returnedCost"
        FROM "contracting_invoice_returns" r
        JOIN "contracting_invoices" i ON i.id = r."invoiceId" AND i."companyId" = r."companyId"
       WHERE r."companyId" = ${companyId}::uuid ${returnScope}
       GROUP BY i."contractId"`);
    const returned = new Map(returns.map((row) => [row.contractId, row]));
    const map = new Map<string, InvoiceFigures>();
    for (const row of rows) {
      const back = returned.get(row.contractId);
      map.set(row.contractId, {
        invoicedNet: n4(row.invoicedNet),
        invoicedTax: n4(row.invoicedTax),
        invoicedTotal: n4(row.invoicedTotal),
        closedCost: n4(row.closedCost),
        invoiceCount: Number(row.invoiceCount),
        returnedNet: n4(back?.returnedNet ?? 0),
        returnedTax: n4(back?.returnedTax ?? 0),
        returnedTotal: n4(back?.returnedTotal ?? 0),
        returnedCost: n4(back?.returnedCost ?? 0),
      });
    }
    return map;
  }

  private figuresOf(voucher: VoucherFigures | undefined, invoice: InvoiceFigures | undefined): ContractFigures {
    const zero = new Prisma.Decimal(0);
    const issuedCost = voucher?.issuedCost ?? zero;
    const returnedCost = voucher?.returnedCost ?? zero;
    const wipBalance = voucher?.wipBalance ?? zero;
    const grossClosed = invoice?.closedCost ?? zero;
    const closedBack = invoice?.returnedCost ?? zero;
    return {
      issuedCost,
      returnedCost,
      // What the invoices closed, less what a return gave back to the station.
      closedCost: n4(grossClosed.minus(closedBack)),
      // Issued less returned, less what the invoices still hold.
      openWip: n4(wipBalance.minus(grossClosed).plus(closedBack)),
      invoicedNet: n4((invoice?.invoicedNet ?? zero).minus(invoice?.returnedNet ?? zero)),
      invoicedTax: n4((invoice?.invoicedTax ?? zero).minus(invoice?.returnedTax ?? zero)),
      invoicedTotal: n4((invoice?.invoicedTotal ?? zero).minus(invoice?.returnedTotal ?? zero)),
      invoiceCount: invoice?.invoiceCount ?? 0,
      issueDocuments: voucher?.issueDocuments ?? 0,
    };
  }

  /**
   * What still stands in work in progress for one contract, inside the
   * caller's transaction: what the vouchers put in, less what came back, less
   * what the posted invoices already took onto their own cost.
   */
  async standingWip(
    client: Pick<Prisma.TransactionClient, '$queryRaw'>,
    companyId: string,
    contractId: string,
    wipAccountId: string,
  ): Promise<Prisma.Decimal> {
    const vouchers = await this.voucherFigures(client, companyId, wipAccountId, contractId);
    const invoices = await this.invoiceFigures(client, companyId, contractId);
    return this.figuresOf(vouchers.get(contractId), invoices.get(contractId)).openWip;
  }

  /** The margin of a contract, with the note that stops a zero cost reading as profit. */
  private marginOf(figures: ContractFigures) {
    const cost = n4(figures.issuedCost.minus(figures.returnedCost));
    const noIssues = figures.issueDocuments === 0;
    const margin = noIssues ? null : n4(figures.invoicedNet.minus(cost));
    const marginPercent =
      margin === null || figures.invoicedNet.isZero()
        ? null
        : Number(margin.div(figures.invoicedNet).mul(100).toDecimalPlaces(2));
    return {
      cost: money(cost),
      margin: margin === null ? null : money(margin),
      marginPercent,
      note: noIssues ? NO_ISSUES_NOTE_AR : null,
    };
  }

  // ── the contract screen's add-on tab ───────────────────────────────────

  /**
   * Every contract with what the add-on knows about it, for the tab the
   * contracts screen shows when the add-on is on.
   */
  async overview(companyId: string) {
    const state = await this.gate.require(companyId);
    if (!state.wipAccountId) return { items: [], wipAccountCode: null };
    const contracts = await this.prisma.$queryRaw<{
      id: string; code: string; titleAr: string; customerId: string; customerName: string | null; status: string;
    }[]>(Prisma.sql`
      SELECT c.id, c.code, c."titleAr", c."customerId", cu."nameAr" AS "customerName", c.status
        FROM contracts c LEFT JOIN customers cu ON cu.id = c."customerId"
       WHERE c."companyId" = ${companyId}::uuid
       ORDER BY c.status, c.code`);
    const vouchers = await this.voucherFigures(this.prisma, companyId, state.wipAccountId);
    const invoices = await this.invoiceFigures(this.prisma, companyId);
    const items = contracts.map((contract) => {
      const figures = this.figuresOf(vouchers.get(contract.id), invoices.get(contract.id));
      return {
        id: contract.id,
        code: contract.code,
        titleAr: contract.titleAr,
        customerId: contract.customerId,
        customerName: contract.customerName,
        status: contract.status,
        issuedCost: money(figures.issuedCost),
        returnedCost: money(figures.returnedCost),
        openWip: money(figures.openWip),
        closedCost: money(figures.closedCost),
        invoicedNet: money(figures.invoicedNet),
        invoicedTax: money(figures.invoicedTax),
        invoicedTotal: money(figures.invoicedTotal),
        invoiceCount: figures.invoiceCount,
        issueDocuments: figures.issueDocuments,
        ...this.marginOf(figures),
      };
    });
    return { items, wipAccountCode: await this.wipCode(companyId, state.wipAccountId) };
  }

  private async wipCode(companyId: string, wipAccountId: string): Promise<string | null> {
    const account = await this.prisma.account.findFirst({ where: { id: wipAccountId, companyId }, select: { code: true } });
    return account?.code ?? null;
  }

  /**
   * One contract: its figures, its invoices, and the vouchers that make up its
   * cost, so every number in «ربح المحطة» can be opened down to the document
   * that produced it.
   */
  async detail(companyId: string, contractId: string) {
    const state = await this.gate.require(companyId);
    if (!state.wipAccountId) throw new BadRequestException({ code: 'CONTRACTING_ADDON_OFF', message: 'إضافة المقاولات مقفولة للشركة دي.' });
    const contract = await this.contractRow(this.prisma, companyId, contractId);
    const vouchers = await this.voucherFigures(this.prisma, companyId, state.wipAccountId, contractId);
    const invoices = await this.invoiceFigures(this.prisma, companyId, contractId);
    const figures = this.figuresOf(vouchers.get(contractId), invoices.get(contractId));

    const documents = await this.prisma.$queryRaw<{
      id: string; documentNumber: string; documentDate: Date; voucherKind: string; status: string;
      wipAmount: Prisma.Decimal; lineCount: bigint;
    }[]>(Prisma.sql`
      SELECT d.id, d."documentNumber", d."documentDate", d."voucherKind", d.status,
             COALESCE(SUM(l.debit - l.credit), 0) AS "wipAmount",
             (SELECT COUNT(*) FROM stock_document_lines dl WHERE dl."documentId" = d.id) AS "lineCount"
        FROM "contracting_stock_links" k
        JOIN stock_documents d ON d.id = k."stockDocumentId" AND d."companyId" = k."companyId"
        LEFT JOIN journal_entries e ON e."sourceType" = 'STOCK_DOCUMENT' AND e."sourceId" = d.id
                                   AND e."companyId" = k."companyId" AND e.status = 'POSTED'
        LEFT JOIN journal_lines l ON l."journalEntryId" = e.id AND l."accountId" = ${state.wipAccountId}::uuid
       WHERE k."companyId" = ${companyId}::uuid AND k."contractId" = ${contractId}::uuid
       GROUP BY d.id
       ORDER BY d."documentDate", d."documentNumber"`);

    const invoiceRows = await this.prisma.$queryRaw<{
      id: string; invoiceNumber: string; invoiceDate: Date; pricingMode: string; subTotal: Prisma.Decimal;
      taxAmount: Prisma.Decimal; totalAmount: Prisma.Decimal; wipClosed: Prisma.Decimal; status: string;
    }[]>(Prisma.sql`
      SELECT id, "invoiceNumber", "invoiceDate", "pricingMode", "subTotal", "taxAmount", "totalAmount", "wipClosed", status
        FROM "contracting_invoices"
       WHERE "companyId" = ${companyId}::uuid AND "contractId" = ${contractId}::uuid
       ORDER BY "invoiceDate", "invoiceNumber"`);

    return {
      contract: { id: contract.id, code: contract.code, titleAr: contract.titleAr, customerId: contract.customerId, status: contract.status },
      figures: {
        issuedCost: money(figures.issuedCost),
        returnedCost: money(figures.returnedCost),
        openWip: money(figures.openWip),
        closedCost: money(figures.closedCost),
        invoicedNet: money(figures.invoicedNet),
        invoicedTax: money(figures.invoicedTax),
        invoicedTotal: money(figures.invoicedTotal),
        invoiceCount: figures.invoiceCount,
        issueDocuments: figures.issueDocuments,
        ...this.marginOf(figures),
      },
      vouchers: documents.map((row) => ({
        id: row.id,
        documentNumber: row.documentNumber,
        documentDate: row.documentDate.toISOString().slice(0, 10),
        voucherKind: row.voucherKind,
        status: row.status,
        wipAmount: money(n4(row.wipAmount)),
        lineCount: Number(row.lineCount),
      })),
      invoices: invoiceRows.map((row) => ({
        id: row.id,
        invoiceNumber: row.invoiceNumber,
        invoiceDate: row.invoiceDate.toISOString().slice(0, 10),
        pricingMode: row.pricingMode,
        subTotal: money(row.subTotal),
        taxAmount: money(row.taxAmount),
        totalAmount: money(row.totalAmount),
        wipClosed: money(row.wipClosed),
        status: row.status,
      })),
    };
  }

  /** «ربح المحطة»: every contract with its margin, drillable to its documents. */
  async marginReport(companyId: string) {
    const overview = await this.overview(companyId);
    return {
      wipAccountCode: overview.wipAccountCode,
      items: overview.items
        .filter((row) => row.invoiceCount > 0 || row.issueDocuments > 0)
        .map((row) => ({
          contractId: row.id,
          code: row.code,
          titleAr: row.titleAr,
          customerName: row.customerName,
          invoicedNet: row.invoicedNet,
          // The two cost columns the accountant asked for: what was spent on
          // the contract, and what the invoices have actually been charged.
          issuedCost: row.issuedCost,
          returnedCost: row.returnedCost,
          closedCost: row.closedCost,
          cost: row.cost,
          margin: row.margin,
          marginPercent: row.marginPercent,
          note: row.note,
          openWip: row.openWip,
          invoiceCount: row.invoiceCount,
        })),
    };
  }
}
