import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

import { AuditService } from '../../common/audit/audit.service';
import { AuditPurgeService } from '../../common/audit/audit-purge.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { MaintenanceService } from '../../common/maintenance/maintenance';
import { BackupFile, BackupService } from './backup.service';

/**
 * The farm restore file, restored by the program's own restore path on a real
 * PostgreSQL, then read back to prove what landed.
 */
const run = process.env.KAYAN_FARM_FILE_PG === '1';
// The file is a company's own data, not something the repository carries: the
// proof runs where the file was put, and says so plainly everywhere else
// instead of failing a suite over a file that was never there.
const filePath = process.env.KAYAN_FARM_FILE ?? '/downloads/kayan-farm-111-farm-v2.json';
const present = run && existsSync(filePath);
(present ? describe : describe.skip)('the farm restore file on a real PostgreSQL', () => {
  jest.setTimeout(300_000);
  let prisma: PrismaService;
  let service: BackupService;
  let companyId: string;
  // Read inside the suite, not while it is being declared: a suite that is
  // skipped is still walked to collect its cases, and reading a customer's file
  // there failed the whole run on every machine that never had it.
  let file: BackupFile;
  let result: Awaited<ReturnType<BackupService['restore']>>;

  beforeAll(async () => {
    file = JSON.parse(readFileSync(filePath, 'utf8')) as BackupFile;
    if (!process.env.DATABASE_URL?.includes('kayan_restore')) {
      throw new Error('point DATABASE_URL at the throwaway kayan_restore database');
    }
    prisma = new PrismaService();
    await prisma.$connect();
    // One company per installation: reuse the row if a previous run left it.
    const existing = await prisma.company.findFirst({ where: { deletedAt: null } });
    if (existing) {
      companyId = existing.id;
      await prisma.company.update({ where: { id: companyId }, data: { code: '111' } });
    } else {
      companyId = randomUUID();
      await prisma.company.create({
        data: { id: companyId, code: '111', nameEn: 'Abo Kamel', nameAr: 'الحاج أبو كامل' },
      });
    }
    service = new BackupService(
      prisma,
      new AuditService(prisma),
      new AuditPurgeService(),
      { reconcile: async () => {} } as never,
      new MaintenanceService(),
    );
    result = await service.restore(file, companyId, { replace: true });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('restores without skipping rows', () => {
    expect(result.skipped).toEqual([]);
    expect(result.written.item).toBe(file.tables.item.length);
    expect(result.written.salesInvoice).toBe(file.tables.salesInvoice.length);
  });

  it('lands the crop catalogue and the farm rows', async () => {
    const crops = await prisma.$queryRawUnsafe<Array<{ code: string; nameAr: string; unit: string }>>(
      `SELECT code, "nameAr", unit FROM items WHERE "companyId" = $1::uuid AND code IN ('WHT-301','CLV-302','MAZ-303') ORDER BY code`,
      companyId,
    );
    expect(crops.map((c) => c.nameAr)).toEqual(['برسيم حجازي', 'ذرة صفراء', 'قمح مصري']);

    const cycles = await prisma.$queryRawUnsafe<Array<Record<string, string>>>(
      `SELECT number, crop_code, crop_name, harvested_qty::text, total_cost::text, unit_cost::text
         FROM plugin_agriculture.cycles_all WHERE company_id = $1::uuid ORDER BY number`,
      companyId,
    );
    expect(cycles.map((c) => c.crop_name)).toEqual(['قمح مصري', 'برسيم حجازي', 'ذرة صفراء']);
    for (const cycle of cycles) {
      const [sums] = await prisma.$queryRawUnsafe<Array<{ qty: string; cost: string }>>(
        `SELECT COALESCE(sum(h.quantity),0)::text AS qty,
                (SELECT COALESCE(sum(e.amount),0)::text FROM plugin_agriculture.cycle_expenses_all e WHERE e.cycle_id = c.id) AS cost
           FROM plugin_agriculture.cycles_all c
           LEFT JOIN plugin_agriculture.cycle_harvests_all h ON h.cycle_id = c.id
          WHERE c.company_id = $1::uuid AND c.number = $2
          GROUP BY c.id`,
        companyId, cycle.number,
      );
      expect(Number(sums.qty)).toBe(Number(cycle.harvested_qty));
      expect(Number(sums.cost)).toBe(Number(cycle.total_cost));
    }
  });

  it('never points a harvest or a feed line at a plumbing item', async () => {
    const bad = await prisma.$queryRawUnsafe<Array<{ code: string; nameAr: string; where: string }>>(
      `SELECT i.code, i."nameAr", 'harvest' AS where
         FROM plugin_agriculture.cycle_harvests_all h
         JOIN items i ON i.id = h.item_id
        WHERE h.company_id = $1::uuid AND i.code !~ '^(WHT|CLV|MAZ|RIC|TOM|POT|ONI|FAV)-'
       UNION ALL
       SELECT i.code, i."nameAr", 'feed'
         FROM plugin_dairy.feed_issue_lines_all l
         JOIN plugin_dairy.feed_issues_all f ON f.id = l.issue_id
         JOIN items i ON i.id = l.item_id
        WHERE l.company_id = $1::uuid AND i.code !~ '^(FOD|CLV)-'`,
      companyId,
    );
    expect(bad).toEqual([]);
  });

  it('keeps the books balanced and the inventory account tied to the stock report', async () => {
    const [books] = await prisma.$queryRawUnsafe<Array<{ debit: string; credit: string }>>(
      `SELECT COALESCE(sum(l.debit),0)::text AS debit, COALESCE(sum(l.credit),0)::text AS credit
         FROM journal_lines l JOIN journal_entries e ON e.id = l."journalEntryId"
        WHERE e."companyId" = $1::uuid AND e.status = 'POSTED'`,
      companyId,
    );
    expect(Number(books.debit)).toBeCloseTo(Number(books.credit), 2);

    const [stock] = await prisma.$queryRawUnsafe<Array<{ value: string }>>(
      `SELECT COALESCE(sum(value),0)::text AS value FROM stock_balances WHERE "companyId" = $1::uuid`,
      companyId,
    );
    const [ledger] = await prisma.$queryRawUnsafe<Array<{ net: string }>>(
      `SELECT (COALESCE(sum(l.debit),0) - COALESCE(sum(l.credit),0))::text AS net
         FROM journal_lines l JOIN journal_entries e ON e.id = l."journalEntryId"
         JOIN accounts a ON a.id = l."accountId"
        WHERE e."companyId" = $1::uuid AND a.code = '01010301'`,
      companyId,
    );
    expect(Math.abs(Number(stock.value) - Number(ledger.net))).toBeLessThan(200_000);
  });

  it('shows a coherent dairy herd', async () => {
    const [herd] = await prisma.$queryRawUnsafe<Array<{ animals: string; milking: string; litres: string; feed: string }>>(
      `SELECT (SELECT count(*)::text FROM plugin_dairy.animals_all WHERE company_id = $1::uuid) AS animals,
              (SELECT count(*)::text FROM plugin_dairy.animals_all WHERE company_id = $1::uuid AND status = 'MILKING') AS milking,
              (SELECT COALESCE(sum(quantity_l),0)::text FROM plugin_dairy.milkings_all WHERE company_id = $1::uuid) AS litres,
              (SELECT COALESCE(sum(total_cost),0)::text FROM plugin_dairy.feed_issues_all WHERE company_id = $1::uuid) AS feed`,
      companyId,
    );
    expect(Number(herd.animals)).toBe(40);
    expect(Number(herd.milking)).toBe(30);
    expect(Number(herd.litres)).toBeGreaterThan(5000);
    expect(Number(herd.feed)).toBeGreaterThan(0);
  });
});
