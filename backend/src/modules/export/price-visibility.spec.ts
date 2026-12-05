import { applyPriceVisibility, resolvePriceVisibility } from './price-visibility';
import { toPrintHtml } from './writers';
import { ReportTable } from './report-table';

const table: ReportTable = {
  slug: 'items',
  titleEn: 'Items',
  titleAr: 'الأصناف',
  meta: [],
  columns: [
    { key: 'code', labelEn: 'Code', labelAr: 'الكود' },
    { key: 'salePrice', labelEn: 'Sale price', labelAr: 'سعر البيع', numeric: true },
    { key: 'purchasePrice', labelEn: 'Purchase price', labelAr: 'سعر الشراء', numeric: true },
    { key: 'quantity', labelEn: 'Quantity', labelAr: 'الكمية', numeric: true },
  ],
  rows: [{ code: 'A1', salePrice: '20', purchasePrice: '10', quantity: '3' }],
  totals: [],
  notes: [],
};

describe('applyPriceVisibility', () => {
  it('preserves the existing table when both prices are visible', () => {
    expect(applyPriceVisibility(table, {})).toBe(table);
  });

  it('hides sale price without changing the source table or cost', () => {
    const result = applyPriceVisibility(table, { showSalePrice: 'false' });
    expect(result.columns.map((column) => column.key)).toEqual(['code', 'purchasePrice', 'quantity']);
    expect(result.rows[0]).toEqual({ code: 'A1', purchasePrice: '10', quantity: '3' });
    expect(table.rows[0].salePrice).toBe('20');
  });

  it('hides the stock card and variance money columns by key, whatever the label says', () => {
    const ledger: ReportTable = {
      ...table,
      slug: 'stock-ledger',
      columns: [
        { key: 'reference', labelEn: 'Reference', labelAr: 'المرجع' },
        // Labels chosen to contain no cost wording on purpose: the column
        // must still hide, by its key.
        { key: 'totalCost', labelEn: 'Movement', labelAr: 'حركة', numeric: true },
        { key: 'varianceValue', labelEn: 'Difference', labelAr: 'فرق', numeric: true },
        { key: 'runningValue', labelEn: 'Running', labelAr: 'جارٍ', numeric: true },
        { key: 'quantity', labelEn: 'Quantity', labelAr: 'الكمية', numeric: true },
      ],
      rows: [{ reference: 'ST 1', totalCost: '40', varianceValue: '5', runningValue: '90', quantity: '4' }],
    };
    const result = applyPriceVisibility(ledger, { showCost: 'false' });
    expect(result.columns.map((column) => column.key)).toEqual(['reference', 'quantity']);
    expect(result.rows[0]).toEqual({ reference: 'ST 1', quantity: '4' });
  });

  it('hides cost independently', () => {
    const result = applyPriceVisibility(table, { showCost: 'false' });
    expect(result.columns.map((column) => column.key)).toEqual(['code', 'salePrice', 'purchasePrice', 'quantity']);
    expect(result.rows[0]).toEqual({ code: 'A1', salePrice: '20', purchasePrice: '10', quantity: '3' });
  });

  it('hides both categories when both options are false', () => {
    const result = applyPriceVisibility(table, { showSalePrice: 'false', showPurchasePrice: 'false', showCost: 'false' });
    expect(result.columns.map((column) => column.key)).toEqual(['code', 'quantity']);
    expect(result.rows[0]).toEqual({ code: 'A1', quantity: '3' });
  });

  it('removes sales invoice monetary details when sale price is hidden', () => {
    const invoice: ReportTable = {
      ...table,
      slug: 'sales-invoice',
      columns: [
        { key: 'itemCode', labelEn: 'Item code', labelAr: 'كود الصنف' },
        { key: 'quantity', labelEn: 'Quantity', labelAr: 'الكمية', numeric: true },
        { key: 'unitPrice', labelEn: 'Unit price', labelAr: 'سعر الوحدة', numeric: true },
        { key: 'lineTotal', labelEn: 'Line total', labelAr: 'الإجمالي', numeric: true },
      ],
      rows: [{ itemCode: 'A1', quantity: '2', unitPrice: '5', lineTotal: '10' }],
      totals: [{ labelEn: 'Total', labelAr: 'الإجمالي', value: '10' }],
    };
    const result = applyPriceVisibility(invoice, { showSalePrice: false });
    expect(result.columns.map((column) => column.key)).toEqual(['itemCode', 'quantity']);
    expect(result.rows[0]).toEqual({ itemCode: 'A1', quantity: '2' });
    expect(result.totals).toHaveLength(0);
  });
});

