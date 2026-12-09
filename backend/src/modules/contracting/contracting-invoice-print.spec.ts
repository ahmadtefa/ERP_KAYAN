import { contractingInvoiceHtml, PrintInvoice } from './contracting-invoice-print';

const lump: PrintInvoice = {
  invoiceNumber: 'TI-000001',
  invoiceDate: '2026-12-01',
  contractCode: 'K-1',
  titleAr: 'محطة مياه',
  customerName: 'شركة المياه',
  pricingMode: 'LUMP',
  showItemPrices: false,
  lumpAmount: '9000.00',
  lumpTaxRate: 14,
  discountType: null,
  discountPercent: 0,
  discountAmount: '0.00',
  subTotal: '9000.00',
  taxAmount: '1260.00',
  totalAmount: '10260.00',
  status: 'POSTED',
  notes: null,
  lines: [
    { lineNumber: 1, description: 'كابل', itemName: 'كابل', quantity: '20.0000', unitName: 'متر', unitPrice: '0.00', lineTotal: '0.00' },
    { lineNumber: 2, description: 'لوحة', itemName: 'لوحة', quantity: '2.0000', unitName: 'عدد', unitPrice: '0.00', lineTotal: '0.00' },
  ],
};

describe('the supply and installation invoice as it prints', () => {
  it('lump mode: the items carry a quantity and a unit and no money, one line for the whole station, and the tax once', () => {
    const html = contractingInvoiceHtml(lump, 'ar', false);
    expect(html).toContain('إجمالي أعمال التوريد والتركيب');
    expect(html).toContain('كابل');
    expect(html).toContain('متر');
    expect(html).toContain('<td class="num">20</td>');
    // No price and no line total anywhere: the items print with no money.
    expect(html).not.toContain('<td class="num">0.00</td>');
    // The tax appears once, on the lump total.
    expect(html.split('1260.00').length - 1).toBe(1);
    expect(html).toContain('10260.00');
    expect(html).toContain('dir="rtl"');
  });

  it('itemized mode prints each line with its own price and total', () => {
    const html = contractingInvoiceHtml(
      {
        ...lump,
        pricingMode: 'ITEMIZED',
        showItemPrices: true,
        subTotal: '1000.00',
        taxAmount: '140.00',
        totalAmount: '1140.00',
        lines: [
          { lineNumber: 1, description: 'كابل', itemName: 'كابل', quantity: '10.0000', unitName: 'متر', unitPrice: '100.00', lineTotal: '1000.00' },
        ],
      },
      'ar',
      false,
    );
    expect(html).toContain('100.00');
    expect(html).toContain('1000.00');
    expect(html).toContain('140.00');
  });
  it('an itemized invoice can keep its item prices off the customer copy', () => {
    const html = contractingInvoiceHtml(
      {
        ...lump,
        pricingMode: 'ITEMIZED',
        showItemPrices: false,
        subTotal: '1000.00',
        taxAmount: '140.00',
        totalAmount: '1140.00',
        lines: [
          { lineNumber: 1, description: 'كابل', itemName: 'كابل', quantity: '10.0000', unitName: 'متر', unitPrice: '100.00', lineTotal: '1000.00' },
        ],
      },
      'ar',
      false,
    );
    expect(html).toContain('كابل');
    expect(html).toContain('<td class="num">10</td>');
    expect(html).not.toContain('100.00');
    expect(html).not.toContain('السعر');
    expect(html).toContain('1000.00');
    expect(html).toContain('1140.00');
  });
  it('the invoice note prints under the totals, and only when there is one', () => {
    const withNote = contractingInvoiceHtml(
      { ...lump, notes: 'التركيب يوم 20 ديسمبر\nبعد إذن الموقع' },
      'ar',
      false,
    );
    expect(withNote).toContain('ملاحظات');
    expect(withNote).toContain('التركيب يوم 20 ديسمبر');
    expect(withNote).toContain('بعد إذن الموقع');

    const without = contractingInvoiceHtml({ ...lump, notes: '   ' }, 'ar', false);
    expect(without).not.toContain('ملاحظات');
  });
});
