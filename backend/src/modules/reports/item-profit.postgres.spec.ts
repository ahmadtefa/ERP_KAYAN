import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { ItemProfitService } from './item-profit.service';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE = '44444444-4444-4444-8444-444444444444';
const USER = '33333333-3333-4333-8333-333333333333';
const CUSTOMER = '55555555-5555-4555-8555-555555555555';

const vmReady =
  !!process.env.DATABASE_URL &&
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// The item profit report read from real documents: the figures each case in
/// the specification states, the order the report promises, and the rows it
/// keeps out of the totals. Documents are written straight into the tables so
/// the test proves the report's own arithmetic rather than the invoice
/// engine's (which has its own suites).
(vmReady ? describe : describe.skip)('item profit report (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let report: ItemProfitService;

  beforeEach(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe('TRUNCATE companies CASCADE');
    for (const stmt of [
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
      `INSERT INTO branches(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${BRANCH}','${COMPANY}','B','Branch','فرع',now())`,
      `INSERT INTO warehouses(id,"companyId","branchId",code,"nameEn","nameAr","isDefault","isActive","updatedAt") VALUES ('${WAREHOUSE}','${COMPANY}','${BRANCH}','W','Store','مخزن',true,true,now())`,
      `INSERT INTO users(id,"companyId",username,"fullNameEn","fullNameAr","passwordHash","updatedAt") VALUES ('${USER}','${COMPANY}','u','U','م','x',now())`,
      `INSERT INTO customers(id,"companyId",code,"nameEn","nameAr","updatedAt") VALUES ('${CUSTOMER}','${COMPANY}','C1','Buyer','مشتري',now())`,
    ]) {
      await prisma.$executeRawUnsafe(stmt);
    }
    report = new ItemProfitService(prisma as never);
  });

  afterEach(async () => { await prisma.$disconnect(); });

  const item = async (id: string, code: string, nameAr: string, active = true) => {
    await prisma.$executeRawUnsafe(
      `INSERT INTO items(id,"companyId",code,"nameEn","nameAr",unit,"isStockTracked","isActive","salePrice","purchasePrice","updatedAt")
       VALUES ('${id}','${COMPANY}','${code}','Item','${nameAr}','piece',true,${active},0,0,now())`,
    );
  };

  type Line = {
    itemId: string;
    quantity: string;
    /** The line's own value before tax, after its line discount. */
    lineTotal: string;
    taxAmount: string;
    /** The line's share of the invoice-level discount, before tax. */
    invoiceDiscount?: string;
    /** Quantity × unit cost of the movement this line wrote; null writes no movement. */
    unitCost?: string | null;
    /** 'IN' for a return line, 'OUT' for a sale line. */
    direction?: 'OUT' | 'IN';
  };

  let sequence = 0;
  const document = async (
    kind: 'INVOICE' | 'CREDIT_NOTE',
    date: string,
    lines: Line[],
  ) => {
    sequence += 1;
    const id = `99999999-9999-4999-8999-${String(sequence).padStart(12, '0')}`;
    const number = `${kind === 'INVOICE' ? 'SI' : 'SR'}-${String(sequence).padStart(6, '0')}`;
    await prisma.$executeRawUnsafe(
      `INSERT INTO sales_invoices(id,"companyId","branchId","invoiceNumber","invoiceDate","customerId",status,"documentType","warehouseId","updatedAt")
       VALUES ('${id}','${COMPANY}','${BRANCH}','${number}','${date}','${CUSTOMER}','POSTED','${kind}','${WAREHOUSE}',now())`,
    );
    let lineNumber = 0;
    for (const line of lines) {
      lineNumber += 1;
      const lineId = `88888888-8888-4888-8888-${String(sequence).padStart(6, '0')}${String(lineNumber).padStart(6, '0')}`;
      await prisma.$executeRawUnsafe(
        `INSERT INTO sales_invoice_lines(id,"invoiceId","lineNumber","itemId",description,quantity,"unitPrice","taxRate","taxAmount","lineTotal","invoiceDiscountAmount")
         VALUES ('${lineId}','${id}',${lineNumber},'${line.itemId}','line',${line.quantity},0,14,${line.taxAmount},${line.lineTotal},${line.invoiceDiscount ?? '0'})`,
      );
      if (line.unitCost === null || line.unitCost === undefined) continue;
      const direction = line.direction ?? (kind === 'INVOICE' ? 'OUT' : 'IN');
      await prisma.$executeRawUnsafe(
        `INSERT INTO stock_movements(id,"companyId","branchId","warehouseId","itemId","movementDate",direction,quantity,"unitCost","totalCost","sourceLineId","referenceType","referenceId")
         VALUES (gen_random_uuid(),'${COMPANY}','${BRANCH}','${WAREHOUSE}','${line.itemId}','${date}','${direction}',${line.quantity},${line.unitCost},0,'${lineId}','SALES_INVOICE','${id}')`,
      );
    }
  };

  const read = () => report.report(COMPANY, { from: '2026-12-01', to: '2026-12-08' }, { canSeeCost: true });

  it('case 1: a sale with a line discount, an invoice discount, tax inside the price and a return', async () => {
    await item('10010000-0000-4000-8000-000000001001', '1001', 'شاي معلب 250 جم');
    // 10 × 45.00 inclusive = 450.00, less 5% = 427.50; its 10% invoice discount
    // is 42.75; the price before tax is 450/1.14 = 394.7368 and the line stores
    // 427.50/1.14 = 375.0000 before the invoice discount.
    await document('INVOICE', '2026-12-02', [
      { itemId: '10010000-0000-4000-8000-000000001001', quantity: '10', lineTotal: '375.0000', taxAmount: '47.2500', invoiceDiscount: '37.5000', unitCost: '30' },
    ]);
    // Two came back at the same effective price: 76.95 inclusive = 67.50 before tax.
    await document('CREDIT_NOTE', '2026-12-05', [
      { itemId: '10010000-0000-4000-8000-000000001001', quantity: '2', lineTotal: '67.5000', taxAmount: '9.4500', unitCost: '30' },
    ]);

    const result = await read();
    const row = result.rows[0];
    expect(row.code).toBe('1001');
    expect(row.quantity).toBe('8.000');
    expect(row.revenue).toBe('270.00');
    expect(row.tax).toBe('37.80');
    expect(row.cost).toBe('240.00');
    expect(row.margin).toBe('30.00');
    expect(row.marginPercent).toBe('11.11');
    expect(row.alert).toBeNull();
  });

  it('case 2: goods that cost nothing earn their whole price', async () => {
    await item('10020000-0000-4000-8000-000000001002', '1002', 'سكر 1 كجم');
    await document('INVOICE', '2026-12-02', [
      { itemId: '10020000-0000-4000-8000-000000001002', quantity: '5', lineTotal: '131.5789', taxAmount: '18.4211', unitCost: '0' },
    ]);

    const row = (await read()).rows[0];
    expect(row.revenue).toBe('131.58');
    expect(row.cost).toBe('0.00');
    expect(row.margin).toBe('131.58');
    expect(row.marginPercent).toBe('100.00');
    expect(row.alert).toBeNull();
  });

  it('case 3: a line that sold for nothing is a cost with no revenue', async () => {
    await item('10030000-0000-4000-8000-000000001003', '1003', 'لبن 1 لتر');
    await document('INVOICE', '2026-12-02', [
      { itemId: '10030000-0000-4000-8000-000000001003', quantity: '2', lineTotal: '0', taxAmount: '0', unitCost: '25' },
    ]);

    const row = (await read()).rows[0];
    expect(row.revenue).toBe('0.00');
    expect(row.cost).toBe('50.00');
    expect(row.margin).toBe('-50.00');
    expect(row.marginPercent).toBeNull();
    expect(row.alert).toBe('ZERO_REVENUE');
  });

  it('case 4: an item sold below its cost is flagged, with a negative margin', async () => {
    await item('10040000-0000-4000-8000-000000001004', '1004', 'زيت 2 لتر');
    await document('INVOICE', '2026-12-02', [
      { itemId: '10040000-0000-4000-8000-000000001004', quantity: '4', lineTotal: '210.5263', taxAmount: '29.4737', unitCost: '65' },
    ]);

    const row = (await read()).rows[0];
    expect(row.revenue).toBe('210.53');
    expect(row.cost).toBe('260.00');
    expect(row.margin).toBe('-49.47');
    expect(row.marginPercent).toBe('-23.50');
    expect(row.alert).toBe('BELOW_COST');
  });

  it('case 5: equal margins break by revenue, equal revenue breaks by item code', async () => {
    await item('10010000-0000-4000-8000-000000001001', '1001', 'شاي');
    await item('10060000-0000-4000-8000-000000001006', '1006', 'مياه');
    await item('10070000-0000-4000-8000-000000001007', '1007', 'عصير مانجو');
    // Each earns 30.00: 1001 on 270.00, 1006 and 1007 on 100.00 each.
    await document('INVOICE', '2026-12-02', [
      { itemId: '10010000-0000-4000-8000-000000001001', quantity: '10', lineTotal: '270.0000', taxAmount: '37.8000', unitCost: '24' },
      { itemId: '10060000-0000-4000-8000-000000001006', quantity: '10', lineTotal: '100.0000', taxAmount: '14.0000', unitCost: '7' },
      { itemId: '10070000-0000-4000-8000-000000001007', quantity: '5', lineTotal: '100.0000', taxAmount: '14.0000', unitCost: '14' },
    ]);

    const codes = (await read()).rows.map((row) => row.code);
    expect(codes).toEqual(['1001', '1006', '1007']);
  });

  it('case 6: an item whose cost the books never recorded stays out of the totals and is named in the note', async () => {
    await item('10080000-0000-4000-8000-000000001008', '1008', 'جبنة رومي');
    await item('10010000-0000-4000-8000-000000001001', '1001', 'شاي');
    await document('INVOICE', '2026-12-02', [
      { itemId: '10010000-0000-4000-8000-000000001001', quantity: '2', lineTotal: '100.0000', taxAmount: '14.0000', unitCost: '30' },
      // No movement at all: the goods left without the books ever pricing them.
      { itemId: '10080000-0000-4000-8000-000000001008', quantity: '3', lineTotal: '90.0000', taxAmount: '12.6000', unitCost: null },
    ]);

    const result = await read();
    expect(result.rows.map((row) => row.code)).toEqual(['1001', '1008']);
    const unknown = result.rows[1];
    expect(unknown.alert).toBe('COST_UNKNOWN');
    expect(unknown.cost).toBeNull();
    expect(unknown.margin).toBeNull();
    expect(unknown.marginPercent).toBeNull();
    expect(unknown.revenue).toBe('90.00');
    expect(result.totals.revenue).toBe('100.00');
    expect(result.totals.cost).toBe('60.00');
    expect(result.totals.items).toBe(1);
    expect(result.excluded).toEqual({ items: 1, revenue: '90.00', quantity: '3.000' });
  });

  it('case 7: the totals add up the rounded rows, so the last piaster is where the specification says', async () => {
    const ids: string[] = [];
    for (let index = 1; index <= 10; index += 1) {
      const id = `20010000-0000-4000-8000-${String(index).padStart(12, '0')}`;
      ids.push(id);
      await item(id, `20${String(index).padStart(2, '0')}`, `صنف ${index}`);
      await document('INVOICE', '2026-12-02', [
        { itemId: id, quantity: '1', lineTotal: '50.0439', taxAmount: '7.0061', unitCost: '40' },
      ]);
    }

    const result = await read();
    expect(result.rows).toHaveLength(10);
    expect(result.rows[0].revenue).toBe('50.04');
    expect(result.rows[0].margin).toBe('10.04');
    expect(result.rows[0].marginPercent).toBe('20.06');
    expect(result.totals.revenue).toBe('500.40');
    expect(result.totals.cost).toBe('400.00');
    expect(result.totals.margin).toBe('100.40');
  });

  it('case 9: an exempt line inside a taxed invoice is not taxed, and the invoice discount still reaches it', async () => {
    await item('30030000-0000-4000-8000-000000003003', '3003', 'صنف خاضع');
    await item('30040000-0000-4000-8000-000000003004', '3004', 'صنف معفى');
    // 2 × 114.00 = 228.00 inclusive; 1 × 100.00 = 100.00 with no tax at all.
    // The 10% invoice discount is 32.80 inclusive: 22.80 on the taxed line and
    // 10.00 on the exempt one.
    await document('INVOICE', '2026-12-02', [
      { itemId: '30030000-0000-4000-8000-000000003003', quantity: '2', lineTotal: '200.0000', taxAmount: '25.2000', invoiceDiscount: '20.0000', unitCost: '30' },
      { itemId: '30040000-0000-4000-8000-000000003004', quantity: '1', lineTotal: '100.0000', taxAmount: '0', invoiceDiscount: '10.0000', unitCost: '40' },
    ]);

    const rows = (await read()).rows;
    const taxed = rows.find((row) => row.code === '3003')!;
    const exempt = rows.find((row) => row.code === '3004')!;
    expect(taxed.revenue).toBe('180.00');
    expect(taxed.tax).toBe('25.20');
    expect(exempt.revenue).toBe('90.00');
    expect(exempt.tax).toBe('0.00');
  });

  it('a reader without the cost permission gets the figures but none of the money columns', async () => {
    await item('10010000-0000-4000-8000-000000001001', '1001', 'شاي');
    await document('INVOICE', '2026-12-02', [
      { itemId: '10010000-0000-4000-8000-000000001001', quantity: '2', lineTotal: '100.0000', taxAmount: '14.0000', unitCost: '30' },
    ]);

    const result = await report.report(COMPANY, { from: '2026-12-01', to: '2026-12-08' }, { canSeeCost: false });
    expect(result.canSeeCost).toBe(false);
    expect(result.rows[0].revenue).toBe('100.00');
    expect(result.rows[0].cost).toBeNull();
    expect(result.rows[0].margin).toBeNull();
    expect(result.rows[0].marginPercent).toBeNull();
    expect(result.totals.cost).toBeNull();
    expect(result.totals.margin).toBeNull();
  });

  it('only documents dated inside the period count, and a stopped item leaves the report', async () => {
    await item('10010000-0000-4000-8000-000000001001', '1001', 'شاي');
    await item('10050000-0000-4000-8000-000000001005', '1005', 'مكرونة', false);
    // Before the period starts, so it must not appear.
    await document('INVOICE', '2026-11-30', [
      { itemId: '10010000-0000-4000-8000-000000001001', quantity: '1', lineTotal: '100.0000', taxAmount: '14.0000', unitCost: '30' },
    ]);
    await document('INVOICE', '2026-12-03', [
      { itemId: '10010000-0000-4000-8000-000000001001', quantity: '1', lineTotal: '50.0000', taxAmount: '7.0000', unitCost: '30' },
      { itemId: '10050000-0000-4000-8000-000000001005', quantity: '1', lineTotal: '40.0000', taxAmount: '5.6000', unitCost: '15' },
    ]);

    const result = await read();
    expect(result.rows.map((row) => row.code)).toEqual(['1001']);
    expect(result.totals.revenue).toBe('50.00');

    const withStopped = await report.report(
      COMPANY,
      { from: '2026-12-01', to: '2026-12-08', includeStopped: true },
      { canSeeCost: true },
    );
    expect(withStopped.rows.map((row) => row.code)).toEqual(['1005', '1001']);
  });
});
