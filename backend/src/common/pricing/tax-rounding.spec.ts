import { Prisma } from '@prisma/client';

import { absorbRoundingIntoLastTaxedLine } from './tax-rounding';

const D = (v: string | number) => new Prisma.Decimal(v);

describe('absorbRoundingIntoLastTaxedLine', () => {
  it('makes line taxes add up to the document tax', () => {
    const lines = [
      { lineTotal: D('10.0033'), taxAmount: D('1.4005'), taxRate: D(14) },
      { lineTotal: D('5.0033'), taxAmount: D('0.7005'), taxRate: D(14) },
    ];
    const t = absorbRoundingIntoLastTaxedLine(lines);
    expect(t.totalAmount.toFixed(4)).toBe(t.totalAmount.toDecimalPlaces(2).toFixed(4));
    expect(lines[0].taxAmount.plus(lines[1].taxAmount).toFixed(6)).toBe(t.taxAmount.toFixed(6));
    expect(lines[0].taxAmount.toFixed(4)).toBe('1.4005');
  });

  it('puts the difference on the last line that carries tax, skipping zero-rated lines', () => {
    const lines = [
      { lineTotal: D('10.00'), taxAmount: D('1.4003'), taxRate: D(14) },
      { lineTotal: D('5.00'), taxAmount: D(0), taxRate: D(0) },
    ];
    const t = absorbRoundingIntoLastTaxedLine(lines);
    expect(lines[1].taxAmount.isZero()).toBe(true);
    expect(lines[0].taxAmount.toFixed(6)).toBe(t.taxAmount.toFixed(6));
  });

  it('leaves the lines alone when nothing is left over, and never makes a line tax negative', () => {
    const exact = [{ lineTotal: D('10.00'), taxAmount: D('1.40'), taxRate: D(14) }];
    absorbRoundingIntoLastTaxedLine(exact);
    expect(exact[0].taxAmount.toFixed(2)).toBe('1.40');
    const tiny = [{ lineTotal: D('10.004'), taxAmount: D('0.001'), taxRate: D(14) }];
    const t = absorbRoundingIntoLastTaxedLine(tiny);
    expect(tiny[0].taxAmount.greaterThanOrEqualTo(0)).toBe(true);
    expect(t.totalAmount.equals(t.totalAmount.toDecimalPlaces(2))).toBe(true);
  });
});