describe('applyPriceVisibility on the finished output', () => {
  // The screen is not the last word: the printed page and the PDF are built
  // from this table, so the hidden figure must be absent from the HTML itself,
  // not merely from a widget the user is looking at.
  const invoice: ReportTable = {
    slug: 'sales-invoice',
    titleEn: 'Sales invoice',
    titleAr: 'فاتورة بيع',
    meta: [],
    columns: [
      { key: 'itemCode', labelEn: 'Item', labelAr: 'الصنف' },
      { key: 'quantity', labelEn: 'Quantity', labelAr: 'الكمية', numeric: true },
      { key: 'unitPrice', labelEn: 'Unit price', labelAr: 'سعر الوحدة', numeric: true },
      { key: 'purchasePrice', labelEn: 'Cost', labelAr: 'التكلفة', numeric: true },
      { key: 'lineTotal', labelEn: 'Line total', labelAr: 'إجمالي السطر', numeric: true },
    ],
    rows: [
      { itemCode: 'A1', quantity: '2', unitPrice: '150.00', purchasePrice: '90.00', lineTotal: '300.00' },
    ],
    totals: [
      { labelEn: 'Cost', labelAr: 'التكلفة', value: '180.00' },
      { labelEn: 'Total', labelAr: 'الإجمالي', value: '300.00' },
    ],
    notes: [],
  };

  it('leaves no hidden cost in the rendered print page', () => {
    const shown = toPrintHtml(invoice, 'en', 'KAYAN', { generatedAt: new Date('2026-10-27T00:00:00Z') });
    expect(shown).toContain('90.00');
    expect(shown).toContain('180.00');

    const hiddenCost = applyPriceVisibility(invoice, { showCost: false });
    const page = toPrintHtml(hiddenCost, 'en', 'KAYAN', { generatedAt: new Date('2026-10-27T00:00:00Z') });
    expect(page).not.toContain('90.00');
    expect(page).not.toContain('180.00');
    // The selling side is a different figure and is still there.
    expect(page).toContain('150.00');
  });

  it('leaves no hidden sale price in the rendered print page', () => {
    const hiddenSale = applyPriceVisibility(invoice, { showSalePrice: false });
    const page = toPrintHtml(hiddenSale, 'en', 'KAYAN', { generatedAt: new Date('2026-10-27T00:00:00Z') });
    expect(page).not.toContain('150.00');
    expect(page).not.toContain('300.00');
    expect(page).toContain('90.00');
  });

  it('hides both independently: cost off, sale price on', () => {
    const page = toPrintHtml(
      applyPriceVisibility(invoice, { showSalePrice: true, showCost: false }),
      'ar',
      'المروه',
      { generatedAt: new Date('2026-10-27T00:00:00Z') },
    );
    expect(page).not.toContain('90.00');
    expect(page).toContain('150.00');
    // Quantities never disappear: the copy must still add up to the same goods.
    expect(page).toContain('2');
  });
});

it('removes profit, cost values outside the column list, and derived purchase totals', () => {
  const report: ReportTable = {
    slug: 'sales',
    titleEn: 'Sales', titleAr: 'المبيعات', meta: [], notes: [],
    columns: [
      { key: 'grossProfit', labelEn: 'Gross profit', labelAr: 'مجمل الربح' },
      { key: 'totalAmount', labelEn: 'Total', labelAr: 'الإجمالي' },
    ],
    rows: [{ grossProfit: '99', costOfGoods: '101', totalAmount: '200' }],
    totals: [{ labelEn: 'Gross profit', labelAr: 'مجمل الربح', value: '99' }],
  };
  const sales = applyPriceVisibility(report, { showCost: false });
  expect(sales.columns.map(column => column.key)).toEqual(['totalAmount']);
  expect(sales.rows).toEqual([{ totalAmount: '200' }]);
  expect(sales.totals).toEqual([]);
  const purchases = applyPriceVisibility({ ...report, slug: 'purchases' }, { showPurchasePrice: false, showCost: false });
  expect(purchases.columns).toEqual([]);
  expect(purchases.rows).toEqual([{}]);
});

