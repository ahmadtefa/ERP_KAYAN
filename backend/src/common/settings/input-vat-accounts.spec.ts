import { parseInputVatAccounts } from './input-vat-accounts';

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const COST = '22222222-2222-4222-8222-222222222222';

/// The refusal as the API sends it: Nest puts the field errors in the response
/// body, not in the exception's own message.
const refusal = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    const response = (error as { getResponse?: () => unknown }).getResponse?.();
    return JSON.stringify(response ?? String(error));
  }
  throw new Error('expected the setting to be refused');
};

describe('input VAT account settings', () => {
  it('accepts nothing, and normalises what it accepts to four decimals', () => {
    expect(parseInputVatAccounts(null)).toEqual([]);
    expect(parseInputVatAccounts(undefined)).toEqual([]);
    expect(parseInputVatAccounts([])).toEqual([]);
    expect(
      parseInputVatAccounts([
        { rate: 14, deductibleAccountId: ACCOUNT, nonDeductibleAccountId: COST, deductiblePercent: 50 },
      ]),
    ).toEqual([
      {
        rate: '14.0000',
        deductibleAccountId: ACCOUNT,
        nonDeductibleAccountId: COST,
        deductiblePercent: '50.0000',
      },
    ]);
  });

  it('refuses the same rate twice', () => {
    expect(
      refusal(() =>
        parseInputVatAccounts([
          { rate: 14, nonDeductibleAccountId: COST, deductiblePercent: 50 },
          { rate: '14.0000', nonDeductibleAccountId: COST, deductiblePercent: 50 },
        ]),
      ),
    ).toContain('مكرّرة');
  });

  it('refuses a rate outside 0-100 and an account that is not an id', () => {
    expect(refusal(() => parseInputVatAccounts([{ rate: 140 }]))).toContain('inputVatAccounts[0].rate');
    expect(
      refusal(() => parseInputVatAccounts([{ rate: 14, nonDeductibleAccountId: 'cost-account' }])),
    ).toContain('الحساب');
  });

  it('refuses a reduced percentage with nowhere for the rest to go', () => {
    expect(refusal(() => parseInputVatAccounts([{ rate: 14, deductiblePercent: 50 }]))).toContain(
      'غير القابلة للخصم',
    );
  });
});
