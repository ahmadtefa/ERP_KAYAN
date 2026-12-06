import { Prisma } from '@prisma/client';

import { DOCUMENT_KINDS, DOCUMENT_SPECS, DocumentsService } from './documents.service';
import { toPrintHtml } from './writers';

describe('document export catalogue', () => {
  it('names every printable document and the permission that opens it', () => {
    expect(DOCUMENT_KINDS).toEqual([
      'sales-invoice',
      'purchase-invoice',
      'sales-order',
      'purchase-order',
      'sales-quotation',
      'cash-voucher',
      'stock-voucher',
      'journal-entry',
    ]);
    for (const kind of DOCUMENT_KINDS) {
      expect(DOCUMENT_SPECS[kind].readPermission).toMatch(/\./);
      expect(DOCUMENT_SPECS[kind].exportPermission).toMatch(/\./);
    }
  });

  it('requires inventory read and export permissions for stock vouchers', () => {
    expect(DOCUMENT_SPECS['stock-voucher']).toEqual({
      kind: 'stock-voucher',
      readPermission: 'inventory.stock.read',
      exportPermission: 'inventory.export',
    });
  });

  it('scopes every individual document export to the callers assigned branches', async () => {
    const delegates = [
      ['sales-invoice', 'salesInvoice'],
      ['purchase-invoice', 'purchaseInvoice'],
      ['sales-order', 'salesOrder'],
      ['purchase-order', 'purchaseOrder'],
      ['sales-quotation', 'quotation'],
      ['cash-voucher', 'cashVoucher'],
      ['stock-voucher', 'stockDocument'],
      ['journal-entry', 'journalEntry'],
    ] as const;
    const branchScope = ['branch-a', 'branch-b'];

    for (const [kind, delegate] of delegates) {
      const findFirst = jest.fn().mockResolvedValue(null);
      const service = new DocumentsService({ [delegate]: { findFirst } } as never);
      await expect(
        service.build(kind, 'company-1', 'document-1', 'en', branchScope),
      ).rejects.toThrow(/not found/i);
      expect(findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ branchId: { in: branchScope } }),
        }),
      );
    }
  });

  it('exports a quotation with the permissions its own screens use', () => {
    // A quotation is a document like an invoice, but it is not an invoice:
    // reading and exporting it follow the quotation permissions.
    expect(DOCUMENT_SPECS['sales-quotation'].readPermission).toBe(
      'sales.quotations.read',
    );
    expect(DOCUMENT_SPECS['sales-quotation'].exportPermission).toBe(
      'sales.quotations.export',
    );
  });
});

describe('quotation spreadsheet export', () => {
  const d = (value: string) => new Prisma.Decimal(value);
  const quotation = {
    id: 'quotation-1',
    quotationNumber: 'QT-000010',
    quotationDate: new Date('2026-10-20'),
    validUntil: new Date('2026-11-19'),
    subject: 'Windows',
    currency: 'EGP',
    version: 1,
    status: 'DRAFT',
    subTotal: d('300.0000'),
    discountTotal: d('0.0000'),
    totalAmount: d('300.0000'),
    terms: null,
    customer: { code: 'C-1', nameEn: 'Alpha', nameAr: 'ألفا' },
    columns: [
      { key: 'description', visible: true, width: 4 },
      { key: 'quantity', visible: true, width: 1 },
      { key: 'color', labelEn: 'Colour', labelAr: 'اللون', visible: true, width: 2, numeric: false },
    ],
    tables: [
      {
        title: 'Windows',
        discountTotal: d('0.0000'),
        lines: [
          {
            description: 'Window 120',
            item: { code: 'W-1', nameEn: 'Window', nameAr: 'شباك' },
            countryOfOrigin: null,
            unit: 'PCS',
            quantity: d('1.0000'),
            unitPrice: d('100.0000'),
            lineTotal: d('100.0000'),
            customValues: { color: 'أزرق / Blue' },
          },
          {
            description: 'Window 150',
            item: { code: 'W-2', nameEn: 'Window', nameAr: 'شباك' },
            countryOfOrigin: null,
            unit: 'PCS',
            quantity: d('2.0000'),
            unitPrice: d('100.0000'),
            lineTotal: d('200.0000'),
            customValues: null,
          },
        ],
      },
    ],
  };

  type ExportedTable = {
    columns: Array<{ key: string; labelEn: string; labelAr: string; numeric?: boolean }>;
    rows: Array<Record<string, unknown>>;
  };

  const build = async () =>
    (await new DocumentsService({
      quotation: { findFirst: jest.fn().mockResolvedValue(quotation) },
    } as never).build('sales-quotation', 'company-1', 'quotation-1', 'en')) as unknown as ExportedTable;

  it('exports a user-defined column with its own label instead of failing', async () => {
    const table = await build();
    const colour = table.columns.find((column) => column.key === 'color');
    expect(colour).toMatchObject({ labelEn: 'Colour', labelAr: 'اللون', numeric: false });
    expect(table.columns.find((column) => column.key === 'quantity')?.numeric).toBe(true);
  });

  it('puts each line value under its column and keeps blank cells aligned', async () => {
    const table = await build();
    expect(table.rows[0].color).toBe('أزرق / Blue');
    expect(table.rows[1].color).toBe('');
    expect(table.rows[1].description).toBe('Window 150');
  });

  it('never asks the built-in catalogue about a key it does not know', async () => {
    const table = await build();
    expect(table.columns.map((column) => column.key)).toEqual([
      'table',
      'description',
      'quantity',
      'color',
    ]);
  });
});

