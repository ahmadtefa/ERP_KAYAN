import { Prisma } from '@prisma/client';

import type { InputVatAccountConfig } from '../../common/settings/input-vat-accounts';

const SCALE = 4;

export interface InputVatLine {
  taxRate: Prisma.Decimal | string;
  taxAmount: Prisma.Decimal | string;
}

export interface VatPostingLine {
  accountId: string;
  debit: Prisma.Decimal;
  description: string;
}

const rateKey = (rate: Prisma.Decimal | string) => new Prisma.Decimal(rate).toFixed(SCALE);

/**
 * Turns the input VAT of a purchase invoice into the journal lines it belongs
 * on, honouring each rate's deductible share.
 *
 * The whole of it goes to the VAT receivable account unless the company has
 * said otherwise for that rate. Where it has, the deductible part goes to the
 * deductible account (or the mapped one) and the rest to the account named for
 * what is not deductible - the cost of what was bought, not tax the company may
 * claim back.
 *
 * The parts of one rate always add back to that rate's tax to the piaster: the
 * non-deductible part is the remainder, not a second rounding.
 */
export function splitInputVat(args: {
  lines: InputVatLine[];
  configs: InputVatAccountConfig[];
  receivableAccountId: string;
}): VatPostingLine[] {
  const configs = new Map(args.configs.map((config) => [new Prisma.Decimal(config.rate).toFixed(SCALE), config]));

  const perRate = new Map<string, Prisma.Decimal>();
  for (const line of args.lines) {
    const amount = new Prisma.Decimal(line.taxAmount);
    if (amount.isZero()) continue;
    const key = rateKey(line.taxRate);
    perRate.set(key, (perRate.get(key) ?? new Prisma.Decimal(0)).plus(amount));
  }

  const byAccount = new Map<string, { debit: Prisma.Decimal; nonDeductibleOnly: boolean }>();
  const add = (accountId: string, amount: Prisma.Decimal, nonDeductible: boolean) => {
    const current = byAccount.get(accountId) ?? { debit: new Prisma.Decimal(0), nonDeductibleOnly: true };
    current.debit = current.debit.plus(amount);
    current.nonDeductibleOnly = current.nonDeductibleOnly && nonDeductible;
    byAccount.set(accountId, current);
  };

  for (const [rate, amount] of perRate) {
    const config = configs.get(rate);
    const percent = config ? new Prisma.Decimal(config.deductiblePercent) : new Prisma.Decimal(100);
    const deductibleAccount = config?.deductibleAccountId ?? args.receivableAccountId;
    const nonDeductibleAccount = config?.nonDeductibleAccountId ?? null;

    if (!nonDeductibleAccount || percent.greaterThanOrEqualTo(100)) {
      add(deductibleAccount, amount, false);
      continue;
    }
    const deductible = amount
      .times(percent)
      .dividedBy(100)
      .toDecimalPlaces(SCALE, Prisma.Decimal.ROUND_HALF_UP);
    const nonDeductible = amount.minus(deductible);
    if (deductible.greaterThan(0)) add(deductibleAccount, deductible, false);
    if (nonDeductible.greaterThan(0)) add(nonDeductibleAccount, nonDeductible, true);
  }

  return [...byAccount].map(([accountId, entry]) => ({
    accountId,
    debit: entry.debit,
    description: entry.nonDeductibleOnly
      ? 'Non-deductible VAT on purchases (part of the cost)'
      : 'VAT on purchases',
  }));
}
