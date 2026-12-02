import {
  achievementScaled,
  commissionPiasters,
  CommissionError,
  invoiceBasis,
  money,
  parseRate,
  parseTierFrom,
  payoutTotal,
  rateToPercent,
  tierRate,
  toPiasters,
} from './commission-rules';

describe('commission rules', () => {
  it('parses rates strictly', () => {
    expect(parseRate('2.5')).toBe(25000);
    expect(parseRate('100')).toBe(1_000_000);
    expect(parseRate('0')).toBe(0);
    expect(rateToPercent(parseRate('0.0125'))).toBe(0.0125);
    for (const bad of ['', '-1', '100.0001', '101', 'abc', '1.23456', '1,5', null]) expect(() => parseRate(bad)).toThrow(CommissionError);
  });
  it('computes in piasters with half away from zero', () => {
    expect(commissionPiasters(100000, 25000)).toBe(2500); // 1000.00 x 2.5% = 25.00
    expect(commissionPiasters(1, 5000)).toBe(0); // 0.01 x 0.5% = 0.00005
    expect(commissionPiasters(10000, 50000)).toBe(500);
  });
  it('rounds .5 piaster away from zero in both directions', () => {
    expect(commissionPiasters(10050, 50000)).toBe(503); // 502.5 piasters -> 503
    expect(commissionPiasters(1050, 50000)).toBe(53); // 52.5 -> 53
    expect(commissionPiasters(-1050, 50000)).toBe(-53);
    expect(commissionPiasters(1049, 50000)).toBe(52); // 52.45
  });
  it('does not overflow on very large amounts', () => {
    expect(commissionPiasters(99_999_999_999_999, 1_000_000)).toBe(99_999_999_999_999);
  });
  it('uses the total without VAT', () => {
    expect(invoiceBasis('1140.00', '140.00')).toBe(100000);
    expect(money(invoiceBasis('1140', '140'))).toBe('1000.00');
  });
  it('reads money', () => {
    expect(toPiasters('12.34')).toBe(1234);
    expect(toPiasters('-5')).toBe(-500);
    expect(() => toPiasters('1.2.3')).toThrow(CommissionError);
  });

  it('reads band starts strictly', () => {
    expect(parseTierFrom('25')).toBe(250000);
    expect(parseTierFrom('0')).toBe(0);
    expect(parseTierFrom('1000')).toBe(10_000_000);
    expect(parseTierFrom('12.5')).toBe(125000);
    for (const bad of ['', '-1', '1000.0001', 'abc', '1,5', null]) expect(() => parseTierFrom(bad)).toThrow(CommissionError);
  });
  it('measures how much of the target was reached', () => {
    expect(achievementScaled(31000000, 50000000)).toBe(620000); // 310,000 of 500,000 = 62%
    expect(achievementScaled(1000000, 1000000)).toBe(1000000); // exactly the target = 100%
    expect(achievementScaled(2000000, 1000000)).toBe(2000000); // double the target = 200%
    expect(achievementScaled(0, 1000000)).toBe(0);
    expect(achievementScaled(1000000, 0)).toBe(0); // no target, no achievement
    expect(achievementScaled(-5000, 1000000)).toBe(-5000); // returns bring it below zero
  });
  it('applies the band reached to all of the sales', () => {
    const bands = [
      { from: 0, rate: 0 },
      { from: 250000, rate: 5000 }, // 25% -> 0.5%
      { from: 500000, rate: 10000 }, // 50% -> 1%
      { from: 1000000, rate: 20000 }, // 100% -> 2%
    ];
    expect(tierRate(bands, 100000)).toBe(0); // 10% reaches only the first band
    expect(tierRate(bands, 250000)).toBe(5000); // exactly 25%
    expect(tierRate(bands, 499999)).toBe(5000);
    expect(tierRate(bands, 620000)).toBe(10000); // 62% -> 1%
    expect(tierRate(bands, 1500000)).toBe(20000); // 150% -> 2%
    expect(tierRate([], 620000)).toBe(0); // no bands, nothing earned
    expect(tierRate([{ from: 250000, rate: 5000 }], 100000)).toBe(0); // below the first band
  });
  it('nets returns in a payout and refuses zero or negative', () => {
    expect(payoutTotal([{ id: 'a', amountPiasters: 5000 }, { id: 'b', amountPiasters: -1000 }])).toBe(4000);
    expect(() => payoutTotal([])).toThrow(CommissionError);
    expect(() => payoutTotal([{ id: 'a', amountPiasters: 1000 }, { id: 'b', amountPiasters: -1000 }])).toThrow(CommissionError);
  });
});