describe('printed invoice and voucher sums', () => {
  const d = (value: string) => new Prisma.Decimal(value);
  type Printed = {
    columns: Array<{ key: string }>;
    rows: Array<Record<string, string>>;
    totals: Array<{ labelEn: string; value: string }>;
  };
  const line = (over: Record<string, unknown> = {}) => ({
    lineNumber: 1,
    description: 'Item',
    item: { code: 'I-1', nameEn: 'Item', nameAr: 'صنف', unit: 'PCS' },
    unitName: null,
    unitQuantity: null,
    quantity: d('2'),
    unitPrice: d('100'),
    discountAmount: d('0'),
    invoiceDiscountAmount: d('0'),
    taxAmount: d('0'),
    lineTotal: d('200'),
    ...over,
  });
  const invoice = (over: Record<string, unknown> = {}, lines = [line()]) => ({
    invoiceNumber: 'INV-1',
    invoiceDate: new Date('2026-11-01'),
    status: 'POSTED',
    notes: null,
    customer: { code: 'C', nameEn: 'Cust', nameAr: 'عميل' },
    supplier: { code: 'S', nameEn: 'Sup', nameAr: 'مورد' },
    branch: null,
    subTotal: d('200'),
    taxAmount: d('0'),
    totalAmount: d('200'),
    paidAmount: d('0'),
    landedCostAmount: d('0'),
    lines,
    ...over,
  });
  const sales = async (row: unknown) =>
    (await new DocumentsService({ salesInvoice: { findFirst: jest.fn().mockResolvedValue(row) } } as never).build('sales-invoice', 'c', 'i', 'en')) as unknown as Printed;
  const purchase = async (row: unknown) =>
    (await new DocumentsService({ purchaseInvoice: { findFirst: jest.fn().mockResolvedValue(row) } } as never).build('purchase-invoice', 'c', 'i', 'en')) as unknown as Printed;

  it('prints no discount column, tax row or paid rows when there is nothing to show', async () => {
    const table = await sales(invoice());
    expect(table.columns.map((c) => c.key)).not.toContain('discount');
    // An invoice with no tax says nothing about tax: no 0.00 line to confuse a customer.
    expect(table.columns.map((c) => c.key)).not.toContain('taxAmount');
    expect(table.totals.map((t) => t.labelEn)).toEqual(['Subtotal', 'Total']);
  });

  it('prints the tax as its own row and column once the invoice carries tax', async () => {
    // The till's own split: 145.00 paid, 127.19 goods, 17.81 tax.
    const table = await sales(
      invoice({ subTotal: d('127.1930'), taxAmount: d('17.8070'), totalAmount: d('145.0000') }, [
        line({ quantity: d('1'), unitPrice: d('127.1930'), taxAmount: d('17.8070'), lineTotal: d('127.1930') }),
      ]),
    );
    expect(table.columns.map((c) => c.key)).toContain('taxAmount');
    expect(table.rows[0].taxAmount).toBe('17.81');
    expect(table.totals).toEqual([
      expect.objectContaining({ labelEn: 'Subtotal', value: '127.19' }),
      expect.objectContaining({ labelEn: 'Tax', value: '17.81' }),
      expect.objectContaining({ labelEn: 'Total', value: '145.00' }),
    ]);
    // The printed page - and the PDF, which is this page rendered - carries
    // the tax row and the total the customer paid.
    const html = toPrintHtml(table as never, 'ar', 'شركة المروه');
    expect(html).toContain('الضريبة');
    expect(html).toContain('145.00');
    expect(html).toContain('127.19');
  });

  it('prints each line discount plus its share of the invoice discount', async () => {
    const table = await sales(invoice({}, [line({ discountAmount: d('10'), invoiceDiscountAmount: d('5') })]));
    expect(table.columns.map((c) => c.key)).toContain('discount');
    expect(table.rows[0].discount).toBe('15.00');
  });

  it('prints paid and remaining under the total once something is paid', async () => {
    const table = await sales(invoice({ paidAmount: d('50') }));
    expect(table.totals.slice(-2)).toEqual([
      expect.objectContaining({ labelEn: 'Paid', value: '50.00' }),
      expect.objectContaining({ labelEn: 'Remaining', value: '150.00' }),
    ]);
  });

  it('prints landed charges on a purchase invoice so subtotal, tax and charges add up to the total', async () => {
    const table = await purchase(invoice({ landedCostAmount: d('30'), totalAmount: d('230') }));
    expect(table.totals.map((t) => [t.labelEn, t.value])).toEqual([
      ['Subtotal', '200.0000'],
      ['Tax', '0.0000'],
      ['Additional charges', '30.0000'],
      ['Total', '230.0000'],
    ]);
  });

  it('prints the unallocated part of a voucher as an on-account row', async () => {
    const voucher = {
      voucherNumber: 'RV-1', voucherDate: new Date('2026-11-01'), kind: 'RECEIPT', status: 'POSTED', description: null,
      amount: d('100'), notes: null, currency: 'EGP', counterpartyName: null, cashAccount: { code: 'B', nameEn: 'Bank', nameAr: 'بنك' }, customer: null, supplier: null,
      allocations: [{ amount: d('60'), salesInvoice: { invoiceNumber: 'INV-1' }, purchaseInvoice: null }],
    };
    const table = (await new DocumentsService({ cashVoucher: { findFirst: jest.fn().mockResolvedValue(voucher) } } as never).build('cash-voucher', 'c', 'v', 'en')) as unknown as Printed;
    expect(table.rows.map((r) => r.amount)).toEqual(['60.0000', '40.0000']);
  });
});
