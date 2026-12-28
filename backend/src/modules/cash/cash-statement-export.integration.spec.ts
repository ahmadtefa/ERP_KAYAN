import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Prisma } from '@prisma/client';
import { PGlite } from '@electric-sql/pglite';

import { CashAccountsService } from './cash-accounts.service';
import { ReportTablesService } from '../export/report-tables.service';
import { toXlsx } from '../export/writers';
import { renderSql } from '../../testing/pglite-adapter';

/// One box's statement, as the screen reads it and as the file carries it.
///
/// The point of this suite is that the two cannot disagree: the screen calls
/// `CashAccountsService.statement` and the export calls the same method, so
/// this drives the real one on a real PostgreSQL engine and then builds the
/// real spreadsheet from it. What it asserts is the figure a reader would
/// check: the same number of movements, the same opening balance, the same
/// closing balance, and a debit and credit total that add up to the movement
/// between them.
///
/// The file it writes is the evidence. Where it lands is the caller's choice: `KAYAN_CASH_PROOF`
/// names it, and without that it goes to the temp folder, because a runner has no /downloads and a
/// test that writes to a path only one machine has fails everywhere else.

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const BANK_ACCOUNT = '99999999-9999-4999-8999-000000001102';
const CASH_ACCOUNT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_BOX = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OTHER_BOX_ACCOUNT = '99999999-9999-4999-8999-000000001101';

const migrationsDir = join(process.cwd(), 'prisma', 'migrations');

type Row = Record<string, unknown>;

async function freshDatabase(): Promise<PGlite> {
  const db = new PGlite();
  const dirs = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const dir of dirs) {
    let sql: string;
    try {
      sql = readFileSync(join(migrationsDir, dir, 'migration.sql'), 'utf8');
    } catch {
      continue;
    }
    await db.exec(sql);
  }
  return db;
}

/// An entry with the lines the posting service would write for a voucher or a
/// transfer: one line on the account the statement is about, and the other side
/// on a partner or an expense account.
function entrySql(options: {
  id: string;
  number: string;
  date: string;
  sourceType: string;
  sourceNumber: string;
  description: string;
  accountId: string;
  debit?: string;
  credit?: string;
  counterpart: string;
}): string {
  const debit = options.debit ?? '0.0000';
  const credit = options.credit ?? '0.0000';
  // The other side of the entry is the opposite side of this one: money into
  // the box is a credit somewhere, money out of it is a debit somewhere.
  const otherDebit = credit === '0.0000' ? '0.0000' : credit;
  const otherCredit = credit === '0.0000' ? debit : '0.0000';
  return `
    INSERT INTO journal_entries (id, "companyId", "branchId", "entryNumber", "entryDate", description,
                                 status, "totalDebit", "totalCredit", "sourceType", "sourceNumber", "createdBy", "updatedAt")
    VALUES ('${options.id}', '${COMPANY}', '${BRANCH}', '${options.number}', '${options.date}', '${options.description}',
            'POSTED', ${debit === '0.0000' ? credit : debit}, ${debit === '0.0000' ? credit : debit},
            '${options.sourceType}', '${options.sourceNumber}', '${USER}', now());

    INSERT INTO journal_lines (id, "journalEntryId", "accountId", "lineNumber", debit, credit, description)
    VALUES (gen_random_uuid(), '${options.id}', '${options.accountId}', 1, ${debit}, ${credit}, '${options.description}');

    INSERT INTO journal_lines (id, "journalEntryId", "accountId", "lineNumber", debit, credit, description)
    VALUES (gen_random_uuid(), '${options.id}', '${options.counterpart}', 2, ${otherDebit}, ${otherCredit}, '${options.description}');
  `;
}

