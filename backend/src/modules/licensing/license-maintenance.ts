import { KeyObject, verify as verifySignature } from 'crypto';

/// The maintenance key: what lets an installation be repaired.
///
/// The owner's rule is that anyone at the machine may read the licence state,
/// and nobody may change it without a key the issuer signed. This is that key.
///
/// It is a separate family from the activation key on purpose. A maintenance
/// key is written with its own prefix and its own payload shape, so the two can
/// never be mistaken for one another: an activation key can never be replayed
/// as permission to repair, and a maintenance key can never activate anything.
/// It names one machine, it expires, and it lists the actions it authorises -
/// nothing else is permitted, whatever else the caller asks for.

export const MAINTENANCE_KEY_PREFIX = 'KYNM1';

/// The repairs a maintenance key can authorise. Each one is a narrow, defined
/// change; a key that lists one cannot be used for another.
export type MaintenanceAction =
  /// Re-establish the stored vendor proof for the key the row already carries,
  /// which is what a row written before the proof existed needs.
  | 'REPROVE'
  /// Bring a row written before proofs existed up to the signed form, in place.
  /// This is the repair the shop actually lived through: an installed build
  /// stopped accepting a licence that worked on the build before it, pasting
  /// the same activation key again was refused as already used, and the only
  /// way out was a new key from the supplier. The issuer's register never
  /// stores key text, so the maintenance key carries the licence facts the
  /// issuer attests instead, and the row is proven by that attestation.
  | 'UPGRADE_LEGACY_ROW'
  /// Take back an activation key the state records as spent, for the same
  /// machine, after the database was restored from an older backup.
  | 'REAPPLY_ACTIVATION'
  /// Move the licence binding to this machine after a hardware change.
  | 'REBIND_MACHINE';

export const MAINTENANCE_ACTIONS: readonly MaintenanceAction[] = [
  'REPROVE',
  'UPGRADE_LEGACY_ROW',
  'REAPPLY_ACTIVATION',
  'REBIND_MACHINE',
];

export type MaintenanceKeyErrorCode =
  | 'MALFORMED'
  | 'BAD_FIELD'
  | 'BAD_SIGNATURE'
  | 'WRONG_MACHINE'
  | 'EXPIRED'
  | 'NOT_YET_VALID'
  | 'NO_ACTIONS';

export class MaintenanceKeyError extends Error {
  constructor(
    message: string,
    readonly code: MaintenanceKeyErrorCode,
  ) {
    super(message);
    this.name = 'MaintenanceKeyError';
  }
}

/// The licence the issuer attests when a legacy row is brought up to the signed
/// form. It is the same set of facts an activation key carries for one licence,
/// written by the same operator key, so the row ends up proven by the issuer
/// rather than by a key text the register deliberately never kept.
export interface MaintenanceLicenceAttestation {
  licenseId: string;
  machineId: string;
  /// Null on a perpetual licence.
  expiresAt: string | null;
  perpetual: boolean;
  seatLimit: number | null;
}

export interface MaintenancePayload {
  v: 1;
  kind: 'MAINTENANCE';
  keyId: string;
  /// The one machine this key may repair.
  machineId: string;
  issuedAt: string;
  expiresAt: string;
  actions: MaintenanceAction[];
  /// Present exactly when the key authorises an in-place upgrade of a legacy
  /// row, because that repair needs the facts to write.
  licence: MaintenanceLicenceAttestation | null;
  note: string | null;
}

const KEY_ID = /^[0-9a-zA-Z][0-9a-zA-Z._:-]{7,63}$/;
const MACHINE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,95}$/;
const MAX_NOTE = 200;

