import { Prisma, PrismaClient } from '@prisma/client';
import { createPgAdapter } from '../../common/prisma/prisma.service';
import { StagnantInventoryService } from './stagnant-inventory.service';

/**
 * Stagnant inventory on a real database.
 *
 * The cases follow the agreed rules: a movement inside the window keeps an
 * item out of the report, the day exactly on the cutoff counts as stagnant, an
 * opening balance is stock but not a movement, a zero balance is hidden unless
 * asked for, a negative balance is shown with a warning, a cost that came from
 * a fallback says so, and the balance value is the balance times the average
 * cost rounded to two decimals.
 */
const run = process.env.KAYAN_STAGNANT_PG === '1';
(run ? describe : describe.skip)('stagnant inventory report', () => {
  const companyId = 'f5000000-0000-4000-8000-000000000001';
  const main = 'f5000000-0000-4000-8000-000000000002';
  const alex = 'f5000000-0000-4000-8000-000000000003';
  const customer = 'f5000000-0000-4000-8000-000000000004';
  const itemA = 'f5000000-0000-4000-8000-000000000011';
  const itemB = 'f5000000-0000-4000-8000-000000000012';
  const itemC = 'f5000000-0000-4000-8000-000000000013';
  const itemD = 'f5000000-0000-4000-8000-000000000014';
  const itemE = 'f5000000-0000-4000-8000-000000000015';
  const itemG = 'f5000000-0000-4000-8000-000000000016';
  const itemH = 'f5000000-0000-4000-8000-000000000017';
  const itemJ = 'f5000000-0000-4000-8000-000000000018';
  const itemK = 'f5000000-0000-4000-8000-000000000019';
  const itemL = 'f5000000-0000-4000-8000-000000000031';
  const itemM = 'f5000000-0000-4000-8000-000000000032';
  const itemN = 'f5000000-0000-4000-8000-000000000033';
  const itemP = 'f5000000-0000-4000-8000-000000000034';
  const invoice = 'f5000000-0000-4000-8000-000000000021';

  let prisma: PrismaClient;
  let service: StagnantInventoryService;
  const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

  beforeAll(async () => {
    if (process.env.NODE_ENV !== 'test' || new URL(process.env.DATABASE_URL ?? '').pathname !== '/erp_kayan_acceptance') {
      throw new Error('Isolated acceptance database required');
    }
    prisma = new PrismaClient({ adapter: createPgAdapter() });
    service = new StagnantInventoryService(prisma as never);

    await prisma.company.create({
      data: { id: companyId, code: 'SGI', nameEn: 'SGI', nameAr: 'اختبار', isActive: false, deletedAt: new Date() },
    });
    await prisma.branch.create({ data: { id: main, companyId, code: 'SGI-1', nameEn: 'Main', nameAr: 'الفرع الرئيسي' } });
    await prisma.branch.create({ data: { id: alex, companyId, code: 'SGI-2', nameEn: 'Alex', nameAr: 'فرع الإسكندرية' } });
    await prisma.customer.create({ data: { id: customer, companyId, code: 'C-1', nameEn: 'Noor', nameAr: 'شركة النور' } });

    const item = (id: string, code: string, nameAr: string, unit: string, purchasePrice?: string) =>
      prisma.item.create({
        data: {
          id, companyId, code, nameAr, nameEn: code, unit,
          ...(purchasePrice === undefined ? {} : { purchasePrice: new Prisma.Decimal(purchasePrice) }),
        },
      });
    await item(itemA, 'A-1042', 'مسمار صلب 5 مم', 'كجم');
    await item(itemB, 'B-2077', 'كابل نحاس 3 مم', 'متر');
    await item(itemC, 'C-2210', 'مضخة مياه 1 حصان', 'قطعة');
    await item(itemD, 'D-3001', 'صنف برصيد سالب', 'قطعة');
    await item(itemE, 'E-4001', 'صنف بلا تكلفة', 'قطعة');
    await item(itemG, 'G-5001', 'صنف رصيده صفر', 'قطعة');
    await item(itemH, 'H-6001', 'صنف اتحرك على الحد', 'قطعة');
    await item(itemJ, 'J-8001', 'صنف اتحول بين فرعين', 'قطعة');
    await item(itemK, 'K-9001', 'صنف اتحول بين مخزنين', 'قطعة');
    await item(itemL, 'L-1001', 'صنف اتحرك داخليًا بعد البيع', 'قطعة');
    await item(itemM, 'M-2001', 'صنف اتشرى ومارجعش اتباع', 'قطعة');
    await item(itemN, 'N-3001', 'صنف اتشرى تاني بعد البيع', 'قطعة');
    await item(itemP, 'P-1001', 'صنف اتشرى مرتين ومارجعش اتباع', 'قطعة');

    // The sale the customer was billed for, so the last party can be named.
    await prisma.salesInvoice.create({
      data: {
        id: invoice,
        companyId,
        branchId: main,
        invoiceNumber: 'SGI-S-1',
        invoiceDate: day('2026-06-15'),
        customerId: customer,
        status: 'POSTED',
        documentType: 'INVOICE',
        subTotal: new Prisma.Decimal(1800),
        taxAmount: new Prisma.Decimal(252),
        totalAmount: new Prisma.Decimal(2052),
      },
    });

    const movement = (
      itemId: string,
      branchId: string,
      on: string,
      direction: 'IN' | 'OUT',
      quantity: string,
      unitCost: string,
      referenceType: string,
      referenceNumber: string,
      referenceId?: string,
    ) =>
      prisma.stockMovement.create({
        data: {
          companyId,
          branchId,
          itemId,
          movementDate: day(on),
          direction,
          quantity: new Prisma.Decimal(quantity),
          unitCost: new Prisma.Decimal(unitCost),
          totalCost: new Prisma.Decimal(quantity).times(unitCost),
          referenceType,
          referenceNumber,
          ...(referenceId ? { referenceId } : {}),
        },
      });

    // A: bought in March, sold in June, 120 left. Idle 107 days at 2026-09-30.
    await movement(itemA, main, '2026-03-01', 'IN', '200', '18', 'PURCHASE_INVOICE', 'P-1');
    await movement(itemA, main, '2026-06-15', 'OUT', '80', '18', 'SALES_INVOICE', 'SGI-S-1', invoice);
    // B: moved 2026-08-20, so it is only stagnant at 30 days.
    await movement(itemB, main, '2026-08-20', 'IN', '300', '9.5', 'PURCHASE_INVOICE', 'P-2');
    // C: an opening balance and nothing else.
    await movement(itemC, alex, '2026-03-01', 'IN', '15', '310', 'OPENING_BALANCE', 'OB-1');
    // D: more went out than came in, so the balance is negative.
    await movement(itemD, main, '2026-01-10', 'IN', '10', '18', 'PURCHASE_INVOICE', 'P-3');
    await movement(itemD, main, '2026-02-10', 'OUT', '15', '18', 'SALES_INVOICE', 'S-9');
    // E: sold cost nothing because nothing ever set a cost.
    await movement(itemE, main, '2026-01-05', 'IN', '5', '0', 'PURCHASE_INVOICE', 'P-4');
    // G: in and out, balance zero.
    await movement(itemG, main, '2026-01-01', 'IN', '5', '10', 'PURCHASE_INVOICE', 'P-5');
    await movement(itemG, main, '2026-02-01', 'OUT', '5', '10', 'SALES_INVOICE', 'S-10');
    // H: moved exactly on the 90-day cutoff of 2026-09-30.
    await movement(itemH, main, '2026-07-02', 'IN', '7', '20', 'PURCHASE_INVOICE', 'P-6');

    // J: sold 2026-02-10, then moved to the other branch on 2026-09-01. The
    // transfer is not a movement, so the goods are idle 232 days at 2026-09-30
    // and 1,850.00 is stagnant - the audit's case (decision 32).
    await movement(itemJ, main, '2026-01-05', 'IN', '200', '18.5', 'PURCHASE_INVOICE', 'P-7');
    await movement(itemJ, main, '2026-02-10', 'OUT', '100', '18.5', 'SALES_INVOICE', 'SGI-S-1', invoice);
    await movement(itemJ, main, '2026-09-01', 'OUT', '100', '18.5', 'STOCK_TRANSFER_OUT', 'T-1');
    await movement(itemJ, alex, '2026-09-01', 'IN', '100', '18.5', 'STOCK_TRANSFER_IN', 'T-1');
    // K: the same, but between two warehouses of one branch.
    await movement(itemK, main, '2026-01-10', 'IN', '50', '10', 'PURCHASE_INVOICE', 'P-8');
    await movement(itemK, main, '2026-09-01', 'OUT', '50', '10', 'STOCK_TRANSFER_OUT', 'T-2');
    await movement(itemK, main, '2026-09-01', 'IN', '50', '10', 'STOCK_TRANSFER_IN', 'T-2');

    // L: sold on 2026-02-01, then five internal documents in September - an
    // adjustment, a count, a purchase return, an asset activation and a
    // reversal of the sale. None of them is a sale, so the goods are idle 241
    // days, not nine.
    await movement(itemL, main, '2026-01-01', 'IN', '100', '10', 'PURCHASE_INVOICE', 'P-9');
    await movement(itemL, main, '2026-02-01', 'OUT', '20', '10', 'SALES_INVOICE', 'S-11');
    await movement(itemL, main, '2026-09-20', 'OUT', '1', '10', 'STOCK_ADJUSTMENT', 'ADJ-1');
    await movement(itemL, main, '2026-09-21', 'OUT', '1', '10', 'STOCK_COUNT', 'CNT-1');
    await movement(itemL, main, '2026-09-22', 'OUT', '2', '10', 'PURCHASE_RETURN', 'PR-1');
    await movement(itemL, main, '2026-09-23', 'OUT', '1', '10', 'FIXED_ASSET_ACTIVATION', 'FA-1');
    await movement(itemL, main, '2026-09-24', 'IN', '1', '10', 'SALES_INVOICE_REVERSAL', 'S-11-R');
    // M: bought and never sold, then part of it returned to the supplier. The
    // purchase return does not restart the clock, so the age runs from the day
    // the stock arrived.
    await movement(itemM, main, '2026-03-01', 'IN', '50', '20', 'PURCHASE_INVOICE', 'P-10');
    await movement(itemM, main, '2026-09-25', 'OUT', '5', '20', 'PURCHASE_RETURN', 'PR-2');
    // N: sold on 2026-02-01 and bought again in September. Buying goods does not
    // mean they moved in the market, so the age still runs from the sale.
    await movement(itemN, main, '2026-01-01', 'IN', '100', '5', 'PURCHASE_INVOICE', 'P-11');
    await movement(itemN, main, '2026-02-01', 'OUT', '20', '5', 'SALES_INVOICE', 'S-12');
    await movement(itemN, main, '2026-09-20', 'IN', '50', '5', 'PURCHASE_INVOICE', 'P-12');
    // P: bought twice and never sold. Buying more of it does not make it fresh:
    // the age runs from the first arrival.
    await movement(itemP, main, '2026-01-01', 'IN', '10', '10', 'PURCHASE_INVOICE', 'P-13');
    await movement(itemP, main, '2026-09-20', 'IN', '10', '10', 'PURCHASE_INVOICE', 'P-14');

    // Item D's balance is negative, which a healthy database refuses
    // (stock_balances_quantity_nonnegative). A database restored from an older
    // version can still hold one, and the report has to show it with a warning
    // instead of hiding it - so the constraint is lifted for this seed and put
    // straight back, which is exactly the state the report is asked to cope with.
    await prisma.$executeRawUnsafe(
      'ALTER TABLE stock_balances DROP CONSTRAINT IF EXISTS stock_balances_quantity_nonnegative',
    );

    // The valuation the ledger agrees with, per item and branch.
    for (const [itemId, branchId, quantity, value] of [
      [itemA, main, '120', '2160'],
      [itemB, main, '300', '2850'],
      [itemC, alex, '15', '4650'],
      [itemD, main, '-5', '-90'],
      [itemG, main, '0', '0'],
      [itemH, main, '7', '140'],
      [itemJ, alex, '100', '1850'],
      [itemK, main, '50', '500'],
      [itemL, main, '76', '760'],
      [itemM, main, '45', '900'],
      [itemN, main, '130', '650'],
      [itemP, main, '20', '200'],
    ] as const) {
      await prisma.stockBalance.create({
        data: {
          companyId, branchId, itemId,
          quantity: new Prisma.Decimal(quantity),
          value: new Prisma.Decimal(value),
        },
      });
    }
    await prisma.$executeRawUnsafe(
      // NOT VALID, as the migration adds it: the legacy negative row above has to survive.
      'ALTER TABLE stock_balances ADD CONSTRAINT stock_balances_quantity_nonnegative CHECK (quantity >= 0) NOT VALID',
    );
  }, 60000);

  afterAll(async () => {
    if (!prisma) return;
    await prisma.stockBalance.deleteMany({ where: { companyId } });
    await prisma.stockMovement.deleteMany({ where: { companyId } });
    await prisma.salesInvoice.deleteMany({ where: { companyId } });
    await prisma.item.deleteMany({ where: { companyId } });
    await prisma.customer.deleteMany({ where: { companyId } });
    await prisma.branch.deleteMany({ where: { companyId } });
    await prisma.company.deleteMany({ where: { id: companyId } });
    await prisma.$disconnect();
  });

  const report = (query: Record<string, unknown> = {}, mayReadCost = true) =>
    service.report(companyId, { to: '2026-09-30', days: 90, ...query }, mayReadCost);

  it('keeps an item that moved inside the window out, and shows the idle one', async () => {
    const data = await report();
    const codes = data.rows.map((row) => row.itemCode);
    expect(codes).toContain('A-1042');
    expect(codes).not.toContain('B-2077');
    const a = data.rows.find((row) => row.itemCode === 'A-1042')!;
    expect(a.value).toBe('2160.00');
    expect(a.ageDays).toBe(107);
    expect(a.lastMovementOn).toBe('2026-06-15');
    expect(a.lastMovementTypeAr).toBe('بيع');
    expect(a.partyNameAr).toBe('شركة النور');
    expect(a.appliedDays).toBe(90);
  });

  it('counts the day exactly on the cutoff as stagnant', async () => {
    const data = await report();
    const h = data.rows.find((row) => row.itemCode === 'H-6001');
    expect(h?.lastMovementOn).toBe('2026-07-02');
    expect(h?.ageDays).toBe(90);
  });

  it('turns the same item stagnant when the window shrinks to 30 days', async () => {
    const data = await report({ days: 30 });
    const b = data.rows.find((row) => row.itemCode === 'B-2077')!;
    expect(b.ageDays).toBe(41);
    expect(b.value).toBe('2850.00');
    expect(b.appliedDays).toBe(30);
  });

  it('treats an opening balance as stock but not as a movement', async () => {
    const data = await report({ branchId: alex });
    // Alexandria holds the opening balance and the goods transferred into it.
    expect(data.rows.map((row) => row.itemCode).sort()).toEqual(['C-2210', 'J-8001']);
    const c = data.rows.find((row) => row.itemCode === 'C-2210')!;
    expect(c.lastMovementKind).toBe('OPENING');
    expect(c.lastMovementOn).toBe('2026-03-01');
    expect(c.ageDays).toBe(213);
    expect(c.value).toBe('4650.00');
  });

  it('does not let a transfer between branches restart the idle age', async () => {
    const data = await report();
    const j = data.rows.find((row) => row.itemCode === 'J-8001');
    expect(j).toBeDefined();
    expect(j!.branchId).toBe(alex);
    expect(j!.ageDays).toBe(232);
    expect(j!.lastMovementOn).toBe('2026-02-10');
    expect(j!.lastMovementType).toBe('SALES_INVOICE');
    expect(j!.lastMovementOtherBranch).toBe(true);
    expect(j!.value).toBe('1850.00');
    // The branch the goods left has nothing on the shelf any more, so it has no row.
    expect(data.rows.filter((row) => row.itemCode === 'J-8001')).toHaveLength(1);
  });

  it('does not let a transfer between two warehouses restart the idle age', async () => {
    const data = await report();
    const k = data.rows.find((row) => row.itemCode === 'K-9001')!;
    expect(k.ageDays).toBe(263);
    expect(k.lastMovementOn).toBe('2026-01-10');
    expect(k.lastMovementType).toBe('PURCHASE_INVOICE');
    expect(k.lastMovementOtherBranch).toBe(false);
  });

  it('runs the idle age from the last sale, not from later internal documents', async () => {
    const data = await report();
    const l = data.rows.find((row) => row.itemCode === 'L-1001')!;
    expect(l.lastMovementOn).toBe('2026-02-01');
    expect(l.lastMovementType).toBe('SALES_INVOICE');
    expect(l.ageDays).toBe(241);
    expect(l.value).toBe('760.00');
  });

  it('runs an item that was never sold from the day it arrived, not from a purchase return', async () => {
    const data = await report();
    const m = data.rows.find((row) => row.itemCode === 'M-2001')!;
    expect(m.lastMovementOn).toBe('2026-03-01');
    expect(m.lastMovementType).toBe('PURCHASE_INVOICE');
    expect(m.ageDays).toBe(213);
    expect(m.value).toBe('900.00');
  });

  it('does not let a later purchase restart the idle age of stock that has not sold', async () => {
    const data = await report();
    const n = data.rows.find((row) => row.itemCode === 'N-3001')!;
    expect(n.lastMovementOn).toBe('2026-02-01');
    expect(n.lastMovementType).toBe('SALES_INVOICE');
    expect(n.ageDays).toBe(241);
    expect(n.value).toBe('650.00');
  });

  it('runs an item that was never sold from its first arrival, not from a later purchase', async () => {
    const data = await report();
    const p = data.rows.find((row) => row.itemCode === 'P-1001')!;
    expect(p.lastMovementOn).toBe('2026-01-01');
    expect(p.lastMovementType).toBe('PURCHASE_INVOICE');
    expect(p.ageDays).toBe(272);
    expect(p.value).toBe('200.00');
  });

  it('hides a zero balance by default and shows it when asked', async () => {
    const hidden = await report();
    expect(hidden.rows.map((row) => row.itemCode)).not.toContain('G-5001');
    const shown = await report({ excludeZero: false });
    const g = shown.rows.find((row) => row.itemCode === 'G-5001')!;
    expect(g.quantity).toBe('0.0000');
    expect(g.value).toBe('0.00');
  });

  it('shows a negative balance with a warning instead of dropping it', async () => {
    const data = await report();
    const d = data.rows.find((row) => row.itemCode === 'D-3001')!;
    expect(d.negative).toBe(true);
    expect(d.quantity).toBe('-5.0000');
    expect(data.totals.negativeRows).toBe(1);
    // Its money is on its own line, not folded into the stagnant total.
    expect(data.totals.negativeValue).toBe(d.value);
  });

  it('marks a cost that came from a fallback as estimated', async () => {
    const data = await report();
    const e = data.rows.find((row) => row.itemCode === 'E-4001')!;
    expect(e.costEstimated).toBe(true);
    expect(e.unitCost).toBe('0.0000');
    expect(data.rows.find((row) => row.itemCode === 'A-1042')?.costEstimated).toBe(false);
  });

  it('filters by the kind of the last movement', async () => {
    // A transfer is never a last movement now, so asking for one returns nothing.
    const transfers = await report({ movementType: 'TRANSFER' });
    expect(transfers.rows).toHaveLength(0);
    const sales = await report({ movementType: 'SALE' });
    expect(sales.rows.map((row) => row.itemCode)).toContain('A-1042');
    const purchases = await report({ movementType: 'PURCHASE' });
    expect(purchases.rows.map((row) => row.itemCode)).not.toContain('A-1042');
  });

  it('hides the money columns from a caller who may not read cost', async () => {
    const data = await report({}, false);
    expect(data.costVisible).toBe(false);
    expect(data.totals.value).toBeNull();
    expect(data.totals.negativeValue).toBeNull();
    for (const row of data.rows) {
      expect(row.value).toBeNull();
      expect(row.unitCost).toBeNull();
    }
  });

  it('totals the stagnant value without the negative balances', async () => {
    const data = await report();
    const expected = data.rows
      .filter((row) => !row.negative)
      .reduce((sum, row) => sum.plus(row.value ?? 0), new Prisma.Decimal(0))
      .toFixed(2);
    expect(data.totals.value).toBe(expected);
    expect(data.totals.items).toBe(data.rows.length);
    // The two lines together are the whole report, and the negative line is
    // the exact sum of the negative rows - nothing is counted twice or lost.
    const negative = data.rows
      .filter((row) => row.negative)
      .reduce((sum, row) => sum.plus(row.value ?? 0), new Prisma.Decimal(0));
    expect(data.totals.negativeValue).toBe(negative.toFixed(2));
    expect(
      new Prisma.Decimal(data.totals.value!).plus(new Prisma.Decimal(data.totals.negativeValue!)).toFixed(2),
    ).toBe(data.rows.reduce((sum, row) => sum.plus(row.value ?? 0), new Prisma.Decimal(0)).toFixed(2));
  });
});
