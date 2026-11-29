import { Prisma } from '@prisma/client';

import { residualMovementValue } from './return-movement-value';

const D = (value: string | number) => new Prisma.Decimal(value);

describe('residual return movement value', () => {
  it('takes the whole line cost when this one movement carries the whole line', () => {
    // 10.0000 over 3 units is 3.3333 per unit; the line keeps its exact 10.0000.
    const value = residualMovementValue({
      quantity: D(3),
      lineQuantity: D(3),
      unitCost: D('3.3333'),
      lineCost: D('10.0000'),
    });
    expect(value.toFixed(4)).toBe('10.0000');
  });

  it('prices a leftover at its own quantity, not at the whole line cost', () => {
    // 10 units cost 100; the lots gave back 6; 4 are left with no lot and no shelf.
    const value = residualMovementValue({
      quantity: D(4),
      lineQuantity: D(10),
      unitCost: D('10.0000'),
      lineCost: D('100.0000'),
    });
    expect(value.toFixed(4)).toBe('40.0000');
    expect(value.equals(D('100.0000'))).toBe(false);
  });

  it('keeps four decimals when the unit cost does not divide evenly', () => {
    // 3 of the 7 units, at 1.4286 per unit.
    const value = residualMovementValue({
      quantity: D(3),
      lineQuantity: D(7),
      unitCost: D('1.4286'),
      lineCost: D('10.0000'),
    });
    expect(value.toFixed(4)).toBe('4.2858');
  });

  it('gives one unit exactly the line cost per unit', () => {
    const value = residualMovementValue({
      quantity: D(1),
      lineQuantity: D(10),
      unitCost: D('10.0000'),
      lineCost: D('100.0000'),
    });
    expect(value.toFixed(4)).toBe('10.0000');
  });
});