describe('a cash box statement and the file made from it', () => {
  let db: PGlite;
  let service: CashAccountsService;
  let tables: ReportTablesService;

  beforeAll(async () => {
    db = await freshDatabase();

    await db.exec(`
      INSERT INTO companies (id, code, "nameEn", "nameAr", "updatedAt")
      VALUES ('${COMPANY}', 'CO', 'Co', 'شركة المروه', now());

      INSERT INTO branches (id, "companyId", code, "nameEn", "nameAr", "updatedAt")
      VALUES ('${BRANCH}', '${COMPANY}', 'BR', 'Branch', 'فرع', now());

      INSERT INTO users (id, "companyId", username, "fullNameEn", "fullNameAr", "passwordHash", "updatedAt")
      VALUES ('${USER}', '${COMPANY}', 'tester', 'Tester', 'مختبِر', 'x', now());

      INSERT INTO accounts (id, "companyId", code, "nameEn", "nameAr", type, "isPostable", "isActive", "updatedAt")
      VALUES ('${BANK_ACCOUNT}', '${COMPANY}', '1102', 'Bank current account', 'البنك الأهلي', 'ASSET', true, true, now()),
             ('${OTHER_BOX_ACCOUNT}', '${COMPANY}', '1101', 'Cash on hand', 'خزنة النقدية', 'ASSET', true, true, now()),
             ('99999999-9999-4999-8999-000000004101', '${COMPANY}', '4101', 'Sales revenue', 'إيرادات بيع', 'REVENUE', true, true, now()),
             ('99999999-9999-4999-8999-000000005101', '${COMPANY}', '5101', 'Expenses', 'مصروفات', 'EXPENSE', true, true, now());

      INSERT INTO cash_accounts (id, "companyId", "branchId", code, "nameEn", "nameAr", kind, currency, "accountId", "isActive", "updatedAt")
      VALUES ('${CASH_ACCOUNT}', '${COMPANY}', '${BRANCH}', 'BNK-01', 'NBE current', 'البنك الأهلي — الحساب الجاري', 'BANK', 'EGP', '${BANK_ACCOUNT}', true, now()),
             ('${OTHER_BOX}', '${COMPANY}', '${BRANCH}', 'BOX-01', 'Main box', 'خزنة النقدية الرئيسية', 'CASH', 'EGP', '${OTHER_BOX_ACCOUNT}', true, now());
    `);

    // A movement before the period, so the opening balance is not zero: the
    // statement must start from it, not from the first row of the period.
    await db.exec(
      entrySql({
        id: 'cccccccc-cccc-4ccc-8ccc-000000000001',
        number: 'JV-0001',
        date: '2025-12-20',
        sourceType: 'OPENING_BALANCE',
        sourceNumber: 'OB-1',
        description: 'رصيد افتتاحي',
        accountId: BANK_ACCOUNT,
        debit: '50000.0000',
        counterpart: '99999999-9999-4999-8999-000000004101',
      }),
    );

    // Two receipts, a payment, and a transfer out to the other box.
    await db.exec(
      entrySql({
        id: 'cccccccc-cccc-4ccc-8ccc-000000000002',
        number: 'JV-0002',
        date: '2026-01-05',
        sourceType: 'CASH_VOUCHER',
        sourceNumber: 'RV-1001',
        description: 'تحصيل دفعة من عميل',
        accountId: BANK_ACCOUNT,
        debit: '12000.0000',
        counterpart: '99999999-9999-4999-8999-000000004101',
      }),
    );
    await db.exec(
      entrySql({
        id: 'cccccccc-cccc-4ccc-8ccc-000000000003',
        number: 'JV-0003',
        date: '2026-01-06',
        sourceType: 'CASH_VOUCHER',
        sourceNumber: 'PV-2001',
        description: 'سند صرف مصروفات نقل',
        accountId: BANK_ACCOUNT,
        credit: '2500.0000',
        counterpart: '99999999-9999-4999-8999-000000005101',
      }),
    );
    await db.exec(
      entrySql({
        id: 'cccccccc-cccc-4ccc-8ccc-000000000004',
        number: 'JV-0004',
        date: '2026-01-07',
        sourceType: 'CASH_TRANSFER',
        sourceNumber: 'TR-3001',
        description: 'تحويل إلى خزنة النقدية الرئيسية',
        accountId: BANK_ACCOUNT,
        credit: '7000.0000',
        counterpart: OTHER_BOX_ACCOUNT,
      }),
    );
    await db.exec(
      entrySql({
        id: 'cccccccc-cccc-4ccc-8ccc-000000000005',
        number: 'JV-0005',
        date: '2026-01-08',
        sourceType: 'CASH_VOUCHER',
        sourceNumber: 'RV-1002',
        description: 'تحصيل شيك',
        accountId: BANK_ACCOUNT,
        debit: '3000.0000',
        counterpart: '99999999-9999-4999-8999-000000004101',
      }),
    );

    // The three reads `statement` makes, in the shape Prisma answers them:
    // the box with its ledger account, the raw opening sum, and the lines of
    // the period with their entry attached. The service itself is the
    // production one - only the driver is this small translation, because the
    // in-process engine has no Prisma client of its own.
    const q = async (text: string, params: unknown[] = []) =>
      (await db.query(text, params)).rows as Row[];

    const prisma = {
      cashAccount: {
        findFirst: async ({ where }: { where: Row }) => {
          const rows = await q(
            `SELECT ca.*, a.code AS "accountCode", a."nameEn" AS "accountNameEn", a."nameAr" AS "accountNameAr"
               FROM cash_accounts ca JOIN accounts a ON a.id = ca."accountId"
              WHERE ca.id = $1 AND ca."companyId" = $2 AND ca."deletedAt" IS NULL`,
            [where.id, where.companyId],
          );
          const row = rows[0];
          if (!row) return null;
          return {
            ...row,
            account: {
              code: row.accountCode,
              nameEn: row.accountNameEn,
              nameAr: row.accountNameAr,
            },
          };
        },
      },
      $queryRaw: async (sql: { strings: readonly string[]; values: unknown[] }) => {
        const rendered = renderSql(sql);
        const rows = await q(rendered.text, rendered.params);
        return rows.map((row) => ({
          net: new Prisma.Decimal(String(row.net ?? '0')),
        }));
      },
      journalLine: {
        findMany: async ({ where }: { where: Row }) => {
          const entry = where.entry as Row;
          const range = entry.entryDate as Row;
          const rows = await q(
            `SELECT l.id, l."accountId", l.debit, l.credit, l.description,
                    e.id AS "entryId", e."entryNumber", e."entryDate", e.description AS "entryDescription",
                    e.status, e."sourceType", e."sourceNumber"
               FROM journal_lines l JOIN journal_entries e ON e.id = l."journalEntryId"
              WHERE l."accountId" = $1
                AND e."companyId" = $2
                AND e.status IN ('POSTED', 'REVERSED')
                AND e."entryDate" >= $3::date AND e."entryDate" <= $4::date
              ORDER BY e."entryDate" ASC, e."entryNumber" ASC, l."lineNumber" ASC`,
            [
              where.accountId,
              entry.companyId,
              (range.gte as Date).toISOString().slice(0, 10),
              (range.lte as Date).toISOString().slice(0, 10),
            ],
          );
          return rows.map((row) => ({
            debit: new Prisma.Decimal(String(row.debit)),
            credit: new Prisma.Decimal(String(row.credit)),
            description: row.description,
            entry: {
              id: row.entryId,
              entryNumber: row.entryNumber,
              entryDate: row.entryDate,
              description: row.entryDescription,
              status: row.status,
              sourceType: row.sourceType,
              sourceNumber: row.sourceNumber,
            },
          }));
        },
      },
    };

    // A reversal, two months after the movement it undoes: the January
    // statement must not change, and March must open on January's closing
    // balance and carry the reversal as one credit.
    await db.exec(
      entrySql({
        id: 'cccccccc-cccc-4ccc-8ccc-000000000006',
        number: 'JV-0006',
        date: '2026-03-02',
        sourceType: 'CASH_VOUCHER',
        sourceNumber: 'RV-1001-R',
        description: 'عكس سند قبض RV-1001',
        accountId: BANK_ACCOUNT,
        credit: '12000.0000',
        counterpart: '99999999-9999-4999-8999-000000004101',
      }),
    );

    const audit = { record: async () => undefined };
    service = new CashAccountsService(prisma as never, audit as never);
    tables = new ReportTablesService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      service,
    );
  }, 120000);

  afterAll(async () => {
    await db.close();
  });

  it('opens from the balance carried into the period and closes on the movements', async () => {
    const statement = await service.statement(COMPANY, CASH_ACCOUNT, {
      from: '2026-01-01',
      to: '2026-01-31',
    });

    expect(statement.movements).toHaveLength(4);
    expect(statement.opening).toBe('50000.0000');
    // 50,000 + 12,000 − 2,500 − 7,000 + 3,000
    expect(statement.closing).toBe('55500.0000');
    // Oldest first, and the running balance follows the rows.
    expect(statement.movements.map((row) => row.entryDate)).toEqual([
      '2026-01-05',
      '2026-01-06',
      '2026-01-07',
      '2026-01-08',
    ]);
    expect(statement.movements.map((row) => row.runningBalance)).toEqual([
      '62000.0000',
      '59500.0000',
      '52500.0000',
      '55500.0000',
    ]);
    // The document behind each line travels with it.
    expect(statement.movements[0].sourceType).toBe('CASH_VOUCHER');
    expect(statement.movements[0].sourceNumber).toBe('RV-1001');
    expect(statement.movements[2].sourceType).toBe('CASH_TRANSFER');
  });

  it('the other box sees the transfer once, on its own side', async () => {
    const box = await service.statement(COMPANY, OTHER_BOX, {
      from: '2026-01-01',
      to: '2026-12-31',
    });
    expect(box.movements).toHaveLength(1);
    expect(box.movements[0].debit).toBe('7000.0000');
    expect(box.movements[0].credit).toBe('0.0000');
    expect(box.closing).toBe('7000.0000');
  });

  it('a reversal in a later period leaves the earlier one untouched', async () => {
    const january = await service.statement(COMPANY, CASH_ACCOUNT, {
      from: '2026-01-01',
      to: '2026-01-31',
    });
    expect(january.movements).toHaveLength(4);
    expect(january.closing).toBe('55500.0000');

    const march = await service.statement(COMPANY, CASH_ACCOUNT, {
      from: '2026-03-01',
      to: '2026-03-31',
    });
    // The period opens where January closed: the reversal is a movement of
    // March, not a rewrite of January.
    expect(march.opening).toBe('55500.0000');
    expect(march.movements).toHaveLength(1);
    expect(march.movements[0].credit).toBe('12000.0000');
    expect(march.movements[0].runningBalance).toBe('43500.0000');
    expect(march.closing).toBe('43500.0000');
  });

  it('the exported sheet carries the same rows and the same three figures', async () => {
    const statement = await service.statement(COMPANY, CASH_ACCOUNT, {
      from: '2026-01-01',
      to: '2026-01-31',
    });
    const table = await tables.build(
      'cash-statement',
      COMPANY,
      { accountId: CASH_ACCOUNT, from: '2026-01-01', to: '2026-01-31' } as never,
      'ar',
      false,
    );

    expect(table.rows).toHaveLength(statement.movements.length);
    expect(table.rows.map((row) => row.balance)).toEqual(
      statement.movements.map((row) => row.runningBalance),
    );
    const meta = new Map(table.meta.map((entry) => [entry.labelAr, entry.value]));
    // Two decimals and grouping, the way the rows are written.
    expect(meta.get('رصيد أول المدة')).toBe('50,000.00');
    expect(meta.get('رصيد آخر المدة')).toBe('55,500.00');

    // The file says «سند قبض», the same words the screen uses, not the code
    // the ledger stores.
    expect(table.rows.map((row) => row.documentType)).toEqual([
      'سند قبض',
      'سند صرف',
      'تحويل نقدية',
      'سند قبض',
    ]);

    const totals = new Map(table.totals.map((entry) => [entry.labelAr, entry.value]));
    // 12,000 + 3,000 in, 2,500 + 7,000 out, and the difference is the move.
    expect(totals.get('إجمالي مدين')).toBe('15000.00');
    expect(totals.get('إجمالي دائن')).toBe('9500.00');
    expect(totals.get('رصيد آخر المدة')).toBe(statement.closing);

    const buffer = await toXlsx(table, 'ar', 'شركة المروه');
    const proof = process.env.KAYAN_CASH_PROOF ?? join(tmpdir(), 'cash-export-proof.xlsx');
    mkdirSync(join(proof, '..'), { recursive: true });
    writeFileSync(proof, buffer);
    expect(buffer.length).toBeGreaterThan(1000);
  }, 60000);
});
