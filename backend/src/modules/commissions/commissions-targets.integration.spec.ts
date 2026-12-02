import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { CostCentersService } from '../accounting/cost-centers.service';
import { DocumentNumberService } from '../accounting/document-number.service';
import { FiscalPeriodsService } from '../accounting/fiscal-periods.service';
import { PostingService } from '../accounting/posting.service';
import { CommissionsService } from './commissions.service';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const CUST = 'c0000000-0000-4000-8000-000000000001';
const CUST2 = 'c0000000-0000-4000-8000-000000000002';
const A1 = 'd0000000-0000-4000-8000-000000000031';
const A2 = 'd0000000-0000-4000-8000-000000000032';
const B1 = 'd0000000-0000-4000-8000-000000000033';
const CN1 = 'd0000000-0000-4000-8000-000000000034';

jest.setTimeout(120_000);
const vmReady =
  !!process.env.DATABASE_URL &&
  (process.execArgv.includes('--experimental-vm-modules') || (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules'));

/// Targets and achievement bands against a real migrated PostgreSQL.
(vmReady ? describe : describe.skip)('commission targets and bands (real schema)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let prisma: any;
  let svc: CommissionsService;
  const run = (sql: string) => prisma.$executeRawUnsafe(sql);
  const doc = (id: string, no: string, date: string, status: string, type: string, total: number, tax: number, customer: string, orig: string | null = null) =>
    run(`INSERT INTO sales_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","customerId","updatedAt",status,"documentType","originalInvoiceId","subTotal","taxAmount","totalAmount","paidAmount")
         VALUES ('${id}','${COMPANY}','${BRANCH}','${no}','${date}','${customer}',now(),'${status}','${type}',${orig ? `'${orig}'` : 'NULL'},${total - tax},${tax},${total},0)`);

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await run('TRUNCATE companies CASCADE');
    await run(`INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`);
    await run(`INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','A','A','أ',now())`);
    await run(`INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER}','${COMPANY}','cm','Cm','ش','x',now())`);
    await run(`INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES
      ('${CUST}','${COMPANY}','C1','Customer one','عميل واحد',now()),
      ('${CUST2}','${COMPANY}','C2','Customer two','عميل اثنان',now())`);
    await doc(A1, 'SI-1', '2026-03-05', 'POSTED', 'INVOICE', 1140, 140, CUST);
    await doc(A2, 'SI-2', '2026-03-20', 'POSTED', 'INVOICE', 500, 0, CUST);
    await doc(B1, 'SI-3', '2026-03-21', 'POSTED', 'INVOICE', 700, 0, CUST2);
    await doc(CN1, 'CN-1', '2026-03-28', 'POSTED', 'CREDIT_NOTE', 114, 14, CUST, A1);
    const audit: never = { record: async () => {}, recordRequired: async () => {} } as never;
    const posting = new PostingService(
      new DocumentNumberService(),
      new FiscalPeriodsService(prisma as never, audit as never),
      new CostCentersService(prisma as never, audit as never),
    );
    svc = new CommissionsService(prisma as never, audit, posting);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  let rep = '';

  it('starts every company with the four bands to edit', async () => {
    // The migration seeds the bands for companies that already existed; this
    // company was created after it, so the settings screen shows an empty table
    // until the four bands are added, exactly as an operator would add them.
    expect((await svc.listTiers(COMPANY)).items).toEqual([]);
    await svc.createTier(COMPANY, USER, { fromPercent: '0', ratePercent: '0' });
    await svc.createTier(COMPANY, USER, { fromPercent: '25', ratePercent: '0.5' });
    await svc.createTier(COMPANY, USER, { fromPercent: '50', ratePercent: '1' });
    await svc.createTier(COMPANY, USER, { fromPercent: '100', ratePercent: '2' });
    expect((await svc.listTiers(COMPANY)).items.map((t) => t.fromPercent)).toEqual([0, 25, 50, 100]);
    await expect(svc.createTier(COMPANY, USER, { fromPercent: '25', ratePercent: '3' })).rejects.toMatchObject({ response: { code: 'TIER_DUPLICATE' } });
    await expect(svc.createTier(COMPANY, USER, { fromPercent: '-1', ratePercent: '3' })).rejects.toMatchObject({ response: { field: 'fromPercent' } });
  });

  it('creates a rep with a monthly target and refuses a bad one', async () => {
    rep = (await svc.createRep(COMPANY, USER, { nameEn: 'Ali', nameAr: 'علي', ratePercent: '2.5', monthlyTarget: '1000' })).id;
    expect((await svc.listReps(COMPANY)).items[0]).toMatchObject({ monthlyTarget: 1000, customerCount: 0 });
    await expect(svc.createRep(COMPANY, USER, { nameEn: 'Bad', nameAr: 'س', ratePercent: '1', monthlyTarget: '-5' })).rejects.toMatchObject({ response: { field: 'monthlyTarget' } });
  });

  it('puts a rep-linked customer invoice under the rep by itself, and prices the month by the band reached', async () => {
    await run(`UPDATE customers SET "salesRepId" = '${rep}' WHERE id = '${CUST}'`);
    const s = await svc.summary(COMPANY, '2026-03');
    const row = s.items.find((i) => i.repId === rep)!;
    // 1000 + 500 sales, and the 100 credit note takes 100 back: 1400 of 1000 target = 140%, band 100 -> 2%.
    expect(row).toMatchObject({ basis: 1400, monthlyTarget: 1000, ratePercent: 2, achievementPercent: 140, documents: 3 });
    expect(row.commission).toBe(28);
    expect(row.due).toBe(28);
    expect(row.customerCount).toBe(1);
  });

  it('leaves a customer with no rep to be assigned by hand, and re-prices the month when it is', async () => {
    const un = await svc.unassigned(COMPANY, { from: '2026-03-01', to: '2026-03-31' });
    expect(un.items.map((i) => i.invoiceNumber)).toEqual(['SI-3']);
    await svc.assign(COMPANY, USER, { salesInvoiceId: B1, repId: rep });
    const s = await svc.summary(COMPANY, '2026-03');
    const row = s.items.find((i) => i.repId === rep)!;
    // 2100 of 1000 = 210%, still the 100 band at 2%.
    expect(row).toMatchObject({ basis: 2100, ratePercent: 2, achievementPercent: 210 });
    expect(row.commission).toBe(42);
  });

  it('a band change re-prices what is still unpaid', async () => {
    const bands = (await svc.listTiers(COMPANY)).items;
    const hundred = bands.find((b) => b.fromPercent === 100)!;
    await svc.updateTier(COMPANY, USER, hundred.id, { ratePercent: '3' });
    const s = await svc.summary(COMPANY, '2026-03');
    const row = s.items.find((i) => i.repId === rep)!;
    expect(row.ratePercent).toBe(3);
    expect(row.commission).toBe(63);
    const entries = await svc.listEntries(COMPANY, { repId: rep, from: '2026-03-01', to: '2026-03-31' });
    expect(entries.items.every((e) => e.ratePercent === 3)).toBe(true);
  });

  it('pays out what the bands say, and a paid month is not re-priced', async () => {
    const acc = 'a0000000-0000-4000-8000-000000000009';
    await run(`INSERT INTO accounts(id,"companyId",code,"nameEn","nameAr",type,"isPostable","isActive","updatedAt") VALUES
      ('${acc}','${COMPANY}','5301','Commission expense','مصروف عمولة','EXPENSE',true,true,now()),
      ('a0000000-0000-4000-8000-00000000000a','${COMPANY}','1101','Cash','الصندوق','ASSET',true,true,now())`);
    const paid = await svc.payout(COMPANY, USER, BRANCH, {
      repId: rep, from: '2026-03-01', to: '2026-03-31',
      expenseAccountId: acc, fundingAccountId: 'a0000000-0000-4000-8000-00000000000a',
    });
    expect(paid.amount).toBe('63.00');
    await svc.updateTier(COMPANY, USER, (await svc.listTiers(COMPANY)).items.find((b) => b.fromPercent === 100)!.id, { ratePercent: '1' });
    const s = await svc.summary(COMPANY, '2026-03');
    const row = s.items.find((i) => i.repId === rep)!;
    expect(row.paid).toBe(63);
    expect(row.due).toBe(0);
    expect(row.ratePercent).toBe(1); // the band the month reached, as it now stands
  });

  it('a rep with no target keeps the flat rate recorded with each entry', async () => {
    const flat = (await svc.createRep(COMPANY, USER, { nameEn: 'Nour', nameAr: 'نور', ratePercent: '1.5' })).id;
    await run(`UPDATE customers SET "salesRepId" = '${flat}' WHERE id = '${CUST2}'`);
    // B1 is already under Ali; a new invoice for the same customer goes to Nour.
    const B2 = 'd0000000-0000-4000-8000-000000000035';
    await doc(B2, 'SI-4', '2026-04-02', 'POSTED', 'INVOICE', 400, 0, CUST2);
    const s = await svc.summary(COMPANY, '2026-04');
    const row = s.items.find((i) => i.repId === flat)!;
    expect(row).toMatchObject({ basis: 400, monthlyTarget: 0, ratePercent: 1.5, achievementPercent: null });
    expect(row.commission).toBe(6);
  });
});
