import { randomUUID } from 'crypto';

import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';

// A missing key preserves compatibility with existing clients. New clients must
// always send one and retain the exact body until the outcome is known.
/// The identity of an edit, minted when the caller sent none.
///
/// The key is bookkeeping, not something a person types: the screen sends one
/// with every save so a retry after a dropped connection lands once. An old
/// client that sends none used to be refused with "idempotencyKey is required"
/// - a field that exists on no screen - and the shop's edit simply did not
/// save. The edit is state-replacing, so running it twice writes the same
/// document twice over; the person's work matters more than the retry window.
export function orderCreationIdentityOrMint(dto: Record<string, unknown>): { key: string; hash: string } {
  const given = orderCreationIdentity(dto);
  if (given) return given;
  return orderCreationIdentity({ ...dto, idempotencyKey: randomUUID() })!;
}

export function orderCreationIdentity(dto: Record<string, unknown>): { key: string; hash: string } | null {
  if (dto.idempotencyKey === undefined) return null;
  const key = typeof dto.idempotencyKey === 'string' ? dto.idempotencyKey.trim() : '';
  if (!/^[a-zA-Z0-9._:-]{16,128}$/.test(key)) {
    throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_INVALID', message: 'idempotencyKey must contain 16–128 safe characters' });
  }
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([name, item]) => [name, canonical(item)]));
    }
    return value;
  };
  const { idempotencyKey: ignored, ...payload } = dto;
  void ignored;
  return { key, hash: createHash('sha256').update(JSON.stringify(canonical(payload))).digest('hex') };
}

/** Forces rollback of a losing transaction before its committed replay is read. */
export class OrderCreationDuplicateError extends Error {}