describe('resolvePriceVisibility', () => {
  const allowed = { isSuperAdmin: false, permissions: ['inventory.items.read', 'inventory.cost.read', 'purchases.price.read', 'sales.price.read'] };
  const clerk = { isSuperAdmin: false, permissions: ['inventory.items.read'] };

  it('honours the request of a caller who may read costs', () => {
    expect(resolvePriceVisibility(allowed, { showSalePrice: 'true', showPurchasePrice: 'true', showCost: 'false' })).toEqual({
      showSalePrice: 'true',
      showPurchasePrice: 'true',
      showCost: 'false',
    });
  });

  it('forces costs off for a caller without the cost permission, whatever the link says', () => {
    expect(resolvePriceVisibility(clerk, { showSalePrice: 'true', showPurchasePrice: 'true', showCost: 'true' })).toEqual({
      showSalePrice: false,
      showPurchasePrice: false,
      showCost: false,
    });
  });

  it('never lets a stranger turn costs back on, even when the query omits them', () => {
    const options = resolvePriceVisibility(clerk, {});
    const priced: ReportTable = {
      slug: 'inventory-valuation',
      titleEn: 'Valuation',
      titleAr: 'تقييم المخزون',
      meta: [],
      columns: [
        { key: 'itemCode', labelEn: 'Item', labelAr: 'الصنف' },
        { key: 'averageCost', labelEn: 'Average cost', labelAr: 'متوسط التكلفة', numeric: true },
      ],
      rows: [{ itemCode: 'A1', averageCost: '90.00' }],
      totals: [],
      notes: [],
    };
    expect(JSON.stringify(applyPriceVisibility(priced, options))).not.toContain('90.00');
  });

  it('gives a super admin what they asked for', () => {
    expect(
      resolvePriceVisibility({ isSuperAdmin: true, permissions: [] }, { showCost: 'true' }),
    ).toEqual({ showSalePrice: undefined, showPurchasePrice: undefined, showCost: 'true' });
  });
});

describe('applyPriceVisibility on the stock list table', () => {
  const stockTable: ReportTable = {
    slug: 'stock',
    titleEn: 'Stock balances',
    titleAr: 'أرصدة المخزون',
    meta: [],
    columns: [
      { key: 'itemCode', labelEn: 'Item code', labelAr: 'كود الصنف' },
      { key: 'quantity', labelEn: 'Quantity', labelAr: 'الكمية', numeric: true },
      { key: 'averageCost', labelEn: 'Average cost', labelAr: 'متوسط التكلفة', numeric: true },
      // Generic key whose label says only "Value": it is the cost valuation
      // of stock and must leave together with averageCost.
      { key: 'value', labelEn: 'Value', labelAr: 'القيمة', numeric: true },
    ],
    rows: [{ itemCode: 'A1', quantity: '5', averageCost: '10.0000', value: '50.0000' }],
    totals: [],
    notes: [],
  };

  it('removes both the averageCost and the generic value column when cost is hidden', () => {
    const clerk = { isSuperAdmin: false, permissions: ['inventory.stock.read'] };
    const options = resolvePriceVisibility(clerk, { showCost: 'true' });
    const result = applyPriceVisibility(stockTable, options);
    expect(result.columns.map((c) => c.key)).toEqual(['itemCode', 'quantity']);
    expect(JSON.stringify(result)).not.toContain('50.0000');
    expect(JSON.stringify(result)).not.toContain('10.0000');
  });

  it('keeps the value column for a caller allowed to read cost', () => {
    const accountant = {
      isSuperAdmin: false,
      permissions: ['inventory.stock.read', 'inventory.cost.read'],
    };
    const options = resolvePriceVisibility(accountant, { showCost: 'true' });
    const result = applyPriceVisibility(stockTable, options);
    expect(result.columns.map((c) => c.key)).toContain('value');
    expect(JSON.stringify(result)).toContain('50.0000');
  });
});

it('hides purchase unit prices and derived amounts without exposing unlisted fields', () => {
  const purchase: ReportTable = {
    ...table,
    slug: 'purchase-invoice',
    columns: [
      { key: 'quantity', labelEn: 'Quantity', labelAr: 'الكمية' },
      { key: 'unitPrice', labelEn: 'Unit price', labelAr: 'سعر الوحدة' },
    ],
    rows: [{ quantity: '2', unitPrice: '12', netUnitPrice: '10', lineTotal: '20', paidAmount: '5' }],
  };
  const hidden = applyPriceVisibility(purchase, { showPurchasePrice: false });
  expect(hidden.columns.map(column => column.key)).toEqual(['quantity']);
  expect(hidden.rows).toEqual([{ quantity: '2' }]);
  expect(applyPriceVisibility(purchase, { showSalePrice: false, showPurchasePrice: true, showCost: false }).rows).toEqual(purchase.rows);
});

describe('header lines follow the cost rule', () => {
  it('drops the stock value line from a stock card when cost is hidden, keeps the quantity line', () => {
    const card: ReportTable = {
      ...table,
      slug: 'stock-ledger',
      meta: [
        { labelEn: 'On hand', labelAr: 'الرصيد', value: '5.0000' },
        { labelEn: 'Stock value', labelAr: 'قيمة المخزون', value: '100.0000' },
      ],
    };
    const hidden = applyPriceVisibility(card, { showCost: false });
    expect(hidden.meta.map((m) => m.labelEn)).toEqual(['On hand']);
  });
});
