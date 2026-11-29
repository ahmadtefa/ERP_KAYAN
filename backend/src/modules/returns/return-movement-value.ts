import { Prisma } from '@prisma/client';

const MONEY_SCALE = 4;

/**
 * The value of the stock movement that carries what is left of a sales return
 * line after the lots and the shelves took their share.
 *
 * A stock movement is a quantity at a cost, and a return line's cost is one
 * figure for the whole line: the part of the invoice line's cost this return
 * gives back. When the lots already took part of the line, the leftover must
 * carry its own share - its quantity at the line's cost per unit - not the
 * whole line cost, which would value a few units at the price of all of them
 * and would also make the return refuse its own reversal
 * (RETURN_REVERSE_COST_MISMATCH), because the recorded movements would then
 * add up to more than the line they belong to.
 *
 * A leftover that is the whole line takes the line cost exactly, so a unit cost
 * that does not divide evenly (10 over 3 units) loses no fraction.
 */
export function residualMovementValue(args: {
  quantity: Prisma.Decimal | number | string;
  lineQuantity: Prisma.Decimal | number | string;
  unitCost: Prisma.Decimal | number | string;
  lineCost: Prisma.Decimal | number | string;
}): Prisma.Decimal {
  const quantity = new Prisma.Decimal(args.quantity);
  const lineQuantity = new Prisma.Decimal(args.lineQuantity);
  if (quantity.equals(lineQuantity)) return new Prisma.Decimal(args.lineCost);
  return new Prisma.Decimal(args.unitCost)
    .mul(quantity)
    .toDecimalPlaces(MONEY_SCALE);
}
