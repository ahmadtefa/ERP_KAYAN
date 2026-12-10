import { Prisma } from '@prisma/client';
import { grossProfit, netRevenueBeforeTax } from './gross-profit';

const d = (v: string) => new Prisma.Decimal(v);

describe('gross profit', () => {
  it('is net revenue before tax less cost', () => {
    expect(
      netRevenueBeforeTax({ totalAmount: d('1140.00'), taxAmount: d('140.00') }).toFixed(2),
    ).toBe('1000.00');
    expect(
      grossProfit({
        taxAmount: d('140.00'),
        totalAmount: d('1140.00'),
        costOfGoods: d('600.00'),
        documentType: 'INVOICE',
      }).toFixed(2),
    ).toBe('400.00');
  });

  it('uses the discounted revenue, not the pre-discount subtotal', () => {
    expect(
      grossProfit({
        taxAmount: d('140.00'),
        totalAmount: d('1040.00'),
        costOfGoods: d('600.00'),
      }).toFixed(2),
    ).toBe('300.00');
  });

  it('a credit note takes revenue and cost back, so its profit is negative', () => {
    expect(
      grossProfit({
        taxAmount: d('140.00'),
        totalAmount: d('1140.00'),
        costOfGoods: d('600.00'),
        documentType: 'CREDIT_NOTE',
      }).toFixed(2),
    ).toBe('-400.00');
  });

  it('a sale and its full return in one period cancel out', () => {
    const sale = grossProfit({
      taxAmount: d('140.00'),
      totalAmount: d('1140.00'),
      costOfGoods: d('600.00'),
      documentType: 'INVOICE',
    });
    const back = grossProfit({
      taxAmount: d('140.00'),
      totalAmount: d('1140.00'),
      costOfGoods: d('600.00'),
      documentType: 'CREDIT_NOTE',
    });
    expect(sale.plus(back).toFixed(2)).toBe('0.00');
  });
});