function decodeBase64Url(text: string): Buffer {
  const normalised = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalised + '='.repeat((4 - (normalised.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

function dateField(value: unknown, field: string): Date {
  const date = new Date(String(value ?? ''));
  if (Number.isNaN(date.getTime())) {
    throw new MaintenanceKeyError(`${field} is not a date`, 'BAD_FIELD');
  }
  return date;
}

export function readMaintenancePayload(raw: unknown): MaintenancePayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MaintenanceKeyError('The maintenance payload is not an object', 'MALFORMED');
  }
  const payload = raw as Record<string, unknown>;
  if (payload.v !== 1) {
    throw new MaintenanceKeyError(
      `This maintenance key was written in format ${String(payload.v)}, which this version does not read`,
      'MALFORMED',
    );
  }
  if (payload.kind !== 'MAINTENANCE') {
    // An activation key body reaching this parser is refused here rather than
    // half-read: the two families never share a payload.
    throw new MaintenanceKeyError('This is not a maintenance key', 'MALFORMED');
  }
  const keyId = payload.keyId;
  if (typeof keyId !== 'string' || !KEY_ID.test(keyId)) {
    throw new MaintenanceKeyError('keyId is malformed', 'BAD_FIELD');
  }
  const machineId = payload.machineId;
  if (typeof machineId !== 'string' || !MACHINE_ID.test(machineId)) {
    throw new MaintenanceKeyError('machineId is malformed', 'BAD_FIELD');
  }
  const issuedAt = dateField(payload.issuedAt, 'issuedAt');
  const expiresAt = dateField(payload.expiresAt, 'expiresAt');
  if (expiresAt.getTime() <= issuedAt.getTime()) {
    throw new MaintenanceKeyError('expiresAt is not after issuedAt', 'BAD_FIELD');
  }
  const rawActions = payload.actions;
  if (!Array.isArray(rawActions) || rawActions.length === 0) {
    throw new MaintenanceKeyError('A maintenance key must name at least one action', 'NO_ACTIONS');
  }
  const actions: MaintenanceAction[] = [];
  for (const action of rawActions) {
    if (!MAINTENANCE_ACTIONS.includes(action as MaintenanceAction)) {
      throw new MaintenanceKeyError(`Unknown maintenance action: ${String(action)}`, 'BAD_FIELD');
    }
    if (!actions.includes(action as MaintenanceAction)) {
      actions.push(action as MaintenanceAction);
    }
  }
  let licence: MaintenanceLicenceAttestation | null = null;
  if (payload.licence !== null && payload.licence !== undefined) {
    if (typeof payload.licence !== 'object' || Array.isArray(payload.licence)) {
      throw new MaintenanceKeyError('licence is malformed', 'BAD_FIELD');
    }
    const raw = payload.licence as Record<string, unknown>;
    const licenceId = raw.licenseId;
    if (typeof licenceId !== 'string' || !KEY_ID.test(licenceId)) {
      throw new MaintenanceKeyError('licence.licenseId is malformed', 'BAD_FIELD');
    }
    const licenceMachine = raw.machineId;
    if (typeof licenceMachine !== 'string' || !MACHINE_ID.test(licenceMachine)) {
      throw new MaintenanceKeyError('licence.machineId is malformed', 'BAD_FIELD');
    }
    if (licenceMachine !== machineId) {
      // A repair key that attests a licence for another machine could be used
      // to move a licence onto this one, which is what REBIND_MACHINE is for.
      throw new MaintenanceKeyError(
        'The attested licence belongs to another machine than the key names',
        'BAD_FIELD',
      );
    }
    const perpetual = raw.perpetual === true;
    const expiresRaw = raw.expiresAt;
    let expiresAt: string | null = null;
    if (!perpetual) {
      const date = dateField(expiresRaw, 'licence.expiresAt');
      expiresAt = date.toISOString();
    }
    let seatLimit: number | null = null;
    if (raw.seatLimit !== null && raw.seatLimit !== undefined) {
      const value = Number(raw.seatLimit);
      if (!Number.isInteger(value) || value < 0) {
        throw new MaintenanceKeyError('licence.seatLimit is malformed', 'BAD_FIELD');
      }
      seatLimit = value;
    }
    licence = { licenseId: licenceId, machineId: licenceMachine, expiresAt, perpetual, seatLimit };
  }
  const upgrades = actions.includes('UPGRADE_LEGACY_ROW');
  if (upgrades && !licence) {
    throw new MaintenanceKeyError(
      'An in-place licence upgrade needs the licence facts the issuer attests',
      'BAD_FIELD',
    );
  }
  if (!upgrades && licence) {
    // The attestation is the repair. Carrying it on a key that does not
    // authorise the repair would be a licence fact looking for a way in.
    throw new MaintenanceKeyError(
      'Only an in-place licence upgrade may carry licence facts',
      'BAD_FIELD',
    );
  }
  let note: string | null = null;
  if (payload.note !== null && payload.note !== undefined) {
    if (typeof payload.note !== 'string' || payload.note.length > MAX_NOTE) {
      throw new MaintenanceKeyError('note is malformed', 'BAD_FIELD');
    }
    note = payload.note;
  }
  return {
    v: 1,
    kind: 'MAINTENANCE',
    keyId,
    machineId,
    issuedAt: issuedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    actions,
    licence,
    note,
  };
}

export interface SplitMaintenanceKey {
  payloadJson: string;
  payload: MaintenancePayload;
  signedText: string;
  signature: Buffer;
}

/// Splits a maintenance key into its parts. Does not verify anything.
export function splitMaintenanceKey(key: string): SplitMaintenanceKey {
  const text = String(key ?? '')
    .replace(/\s+/g, '')
    .trim();
  if (!text) throw new MaintenanceKeyError('The maintenance key is empty', 'MALFORMED');
  const parts = text.split('.');
  if (parts.length !== 3 || parts[0] !== MAINTENANCE_KEY_PREFIX) {
    throw new MaintenanceKeyError(
      'This is not a KAYAN maintenance key (it should start with KYNM1.)',
      'MALFORMED',
    );
  }
  let payloadJson: string;
  try {
    payloadJson = decodeBase64Url(parts[1]).toString('utf8');
  } catch {
    throw new MaintenanceKeyError('The maintenance payload is not readable', 'MALFORMED');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadJson);
  } catch {
    throw new MaintenanceKeyError('The maintenance payload is not JSON', 'MALFORMED');
  }
  return {
    payload: readMaintenancePayload(parsed),
    payloadJson,
    signedText: `${parts[0]}.${parts[1]}`,
    signature: decodeBase64Url(parts[2]),
  };
}

/// Checks a maintenance key against the issuer's public key, this machine and
/// the clock, and returns what it authorises. Every refusal is its own code so
/// the screen can say what is wrong instead of "the key did not work".
export function verifyMaintenanceKey(
  key: string,
  publicKey: KeyObject,
  context: { machineId: string; now?: Date },
): MaintenancePayload {
  const parts = splitMaintenanceKey(key);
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
  if (!valid) {
    throw new MaintenanceKeyError(
      'The maintenance key signature does not match. It was not issued for this program, or it has been altered.',
      'BAD_SIGNATURE',
    );
  }
  if (parts.payload.machineId !== context.machineId) {
    throw new MaintenanceKeyError(
      'This maintenance key was issued for another machine.',
      'WRONG_MACHINE',
    );
  }
  const now = (context.now ?? new Date()).getTime();
  if (now < new Date(parts.payload.issuedAt).getTime()) {
    throw new MaintenanceKeyError('This maintenance key is not valid yet.', 'NOT_YET_VALID');
  }
  if (now > new Date(parts.payload.expiresAt).getTime()) {
    throw new MaintenanceKeyError('This maintenance key has expired.', 'EXPIRED');
  }
  return parts.payload;
}

/// Whether a verified key authorises one action. A key lists what it allows;
/// asking for anything else is refused rather than treated as close enough.
export function authorises(payload: MaintenancePayload, action: MaintenanceAction): boolean {
  return payload.actions.includes(action);
}
