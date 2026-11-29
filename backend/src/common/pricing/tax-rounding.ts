import { Prisma } from '@prisma/client';

interface TaxedLine {
  lineTotal: Prisma.Decimal;
  taxAmount: Prisma.Decimal;
  taxRate?: Prisma.Decimal;
}

/**
 * The document total is rounded to whole piastres (decision D-7) and the rounding difference belongs to the
 * tax. This puts that difference on the last taxed line, in place, so the line taxes add up to the
 * document tax and a VAT return built from lines agrees with the ledger. A difference that would make the
 * line's tax negative is left on the header only.
 */
export function absorbRoundingIntoLastTaxedLine(lines: TaxedLine[]): {
  subTotal: Prisma.Decimal;
  taxAmount: Prisma.Decimal;
  totalAmount: Prisma.Decimal;
} {
  const zero = new Prisma.Decimal(0);
  const subTotal = lines.reduce((sum, l) => sum.plus(l.lineTotal), zero);
  const lineTax = lines.reduce((sum, l) => sum.plus(l.taxAmount), zero);
  const totalAmount = subTotal.plus(lineTax).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  const taxAmount = totalAmount.minus(subTotal);
  const difference = taxAmount.minus(lineTax);
  if (!difference.isZero()) {
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if ((lines[i].taxRate ?? lines[i].taxAmount).greaterThan(0) && lines[i].taxAmount.plus(difference).greaterThanOrEqualTo(0)) {
        lines[i].taxAmount = lines[i].taxAmount.plus(difference);
        break;
      }
    }
  }
  return { subTotal, taxAmount, totalAmount };
}
