import { Prisma } from '@prisma/client';

import { splitInputVat } from './input-vat-split';

const D = (value: string | number) => new Prisma.Decimal(value);
const RECEIVABLE = 'acct-vat-receivable';
const COST = 'acct-cost';
const OTHER_RECEIVABLE = 'acct-vat-receivable-2';

const config = (over: Partial<{ rate: string; deductibleAccountId: string | null; nonDeductibleAccountId: string | null; deductiblePercent: string }> = {}) => ({
  rate: '14.0000',
  deductibleAccountId: null,
  nonDeductibleAccountId: null,
  deductiblePercent: '100.0000',
  ...over,
});

describe('input VAT split', () => {
  it('sends the whole amount to the receivable account when no rate is configured', () => {
    const lines = splitInputVat({
      lines: [{ taxRate: D(14), taxAmount: D(840) }],
      configs: [],
      receivableAccountId: RECEIVABLE,
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ accountId: RECEIVABLE, description: 'VAT on purchases' });
    expect(lines[0].debit.toFixed(4)).toBe('840.0000');
  });

  it('splits a partly deductible rate between the receivable and the cost account', () => {
    const lines = splitInputVat({
      lines: [{ taxRate: D(14), taxAmount: D(1000) }],
      configs: [config({ nonDeductibleAccountId: COST, deductiblePercent: '40.0000' })],
      receivableAccountId: RECEIVABLE,
    });
    const byAccount = new Map(lines.map((line) => [line.accountId, line.debit.toFixed(4)]));
    expect(byAccount.get(RECEIVABLE)).toBe('400.0000');
    expect(byAccount.get(COST)).toBe('600.0000');
    expect(lines.find((line) => line.accountId === COST)?.description).toContain('Non-deductible');
  });

  it('keeps the two parts adding back to the tax to the piaster, however the percentage rounds', () => {
    const lines = splitInputVat({
      lines: [{ taxRate: D(14), taxAmount: D('100.0001') }],
      configs: [config({ nonDeductibleAccountId: COST, deductiblePercent: '33.3333' })],
      receivableAccountId: RECEIVABLE,
    });
    const total = lines.reduce((sum, line) => sum.plus(line.debit), D(0));
    expect(total.toFixed(4)).toBe('100.0001');
  });

  it('adds one line per account, not one per rate', () => {
    const lines = splitInputVat({
      lines: [
        { taxRate: D(14), taxAmount: D(140) },
        { taxRate: D(5), taxAmount: D(50) },
      ],
      configs: [],
      receivableAccountId: RECEIVABLE,
    });
    expect(lines).toHaveLength(1);
    expect(lines[0].debit.toFixed(4)).toBe('190.0000');
  });

  it('honours a configured deductible account, and says nothing when there is no tax', () => {
    const configured = splitInputVat({
      lines: [{ taxRate: D(14), taxAmount: D(140) }],
      configs: [config({ deductibleAccountId: OTHER_RECEIVABLE })],
      receivableAccountId: RECEIVABLE,
    });
    expect(configured.map((line) => line.accountId)).toEqual([OTHER_RECEIVABLE]);

    expect(
      splitInputVat({
        lines: [{ taxRate: D(14), taxAmount: D(0) }],
        configs: [],
        receivableAccountId: RECEIVABLE,
      }),
    ).toEqual([]);
  });

  it('treats a configured cost account with a full percentage as no split at all', () => {
    const lines = splitInputVat({
      lines: [{ taxRate: D(14), taxAmount: D(140) }],
      configs: [config({ nonDeductibleAccountId: COST, deductiblePercent: '100.0000' })],
      receivableAccountId: RECEIVABLE,
    });
    expect(lines).toHaveLength(1);
    expect(lines[0].accountId).toBe(RECEIVABLE);
  });
});
