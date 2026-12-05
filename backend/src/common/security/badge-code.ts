import { createHash } from 'node:crypto';

/// A cashier's badge is a printed or stored code that a scanner types in.
/// The server keeps only this fingerprint, never the code, and the till keeps
/// the same fingerprint so a scan can be checked with no network.
///
/// The company id is part of the input so the same code in two companies gives
/// two different fingerprints. A badge code is not a password: it is a short
/// token that can be replaced at any time without touching the password.
export function badgeHash(companyId: string, code: string): string {
  return createHash('sha256').update(`${companyId}:${code.trim()}`).digest('hex');
}

/// What a badge code may look like: what a barcode scanner types.
export const BADGE_CODE_PATTERN = /^[A-Za-z0-9._-]{4,64}$/;
