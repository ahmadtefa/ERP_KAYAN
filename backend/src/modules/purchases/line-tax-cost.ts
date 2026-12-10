import { Prisma } from '@prisma/client';

const SCALE = 4;

export interface LineTaxCostInput {
  /// The line after every discount, before tax.
  lineTotal: Prisma.Decimal | string;
  /// This line's share of the invoice's landed costs.
  landedCostAmount: Prisma.Decimal | string;
  taxRate: Prisma.Decimal | string;
  /// This line's share of the landed costs' own tax.
  allocatedTax: Prisma.Decimal | string;
  /// The company may not claim this line's tax back.
  nonDeductibleTax?: boolean;
}

export interface LineTaxCost {
  taxAmount: Prisma.Decimal;
  nonDeductibleTaxAmount: Prisma.Decimal;
  inventoryCostTotal: Prisma.Decimal;
}

/// What a purchase line's tax is, and what the goods on it cost.
///
/// Tax the company may not claim back is part of what the goods cost, not tax
/// it can recover: a car bought at 300,000 with 42,000 of non-deductible tax
/// enters stock - and later the asset register - at 342,000. The amount is kept
/// on the line as well, so the journal can send only the rest to the VAT
/// account and a return can give the same figure back.
export function lineTaxAndCost(input: LineTaxCostInput): LineTaxCost {
  const lineTotal = new Prisma.Decimal(input.lineTotal);
  const taxAmount = lineTotal
    .mul(new Prisma.Decimal(input.taxRate))
    .div(100)
    .toDecimalPlaces(SCALE)
    .plus(new Prisma.Decimal(input.allocatedTax));
  const nonDeductibleTaxAmount =
    input.nonDeductibleTax === true ? taxAmount : new Prisma.Decimal(0);
  return {
    taxAmount,
    nonDeductibleTaxAmount,
    inventoryCostTotal: lineTotal
      .plus(new Prisma.Decimal(input.landedCostAmount))
      .plus(nonDeductibleTaxAmount),
  };
}
