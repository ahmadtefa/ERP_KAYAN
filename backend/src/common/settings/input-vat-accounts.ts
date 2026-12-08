import { Prisma } from '@prisma/client';

import { fieldError } from '../validation/field-errors';

/// One tax rate's input-VAT accounts.
///
/// Input VAT is deductible in principle and not in fact: a passenger car, a
/// hospitality bill, a private expense run through the company. Posting all of
/// it to the VAT receivable account overstates what the company may claim back
/// and understates what the purchase actually cost. This says, per rate, where
/// the deductible part goes and where the part that is not deductible goes.
export interface InputVatAccountConfig {
  /// The rate this row configures, as a percentage with four decimals.
  rate: string;
  /// Where the deductible part lands. Null keeps the mapped VAT receivable account.
  deductibleAccountId: string | null;
  /// Where the non-deductible part lands. Null means "no split for this rate".
  nonDeductibleAccountId: string | null;
  /// How much of this rate's input VAT may be deducted, 0-100.
  deductiblePercent: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const percentage = (value: unknown, field: string): string => {
  let decimal: Prisma.Decimal;
  try {
    decimal = new Prisma.Decimal(String(value ?? '')).toDecimalPlaces(4);
  } catch {
    throw fieldError(field, 'القيمة يجب أن تكون رقمًا');
  }
  if (!decimal.isFinite() || decimal.lessThan(0) || decimal.greaterThan(100)) {
    throw fieldError(field, 'القيمة يجب أن تكون بين 0 و100');
  }
  return decimal.toFixed(4);
};

const accountId = (value: unknown, field: string): string | null => {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value).trim();
  if (!UUID.test(text)) throw fieldError(field, 'الحساب غير صالح');
  return text;
};

/// Shape and range checks only: whether the accounts exist, are postable and
/// belong to this company is a database question, answered by the caller.
export function parseInputVatAccounts(value: unknown): InputVatAccountConfig[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) throw fieldError('inputVatAccounts', 'القيمة يجب أن تكون قائمة');
  const seen = new Set<string>();
  return value.map((raw, index) => {
    const entry = (raw ?? {}) as Record<string, unknown>;
    const rate = percentage(entry.rate, `inputVatAccounts[${index}].rate`);
    if (seen.has(rate)) {
      throw fieldError(`inputVatAccounts[${index}].rate`, 'النسبة مكرّرة: لكل نسبة صف واحد');
    }
    seen.add(rate);
    const nonDeductibleAccountId = accountId(
      entry.nonDeductibleAccountId,
      `inputVatAccounts[${index}].nonDeductibleAccountId`,
    );
    const config: InputVatAccountConfig = {
      rate,
      deductibleAccountId: accountId(entry.deductibleAccountId, `inputVatAccounts[${index}].deductibleAccountId`),
      nonDeductibleAccountId,
      deductiblePercent: percentage(
        entry.deductiblePercent ?? 100,
        `inputVatAccounts[${index}].deductiblePercent`,
      ),
    };
    if (!nonDeductibleAccountId && !new Prisma.Decimal(config.deductiblePercent).equals(100)) {
      throw fieldError(
        `inputVatAccounts[${index}].nonDeductibleAccountId`,
        'حدّد حساب الضريبة غير القابلة للخصم قبل تقليل نسبة الخصم',
      );
    }
    return config;
  });
}
