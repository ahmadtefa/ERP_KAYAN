import { KeyObject, verify as verifySignature } from 'node:crypto';

import { ParsedLicenseKey, verifyKey } from './license-key';
import { MaintenancePayload, splitMaintenanceKey } from './license-maintenance';

/** A database row is not trusted until the original signature is checked. */
export interface RecordedLicenseProof {
  keyId: string;
  licenseId: string;
  type: string;
  machineId: string | null;
  payloadJson: string;
  signedKey: string | null;
}

export class LicenseProofError extends Error {
  constructor(readonly code: 'MISSING_PROOF' | 'INVALID_PROOF') {
    super(code === 'MISSING_PROOF'
      ? 'The original signed licence key is unavailable; a trusted proof or reissue is required.'
      : 'The recorded licence key could not be verified against the protected record.');
    this.name = 'LicenseProofError';
  }
}

/**
 * Verify the exact vendor-signed payload, then bind it to the row. This does
 * not validate the current machine, term, replay ledger or clock; callers
 * must independently verify those before using the result for recovery.
 */
export function verifyRecordedLicenseProof(
  record: RecordedLicenseProof,
  publicKey: KeyObject,
): ParsedLicenseKey {
  if (typeof record.signedKey !== 'string' || !record.signedKey) {
    throw new LicenseProofError('MISSING_PROOF');
  }
  let parsed: ParsedLicenseKey;
  try {
    parsed = verifyKey(record.signedKey, publicKey);
  } catch {
    // Do not include signed keys or payload contents in error messages.
    throw new LicenseProofError('INVALID_PROOF');
  }
  if (parsed.payload.keyId !== record.keyId ||
      parsed.payload.licenseId !== record.licenseId ||
      parsed.payload.type !== record.type ||
      parsed.payload.machineId !== record.machineId ||
      parsed.payloadJson !== record.payloadJson) {
    throw new LicenseProofError('INVALID_PROOF');
  }
  return parsed;
}

/**
 * The same check for a row the issuer brought up to the signed form in place.
 *
 * A legacy row has no activation key text to prove it with - the issuer's
 * register never kept it - so the proof is the maintenance key that authorised
 * the upgrade, and it has to name this exact licence and this exact machine,
 * and to authorise that one repair. Anything else is a key being stretched to
 * mean more than it was issued for.
 */
export function verifyRecordedMaintenanceProof(
  record: RecordedLicenseProof,
  publicKey: KeyObject,
): MaintenancePayload {
  if (typeof record.signedKey !== 'string' || !record.signedKey) {
    throw new LicenseProofError('MISSING_PROOF');
  }
  let parts;
  try {
    parts = splitMaintenanceKey(record.signedKey);
  } catch {
    throw new LicenseProofError('INVALID_PROOF');
  }
  let valid = false;
  try {
    valid = verifySignature(
      null,
      Buffer.from(parts.signedText, 'utf8'),
      publicKey,
      parts.signature,
    );
  } catch {
    valid = false;
  }
  if (!valid) throw new LicenseProofError('INVALID_PROOF');
  const payload = parts.payload;
  if (
    payload.keyId !== record.keyId ||
    payload.machineId !== record.machineId ||
    parts.payloadJson !== record.payloadJson ||
    !payload.actions.includes('UPGRADE_LEGACY_ROW') ||
    !payload.licence ||
    payload.licence.licenseId !== record.licenseId ||
    payload.licence.machineId !== record.machineId
  ) {
    throw new LicenseProofError('INVALID_PROOF');
  }
  return payload;
}
