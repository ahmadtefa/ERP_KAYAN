import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { Prisma } from '@prisma/client';

import { ContractingInvoicesService } from './contracting-invoices.service';
import { ContractingService } from './contracting.service';

/**
 * The whole contracting loop against a real PostgreSQL engine.
 *
 * The project's own migrations run on PGlite (PostgreSQL compiled to WASM), the
 * add-on's own SQL runs against real tables, and the production service classes
 * run unmodified: a station is issued material, an invoice closes the standing
 * work in progress, a return gives its cost share back, and the next invoice
 * closes it again. What is stubbed is the add-on's four edges: the switch that
 * names the «أعمال تحت التنفيذ» account, the account map, the document numbers,
 * and the posting service, which here writes the very journal entry rows the
 * real one would so the figures are read back from the ledger, not from memory.
 */
const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const CUSTOMER = '44444444-4444-4444-8444-444444444444';
const CONTRACT = '55555555-5555-4555-8555-555555555555';
const COST_CENTER = '66666666-6666-4666-8666-666666666666';
const ITEM = '77777777-7777-4777-8777-777777777777';
const WIP = '88888888-8888-4888-8888-888888888888';
const AR = '88888888-8888-4888-8888-888888888881';
const REVENUE = '88888888-8888-4888-8888-888888888882';
const VAT = '88888888-8888-4888-8888-888888888883';
const COGS = '88888888-8888-4888-8888-888888888884';
const SALES_RETURNS = '88888888-8888-4888-8888-888888888885';
const INVENTORY = '88888888-8888-4888-8888-888888888886';

const D = (value: string | number) => new Prisma.Decimal(value);

function adapter(db: PGlite) {
  const run = async (sql: Prisma.Sql) => {
    let text = '';
    sql.strings.forEach((part, index) => {
      text += part;
      if (index < sql.values.length) text += `$${index + 1}`;
    });
    const result = await db.query(text, sql.values as unknown[]);
    // PGlite hands numerics back as strings; Prisma hands back Decimal. The
    // services are written against the Prisma shape, so the adapter restores it.
    const types = (result.fields ?? []).map((field) => field.dataTypeID);
    return result.rows.map((row: Record<string, unknown>) => {
      const shaped: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(row)) {
        const type = types[Object.keys(row).indexOf(key)];
        if (type === 1700 && value !== null) shaped[key] = new Prisma.Decimal(String(value));
        else if ((type === 20 || type === 23) && value !== null) shaped[key] = Number(value);
        else shaped[key] = value;
      }
      return shaped;
    });
  };
  const client: Record<string, unknown> = {
    $queryRaw: run,
    $executeRaw: run,
    $transaction: async (work: (tx: unknown) => unknown) => work(client),
    account: {
      findFirst: async ({ where }: { where: { id: string; companyId: string } }) => {
        const rows = await db.query<{ code: string }>('SELECT code FROM accounts WHERE id = $1 AND "companyId" = $2', [where.id, where.companyId]);
        return rows.rows[0] ?? null;
      },
    },
    costCenter: {
      findFirst: async ({ where }: { where: { companyId: string; code: string } }) => {
        const rows = await db.query<{ id: string }>('SELECT id FROM cost_centers WHERE "companyId" = $1 AND code = $2', [where.companyId, where.code]);
        return rows.rows[0] ?? null;
      },
      create: async ({ data }: { data: { companyId: string; code: string; nameAr: string; nameEn: string } }) => {
        const id = randomUUID();
        await db.query(
          `INSERT INTO cost_centers (id, "companyId", code, "nameEn", "nameAr", "updatedAt") VALUES ($1,$2,$3,$4,$5,now())`,
          [id, data.companyId, data.code, data.nameEn, data.nameAr],
        );
        return { id };
      },
    },
    item: {
      findMany: async ({ where }: { where: { companyId: string; id: { in: string[] } } }) => {
        const rows = await db.query<{ id: string; nameAr: string; unit: string | null }>(
          'SELECT id, "nameAr", unit FROM items WHERE "companyId" = $1 AND id = ANY($2::uuid[])',
          [where.companyId, where.id.in],
        );
        return rows.rows;
      },
    },
  };
  return client as never;
}

jest.setTimeout(300_000);

