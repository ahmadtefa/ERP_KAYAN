import { Prisma } from '@prisma/client';

import { lineTaxAndCost } from './line-tax-cost';

/// The car from the review: 300,000 of goods with 42,000 of tax the company may
/// not claim back. The stock - and so the asset it later becomes - is 342,000,
/// and only the claimable part ever reaches the VAT account.
describe('a purchase line whose tax is not deductible', () => {
  it('puts the whole tax into the cost of the goods', () => {
    const line = lineTaxAndCost({
      lineTotal: '300000',
      landedCostAmount: '0',
      taxRate: '14',
      allocatedTax: '0',
      nonDeductibleTax: true,
    });
    expect(line.taxAmount.toFixed(4)).toBe('42000.0000');
    expect(line.nonDeductibleTaxAmount.toFixed(4)).toBe('42000.0000');
    expect(line.inventoryCostTotal.toFixed(4)).toBe('342000.0000');
  });

  it('leaves the cost at the goods value when the tax is deductible', () => {
    const line = lineTaxAndCost({
      lineTotal: '300000',
      landedCostAmount: '0',
      taxRate: '14',
      allocatedTax: '0',
      nonDeductibleTax: false,
    });
    expect(line.taxAmount.toFixed(4)).toBe('42000.0000');
    expect(line.nonDeductibleTaxAmount.toFixed(4)).toBe('0.0000');
    expect(line.inventoryCostTotal.toFixed(4)).toBe('300000.0000');
  });

  it('adds the non-deductible tax on top of the landed cost, not instead of it', () => {
    const line = lineTaxAndCost({
      lineTotal: '100',
      landedCostAmount: '10',
      taxRate: '14',
      allocatedTax: '1.4',
      nonDeductibleTax: true,
    });
    // 100 goods + 10 freight + 15.40 tax (14 on the goods, 1.40 on the freight).
    expect(line.taxAmount.toFixed(4)).toBe('15.4000');
    expect(line.inventoryCostTotal.toFixed(4)).toBe('125.4000');
  });
});