describe('the contracting loop on a real database', () => {
  let db: PGlite;
  let contracting: ContractingService;
  let invoices: ContractingInvoicesService;
  let sequence = 0;

  const posting = {
    post: async (tx: { $executeRaw: (sql: Prisma.Sql) => Promise<unknown> }, request: {
      companyId: string; branchId: string; userId: string; entryDate: Date; description: string;
      sourceType: string; sourceId: string; sourceNumber: string;
      lines: { accountId: string; debit?: Prisma.Decimal; credit?: Prisma.Decimal; description?: string; costCenterId?: string }[];
    }) => {
      const id = randomUUID();
      const debit = request.lines.reduce((sum, line) => sum.plus(line.debit ?? 0), D(0));
      const credit = request.lines.reduce((sum, line) => sum.plus(line.credit ?? 0), D(0));
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO journal_entries (id, "companyId", "branchId", "entryNumber", "entryDate", description, status,
                                     "totalDebit", "totalCredit", "createdAt", "updatedAt")
        VALUES (${id}::uuid, ${request.companyId}::uuid, ${request.branchId}::uuid,
                ${`JE-${++sequence}`}, ${request.entryDate.toISOString().slice(0, 10)}::date, ${request.description},
                'POSTED', ${debit.toFixed(4)}::numeric, ${credit.toFixed(4)}::numeric, now(), now())`);
      await tx.$executeRaw(Prisma.sql`
        UPDATE journal_entries SET "sourceType" = ${request.sourceType}, "sourceId" = ${request.sourceId}::uuid,
                                   "sourceNumber" = ${request.sourceNumber}, "postedAt" = now()
         WHERE id = ${id}::uuid`);
      let lineNumber = 1;
      for (const line of request.lines) {
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO journal_lines (id, "journalEntryId", "lineNumber", "accountId", debit, credit, description, "costCenterId")
          VALUES (${randomUUID()}::uuid, ${id}::uuid, ${lineNumber++}, ${line.accountId}::uuid,
                  ${(line.debit ?? D(0)).toFixed(4)}::numeric, ${(line.credit ?? D(0)).toFixed(4)}::numeric,
                  ${line.description ?? null}, ${line.costCenterId ?? null}::uuid)`);
      }
      return { id, entryNumber: `JE-${sequence}` };
    },
  };

  beforeAll(async () => {
    db = new PGlite();
    const dir = join('prisma', 'migrations');
    const dirs = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    for (const name of dirs) {
      let sql: string;
      try {
        sql = readFileSync(join(dir, name, 'migration.sql'), 'utf8');
      } catch {
        continue;
      }
      await db.exec(sql);
    }

    const insert = async (sql: string, values: unknown[] = []) => db.query(sql, values);
    await insert(`INSERT INTO companies (id, code, "nameEn", "nameAr", "updatedAt") VALUES ($1,'CO','Company','شركة',now())`, [COMPANY]);
    await insert(`INSERT INTO branches (id, "companyId", code, "nameEn", "nameAr", "updatedAt") VALUES ($1,$2,'A','A','أ',now())`, [BRANCH, COMPANY]);
    await insert(`INSERT INTO users (id, "companyId", username, "fullNameEn", "fullNameAr", "passwordHash", "updatedAt") VALUES ($1,$2,'u','U','م','x',now())`, [USER, COMPANY]);
    await insert(`INSERT INTO customers (id, "companyId", code, "nameEn", "nameAr", "updatedAt") VALUES ($1,$2,'C','Customer','شركة المياه',now())`, [CUSTOMER, COMPANY]);
    await insert(
      `INSERT INTO items (id, "companyId", code, "nameEn", "nameAr", unit, "isStockTracked", "updatedAt") VALUES ($1,$2,'I1','Cable','كابل','متر',true,now())`,
      [ITEM, COMPANY],
    );
    await insert(`INSERT INTO cost_centers (id, "companyId", code, "nameEn", "nameAr", "updatedAt") VALUES ($1,$2,'K-1','Station','محطة مياه',now())`, [COST_CENTER, COMPANY]);
    await insert(
      `INSERT INTO contracts (id, "companyId", code, "titleAr", "customerId", "serviceItemId", "costCenterId", "contractValue", "advanceAmount", "retentionPercent", status)
       VALUES ($1,$2,'K-1','محطة مياه',$3,$4,$5,100000,0,0,'OPEN')`,
      [CONTRACT, COMPANY, CUSTOMER, ITEM, COST_CENTER],
    );
    await insert(
      `INSERT INTO accounts (id, "companyId", code, "nameEn", "nameAr", type, "isPostable", "isActive", "updatedAt") VALUES
         ($1,$8,'1108','Work in progress','أعمال تحت التنفيذ','ASSET',true,true,now()),
         ($2,$8,'1201','Receivables','عملاء','ASSET',true,true,now()),
         ($3,$8,'4101','Sales revenue','إيرادات','REVENUE',true,true,now()),
         ($4,$8,'2101','VAT','ضريبة','LIABILITY',true,true,now()),
         ($5,$8,'5101','Cost of sales','تكلفة المبيعات','EXPENSE',true,true,now()),
         ($6,$8,'4102','Sales returns','مردودات','REVENUE',true,true,now()),
         ($7,$8,'1104','Inventory','المخزون','ASSET',true,true,now())`,
      [WIP, AR, REVENUE, VAT, COGS, SALES_RETURNS, INVENTORY, COMPANY],
    );

    const prisma = adapter(db);
    const audit = { record: async () => undefined };
    const gate = { require: async () => ({ enabled: true, wipAccountId: WIP }), stateOf: async () => ({ enabled: true, wipAccountId: WIP }) };
    const accounts = {
      resolve: async () => ({
        accountsReceivable: AR,
        salesRevenue: REVENUE,
        salesReturns: SALES_RETURNS,
        vatPayable: VAT,
        costOfGoodsSold: COGS,
      }),
    };
    const numbers = { next: async () => `TI-${String(++sequence).padStart(6, '0')}` };
    contracting = new ContractingService(prisma, audit as never, gate as never, accounts as never);
    invoices = new ContractingInvoicesService(
      prisma,
      audit as never,
      gate as never,
      contracting,
      numbers as never,
      accounts as never,
      posting as never,
    );
  });

  /** A posted issue voucher of `amount` into the station, as the stock posting writes it. */
  const issue = async (documentNumber: string, amount: string) => {
    const id = randomUUID();
    await db.query(
      `INSERT INTO stock_documents (id, "companyId", "branchId", "documentNumber", kind, "voucherKind", "counterpartyName", "documentDate", status, "updatedAt", "createdAt")
       VALUES ($1,$2,$3,$4,'ADJUSTMENT','ISSUE','مقاول','2026-12-01','POSTED',now(),now())`,
      [id, COMPANY, BRANCH, documentNumber],
    );
    await db.query(
      `INSERT INTO contracting_stock_links ("stockDocumentId", "companyId", "contractId", "createdBy") VALUES ($1,$2,$3,$4)`,
      [id, COMPANY, CONTRACT, USER],
    );
    await posting.post(adapter(db) as never as { $executeRaw: (sql: Prisma.Sql) => Promise<unknown> }, {
      companyId: COMPANY,
      branchId: BRANCH,
      userId: USER,
      entryDate: new Date('2026-12-01T00:00:00Z'),
      description: `إذن صرف ${documentNumber}`,
      sourceType: 'STOCK_DOCUMENT',
      sourceId: id,
      sourceNumber: documentNumber,
      lines: [
        { accountId: WIP, debit: D(amount), description: 'صرف على المحطة', costCenterId: COST_CENTER },
        { accountId: INVENTORY, credit: D(amount), description: 'من المخزن' },
      ],
    });
    return id;
  };

  const createInvoice = async (pricingMode: string, amount: string, date: string) =>
    invoices.create(COMPANY, BRANCH, USER, {
      contractId: CONTRACT,
      invoiceDate: date,
      pricingMode,
      ...(pricingMode === 'LUMP' ? { lumpAmount: amount, lumpTaxRate: '14' } : {}),
      lines: [{ itemId: ITEM, quantity: '1', unitName: 'متر', ...(pricingMode === 'ITEMIZED' ? { unitPrice: amount, taxRate: '14' } : {}) }],
    });

  it('issue, invoice, return, invoice again: the cost walks the way the owner described', async () => {
    await issue('EX-1', '4000');

    let detail = await contracting.detail(COMPANY, CONTRACT);
    expect(detail.figures.issuedCost).toBe('4000.00');
    expect(detail.figures.openWip).toBe('4000.00');
    expect(detail.figures.closedCost).toBe('0.00');
    // Nothing is invoiced yet, so the station reads as cost carried and no sale.
    expect(detail.figures.margin).toBe('-4000.00');

    // The first invoice closes the whole standing balance onto itself.
    const first = await createInvoice('LUMP', '9000', '2026-12-02');
    expect(first.subTotal).toBe('9000.00');
    expect(first.taxAmount).toBe('1260.00');
    expect(first.totalAmount).toBe('10260.00');
    await invoices.post(COMPANY, USER, first.id);

    detail = await contracting.detail(COMPANY, CONTRACT);
    expect(detail.figures.openWip).toBe('0.00');
    expect(detail.figures.closedCost).toBe('4000.00');
    expect(detail.figures.invoicedNet).toBe('9000.00');
    expect(detail.figures.margin).toBe('5000.00');

    const closed = await db.query<{ debit: string; credit: string }>(
      `SELECT l.debit::text AS debit, l.credit::text AS credit
         FROM journal_lines l JOIN journal_entries e ON e.id = l."journalEntryId"
        WHERE e."sourceType" = 'CONTRACTING_INVOICE' AND l."accountId" = $1`,
      [WIP],
    );
    expect(closed.rows).toHaveLength(1);
    expect(Number(closed.rows[0].credit)).toBe(4000);

    // A return of 3,000 of the 9,000 sale gives a third of the cost back.
    const afterReturn = await invoices.returnInvoice(COMPANY, USER, first.id, { returnDate: '2026-12-05', netAmount: '3000' });
    expect(afterReturn.returns).toHaveLength(1);
    expect(afterReturn.returns[0].net).toBe('3000.00');
    expect(afterReturn.returns[0].tax).toBe('420.00');
    expect(afterReturn.returns[0].cost).toBe('1333.33');
    expect(afterReturn.margin).toBe('3333.33');

    detail = await contracting.detail(COMPANY, CONTRACT);
    // The returned cost stands in the station again, waiting for the next invoice.
    expect(detail.figures.openWip).toBe('1333.33');
    expect(detail.figures.closedCost).toBe('2666.67');
    expect(detail.figures.invoicedNet).toBe('6000.00');

    // The next invoice closes exactly what came back.
    const second = await createInvoice('LUMP', '5000', '2026-12-06');
    await invoices.post(COMPANY, USER, second.id);

    detail = await contracting.detail(COMPANY, CONTRACT);
    expect(detail.figures.openWip).toBe('0.00');
    expect(detail.figures.issuedCost).toBe('4000.00');
    expect(detail.figures.closedCost).toBe('4000.00');
    expect(detail.figures.invoicedNet).toBe('11000.00');
    expect(detail.figures.margin).toBe('7000.00');
  });

  it('the margin report carries the two cost columns the accountant asked for', async () => {
    const report = await contracting.marginReport(COMPANY);
    const row = report.items.find((item) => item.contractId === CONTRACT);
    expect(row).toBeDefined();
    expect(row!.issuedCost).toBe('4000.00'); // المصروف على العقد
    expect(row!.closedCost).toBe('4000.00'); // المحمّل على الفواتير
    expect(row!.openWip).toBe('0.00');
    expect(row!.invoicedNet).toBe('11000.00');
    expect(row!.margin).toBe('7000.00');
  });

  it('a contract nothing was issued to shows zero cost and says so, rather than reading as pure profit', async () => {
    const second = '99999999-9999-4999-8999-999999999999';
    await db.query(
      `INSERT INTO contracts (id, "companyId", code, "titleAr", "customerId", "serviceItemId", "costCenterId", "contractValue", "advanceAmount", "retentionPercent", status)
       VALUES ($1,$2,'K-2','محطة تانية',$3,$4,$5,50000,0,0,'OPEN')`,
      [second, COMPANY, CUSTOMER, ITEM, COST_CENTER],
    );
    const invoice = await invoices.create(COMPANY, BRANCH, USER, {
      contractId: second,
      invoiceDate: '2026-12-07',
      pricingMode: 'LUMP',
      lumpAmount: '3000',
      lumpTaxRate: '14',
      lines: [{ itemId: ITEM, quantity: '1', unitName: 'متر' }],
    });
    await invoices.post(COMPANY, USER, invoice.id);

    const detail = await contracting.detail(COMPANY, second);
    expect(detail.figures.issuedCost).toBe('0.00');
    expect(detail.figures.openWip).toBe('0.00');
    expect(detail.figures.margin).toBeNull();
    expect(detail.figures.note).toBe('مفيش صرف مسجّل على العقد');
  });
});
