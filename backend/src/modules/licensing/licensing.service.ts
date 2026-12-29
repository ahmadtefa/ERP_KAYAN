import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants, existsSync, promises as fs, readFileSync } from 'node:fs';
import { arch, hostname, networkInterfaces, platform } from 'node:os';
import { join, resolve } from 'node:path';

import { PrismaService } from '../../common/prisma/prisma.service';
import {
  activationEnd,
  daysRemaining,
  isPerpetual,
  renewalEnd,
} from './license-duration';
import {
  ActivationRequest,
  buildRequestCode,
  LicenseKeyError,
  LicensePayload,
  loadPublicKey,
  ParsedLicenseKey,
  publicKeyFingerprint,
  verifyKey,
} from './license-key';
import {
  ClockState,
  EnforcementMode,
  LicenseStateError,
  LicenseStore,
} from './license-store';
import { PublicLicenseKeyring } from './license-keyring';
import { verifyRecordedLicenseProof, verifyRecordedMaintenanceProof } from './license-proof';
import {
  MaintenanceAction,
  MaintenancePayload,
  authorises,
  verifyMaintenanceKey,
} from './license-maintenance';
import { LICENSE_V2_BUILD } from './license-v2-gate';

/**
 * The offline licence, as the program enforces it.
 *
 * The product holds only the operator's **public** key. Every key that changes
 * anything is an Ed25519-signed statement by the operator; this service reads
 * it, checks it against this machine and the licence already installed, and
 * refuses anything else - including a valid key of the wrong type.
 *
 * Two things live outside PostgreSQL on purpose:
 *
 *  * the **watermarks** (highest seats used, highest limit, furthest expiry,
 *    last moment the program was seen running), so restoring an older backup
 *    cannot lower them;
 *  * the **spent keys**, so re-entering the same key is refused even if the
 *    database row for it were lost.
 *
 * `license_installations`, `license_keys`, `license_seat_usage` and
 * `license_events` hold the operational state the screens read.
 */

export type LicenseState =
  | 'UNLICENSED' | 'ACTIVE' | 'EXPIRED' | 'SUSPENDED' | 'WRONG_MACHINE'
  | 'REVOKED' | 'INVALID_STATUS' | 'NOT_YET_VALID';

/** Only recognized live/clock-suspended rows may be changed by these operations. */
function mutableLicenseStatus(status: string): boolean {
  return status === 'ACTIVE' || status === 'SUSPENDED';
}

function invalidLicenseStatus(): ForbiddenException {
  return new ForbiddenException({
    detail: 'This licence is revoked or its status is invalid. Preserve the data and contact the supplier.',
    code: 'LICENSE_STATUS_INVALID',
  });
}

export interface LicenseSeatStatus {
  /** 0 means "no licence yet"; it does not mean "unlimited forever". */
  limit: number;
  used: number;
  available: number | null;
}

export interface LicenseStatus {
  state: LicenseState;
  /** True only when the licence policy is enforced and this installation may
   *  not be used for business. */
  blocked: boolean;
  enforcement: EnforcementMode;
  configured: boolean;
  licenseId: string | null;
  machineId: string;
  installId: string;
  issuedAt: string | null;
  startsAt: string | null;
  expiresAt: string | null;
  perpetual: boolean;
  daysRemaining: number | null;
  expiringSoon: boolean;
  seats: LicenseSeatStatus;
  clock: {
    state: ClockState;
    lastSeenAt: string | null;
    note: string | null;
  };
  publicKeyFingerprint: string | null;
  requestCode: string;
  serverTime: string;
}

export interface LicenseActor {
  userId?: string | null;
  ipAddress?: string | null;
}

export interface ReserveSeatInput {
  userId: string;
  username: string;
  reason: 'SETUP_ADMIN' | 'USER_CREATE' | 'RESTORE_USER';
  idempotencyKey?: string | null;
  /**
   * The licence whose seat this is. Left out, the installation's one licence is
   * used (today's behaviour). The per-company path passes the licence of the
   * authenticated user's company; it is never read from a request.
   */
  licenseId?: string | null;
  /**
   * The company the account belongs to. The seat is drawn from that company's
   * licence; never from another company's. Taken from the authenticated user or
   * the company being created, never from a request body.
   */
  companyId?: string | null;
}

/** Differences below ten minutes are a clock drifting, not a rolled-back date. */
const CLOCK_WARN_MS = 10 * 60_000;
/** A single jump this large is not a clock drift. */
const CLOCK_MAJOR_MS = 72 * 3_600_000;
/** How many warning-level rollbacks inside a week amount to a pattern. */
const CLOCK_SUSPECT_LIMIT = 3;
const CLOCK_SUSPECT_WINDOW_MS = 7 * 24 * 3_600_000;
const CLOCK_CHECK_INTERVAL_MS = 60_000;
const STATUS_CACHE_MS = 3_000;

export interface LicensingOptions {
  directory?: string;
  publicKeyText?: string | null;
  enforcement?: EnforcementMode;
  clock?: () => Date;
  appVersion?: string;
  machineId?: string;
  /** In tests, skip reading registry/network for a machine id. */
  trustStore?: LicenseStore;
  /**
   * The protected licence folder Setup created, when this copy is an installed
   * one. Left undefined the service looks for it itself (see
   * [installedLicenceDirectory]); tests pass it explicitly, or pass `null` to
   * say "this is a development copy".
   */
  installedDirectory?: string | null;
}

@Injectable()
export class LicensingService implements OnModuleInit {
  private readonly logger = new Logger('Licensing');
  private readonly directory: string;
  private readonly publicKeyTextOverride: string | null;
  private readonly clock: () => Date;
  private readonly appVersion: string;
  private readonly machineIdOverride: string | null;
  /**
   * The licence folder that belongs to the installer, or null in a copy that
   * was never installed. It is the difference between "a development machine
   * may be configured by whoever runs it" and "a customer machine's licence
   * settings cannot be changed by the person using the program".
   */
  private readonly installedDirectory: string | null;
  /**
   * The public key(s) this installation already trusts for signed artefacts.
   *
   * Exposed so another signed thing - an add-on activation key - is verified
   * by the same issuer identity as the licence itself, instead of a second
   * trust store that could drift from this one. Public key material only:
   * nothing here can mint a key.
   */
  trustedIssuerPems(): string[] {
    return [this.publicKeyPem, this.nextPublicKeyPem].filter((pem): pem is string => !!pem && pem.trim().length > 0);
  }

  private readonly preserveTrustState: boolean;

  private trustStore?: LicenseStore;
  private enforcementExplicit = false;
  private store!: LicenseStore;
  private installedStateError: 'LICENSE_STATE_DAMAGED' | null = null;
  private publicKeyPem: string | null = null;
  private publicKeyring: PublicLicenseKeyring | null = null;
  private nextPublicKeyPem: string | null = null;
  private publicKeyPrint: string | null = null;
  // Last completed check, for non-blocking health diagnostics only. A guard
  // decision always uses its own fresh check, never this shared observation.
  private installedKeyAvailable = false;
  private enforcement: EnforcementMode = 'warn';
  private lastClockCheck = 0;
  /**
   * Set when the installed key file is valid but its fingerprint could not be
   * saved yet (a transient lock on the state file). The key stays in use and
   * the save is retried, so a momentary filesystem lock cannot turn an
   * activated installation into "no key configured".
   */
  private pendingKeyPersist = false;
  private pendingKeyPersistAt = 0;
  /// The last status, one entry per company ('' is the installation itself).
  /// A single slot would hand one company's verdict to the next request.
  private lastStatus = new Map<string, { at: number; value: LicenseStatus }>();
  private ready: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    // Not a provider: the options are a plain object the tests pass in, so
    // Nest must not try to resolve it from the container.
    @Optional() options: LicensingOptions = {},
  ) {
    // An installed copy keeps its licence state where Setup put it, and
    // nowhere else: LICENSE_STATE_DIR is part of the environment of whoever
    // started the program, so honouring it there would let any user move the
    // licence state to a folder they can rewrite.
    this.installedDirectory =
      options.installedDirectory === undefined
        ? installedLicenceDirectory()
        : options.installedDirectory;
    this.directory =
      options.directory ??
      this.installedDirectory ??
      process.env.LICENSE_STATE_DIR ??
      defaultStateDirectory();
    // The installer markers themselves could be missing. Do not treat the
    // default Windows state folder as disposable merely because of that.
    this.preserveTrustState = Boolean(this.installedDirectory) ||
      (platform() === 'win32' &&
        resolve(this.directory).toLowerCase() === resolve(defaultStateDirectory()).toLowerCase());
    this.publicKeyTextOverride = options.publicKeyText ?? null;
    this.clock = options.clock ?? (() => new Date());
    this.appVersion =
      options.appVersion ??
      process.env.KAYAN_APP_VERSION ??
      readBackendVersion();
    // On an installed copy the machine id comes from the machine, never from
    // LICENSE_MACHINE_ID: that variable would let a key issued for one
    // computer be used on another. Tests pass the id in directly.
    this.machineIdOverride =
      options.machineId ??
      (this.installedDirectory
        ? null
        : (process.env.LICENSE_MACHINE_ID ?? '').trim() || null);
    this.trustStore = options.trustStore;
    if (options.enforcement) {
      this.enforcement = options.enforcement;
      this.enforcementExplicit = true;
    } else if (this.preserveTrustState) {
      // The guard must fail closed even if bootstrap fails before it can read
      // the state or public key from a protected Windows state directory.
      this.enforcement = 'enforce';
    }
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.ensureReady();
    } catch {
      // Fail closed without putting licence, machine or database data in logs.
      this.logger.error('Licensing did not start; business operations remain blocked.');
    }
  }

  // ─────────────────────────────────────────────────────────────── readiness

  private ensureReady(): Promise<void> {
    if (!this.ready) {
      // A bootstrap that failed - typically because the database was not up
      // yet - must not be remembered as a permanent verdict: the next request
      // tries again instead of the installation staying unlicensed until the
      // service is restarted.
      this.ready = this.bootstrap().catch((error) => {
        this.ready = null;
        throw error;
      });
    }
    return this.ready;
  }

  private async bootstrap(): Promise<void> {
    this.openStore();
    this.loadKey();
    this.resolveEnforcement();
    await this.reconcile();
    await this.runClockCheck(true);
    // Keep reporting the failure until the restored store, database and clock
    // have all completed bootstrap, not merely until the JSON could be read.
    this.installedStateError = null;
    this.logger.log(`Licence subsystem started in ${this.enforcement} mode.`);
  }

  private openStore(): void {
    // During recovery the damaged file may temporarily be moved aside. Even
    // with an environment-provided secret, never initialize a blank store in
    // that gap; wait for the operator to put the trusted backup in place.
    if (this.installedStateError && !existsSync(join(this.directory, 'license-state.json'))) {
      throw new ServiceUnavailableException({
        code: 'LICENSE_STATE_DAMAGED',
        detail: 'Licence state recovery is incomplete. Preserve the damaged file and restore a current trusted backup from this installation before retrying.',
      });
    }
    if ((LICENSE_V2_BUILD as boolean) === true) {
      // The per-company licence store is not implemented in this build. Refuse
      // explicitly and keep enforcing; never fall through to the v1 store on
      // state that may be v2. This is "feature unavailable", not file damage.
      this.enforcement = 'enforce';
      throw new ServiceUnavailableException({
        code: 'LICENSE_V2_UNAVAILABLE',
        detail: 'The per-company licence feature is not available in this build.',
      });
    }
    try {
      this.store = this.trustStore ?? new LicenseStore(this.directory);
    } catch (error) {
      if (
        error instanceof LicenseStateError &&
        (error.code === 'TAMPERED' || error.code === 'UNREADABLE')
      ) {
        // Do not discard or recreate an installed trust store. It contains
        // anti-rollback watermarks that cannot be reconstructed safely from a
        // possibly older database. Keep the file and key unchanged and fail
        // closed, with a clear recovery path instead of a startup hang.
        this.enforcement = 'enforce';
        this.installedStateError = 'LICENSE_STATE_DAMAGED';
        throw new ServiceUnavailableException({
          code: 'LICENSE_STATE_DAMAGED',
          detail: 'تعذر التحقق من ملف حالة الترخيص. احتفظ بالملف التالف وتواصل مع الدعم لاستعادة نسخة موثوقة وحديثة من الجهاز نفسه؛ لا تحذف الملف ولا تعِد التثبيت. / The licence state cannot be verified. Preserve the damaged file and contact support to restore a current trusted backup from this installation; do not delete it or reinstall.',
        });
      }
      throw error;
    }
  }

  private loadKey(): void {
    // Bootstrap can retry after an earlier partial failure. Never carry a key
    // from that failed attempt into a later attempt with a missing/bad file.
    this.publicKeyPem = null;
    this.publicKeyring = null;
    this.nextPublicKeyPem = null;
    this.publicKeyPrint = null;
    this.installedKeyAvailable = false;
    this.pendingKeyPersist = false;
    this.pendingKeyPersistAt = 0;
    const candidates: string[] = [];

    if (this.installedDirectory) {
      // The installed key file is the only key this copy accepts. Both
      // LICENSE_PUBLIC_KEY and LICENSE_PUBLIC_KEY_FILE are set by whoever
      // starts the program, and a key chosen that way would verify a licence
      // signed by the user. The file itself is writable only by
      // Administrators and the PostgreSQL service account.
      const installedKey = join(this.installedDirectory, 'public-key.pem');
      const text = readTextIfPresent(installedKey);
      if (text) {
        candidates.push(text);
      } else {
        this.logger.error(
          'This is an installed copy but its licence key file is missing. ' +
            'No key can be verified until the installation is repaired.',
        );
      }
      this.adoptPublicKey(candidates);
      if (this.publicKeyPem && existsSync(join(this.installedDirectory, 'keyring.required'))) {
        const next = readTextIfPresent(join(this.installedDirectory, 'public-key-next.pem'));
        try {
          if (!next) throw new Error('missing transition key');
          this.publicKeyring = PublicLicenseKeyring.fromPinnedPem(this.publicKeyPem, next);
          this.nextPublicKeyPem = next;
        } catch {
          this.publicKeyPem = null;
          this.publicKeyPrint = null;
          this.installedKeyAvailable = false;
          this.logger.error('The installed licence keyring is incomplete or invalid. Business operations are blocked.');
        }
      }
      return;
    }

    if (this.publicKeyTextOverride) candidates.push(this.publicKeyTextOverride);
    const inline = (process.env.LICENSE_PUBLIC_KEY ?? '').trim();
    if (inline) candidates.push(inline);
    const file =
      (process.env.LICENSE_PUBLIC_KEY_FILE ?? '').trim() ||
      join(this.directory, 'public-key.pem');
    const fromFile = readTextIfPresent(file);
    if (fromFile) candidates.push(fromFile);
    this.adoptPublicKey(candidates);
  }

  /** Uses the first candidate that really is an Ed25519 public key. */
  private adoptPublicKey(candidates: string[]): void {
    for (const candidate of candidates) {
      try {
        const key = loadPublicKey(candidate);
        const fingerprint = publicKeyFingerprint(key);
        const recorded = this.store.current.publicKeyFingerprint;
        if (this.preserveTrustState && recorded && recorded !== fingerprint) {
          // A valid but different key is not a verified key transition. Keep
          // the recorded fingerprint and fail closed until support restores
          // the installed key or an approved migration is implemented.
          this.logger.error('The installed licence verification key differs from the protected state. Business operations are blocked.');
          return;
        }
        try {
          this.store.update((state) => {
            state.publicKeyFingerprint = fingerprint;
          });
        } catch (error) {
          // A write that failed is not a rejected key. The key file on disk is
          // the authority, the recorded fingerprint was empty or identical, and
          // the only thing missing is our own note of it. Keep the key in use
          // and try again; refusing here blocks every screen in the program
          // because an antivirus happened to be reading the file.
          if (!(error instanceof LicenseStateError) || error.code !== 'WRITE_FAILED') {
            throw error;
          }
          this.pendingKeyPersist = true;
          this.pendingKeyPersistAt = 0;
          this.logger.error(
            `The installed licence verification key is valid but its fingerprint could not be saved yet: ${error.message} Business operations continue and the save is retried.`,
          );
        }
        this.publicKeyPem = candidate;
        this.publicKeyPrint = fingerprint;
        this.installedKeyAvailable = true;
        return;
      } catch (error) {
        this.logger.warn(
          `A configured licence public key was rejected: ${(error as Error).message}`,
        );
      }
    }
    this.logger.warn(
      'No licence public key is configured. Keys cannot be verified until one is installed.',
    );
  }

  /**
   * Revalidate the installed public-key source at each protected request and
   * immediately before a licence mutation. Do not use a time-based cache:
   * removal or replacement must fail the next check. Only a small regular
   * file is read, asynchronously; concurrent requests make independent
   * decisions and do not overwrite the protected fingerprint or loaded key.
   * Health only reports the last completed observation and never waits on IO.
   * A filesystem change *after* this check cannot cancel an in-flight action.
   */
  private async verificationKeyAvailable(): Promise<boolean> {
    if (!this.installedDirectory) return Boolean(this.publicKeyPrint);
    if (this.publicKeyring && !existsSync(join(this.installedDirectory, 'keyring.required'))) {
      this.installedKeyAvailable = false;
      return false;
    }
    if (!this.publicKeyPem || !this.publicKeyPrint || !this.store.current.publicKeyFingerprint) {
      this.installedKeyAvailable = false;
      return false;
    }
    const paths = [join(this.installedDirectory, 'public-key.pem')];
    if (this.publicKeyring) paths.push(join(this.installedDirectory, 'public-key-next.pem'));
    const maxBytes = 16 * 1024;
    let valid = true;
    try {
      for (const path of paths) {
      let file: Awaited<ReturnType<typeof fs.open>> | undefined;
      try {
      const before = await fs.lstat(path);
      if (!before.isFile() || before.size <= 0 || before.size > maxBytes) throw new Error('invalid public key file');
      const flags = platform() === 'win32'
        ? constants.O_RDONLY
        : constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
      file = await fs.open(path, flags);
      const opened = await file.stat();
      const buffer = Buffer.alloc(maxBytes + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      const after = await fs.lstat(path);
      const sameFile = (a: typeof before, b: typeof before) =>
        a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino &&
        a.size === b.size && a.mtimeMs === b.mtimeMs;
      if (!sameFile(before, opened) || !sameFile(opened, after) || bytesRead !== opened.size) {
        throw new Error('public key file changed during verification');
      }
      const fingerprint = publicKeyFingerprint(loadPublicKey(buffer.subarray(0, bytesRead).toString('utf8')));
      const expected = path === paths[0] ? this.publicKeyPrint : publicKeyFingerprint(loadPublicKey(this.nextPublicKeyPem!));
      valid = valid && fingerprint === expected;
      } finally { if (file) await file.close().catch(() => undefined); }
      }
      valid = valid && this.publicKeyPrint === this.store.current.publicKeyFingerprint;
    } catch {
      // Missing, unreadable, malformed or different key: fail closed without
      // logging file contents or changing any protected state.
      valid = false;
    }
    this.installedKeyAvailable = valid;
    return valid;
  }

  /**
   * The mode, in order of authority: an explicit constructor option, the
   * environment, what this installation recorded the first time it enforced,
   * and finally the safe default.
   *
   * Recording the mode is what stops "delete the key file" from downgrading a
   * licensed installation: the file's own memory says it was enforcing.
   */
  private resolveEnforcement(): void {
    if (this.enforcementExplicit) return;

    // An installed copy enforces, always - even if its key file has been
    // removed, in which case no key can verify and the installation stays
    // blocked until it is repaired. Nothing in the environment can turn this
    // off: those two files are written by Setup into a folder the person using
    // the program cannot change.
    if (this.installedDirectory) {
      if (!this.publicKeyPrint) {
        this.logger.error(
          'This installation is meant to enforce licences but its public key file ' +
            'is missing, so no licence can be verified. Business operations stay ' +
            'blocked until the installation is repaired.',
        );
      }
      this.enforcement = 'enforce';
      this.store.update((state) => {
        state.enforcement = this.enforcement;
      });
      return;
    }

    const env = (process.env.LICENSE_ENFORCEMENT ?? '').trim().toLowerCase();
    if (env === 'off' || env === 'warn' || env === 'enforce') {
      this.enforcement = env;
    } else if (this.store.current.enforcement) {
      this.enforcement = this.store.current.enforcement;
    } else {
      this.enforcement = this.publicKeyPrint ? 'enforce' : 'warn';
    }

    // The recorded mode can be raised, never lowered: once this installation
    // has enforced licences, an environment variable set by the person using
    // the program cannot quietly return it to "warn".
    if (this.store.current.enforcement === 'enforce' && this.enforcement !== 'enforce') {
      this.logger.warn(
        `Refusing to lower licence enforcement from enforce to ${this.enforcement}: ` +
          'this installation already enforced licences.',
      );
      this.enforcement = 'enforce';
    }

    this.store.update((state) => {
      state.enforcement = this.enforcement;
    });
  }

  /** Watermarks belong to one licence, not merely to one computer. A
   * mismatching row or key needs an explicitly verified transition; blindly
   * merging could make an expired or unrelated licence perpetual. */
  private assertLicenseIdentity(licenseId: string | null | undefined): void {
    const state = this.store.current;
    const protectedId = state.licenseId;
    // A legacy or damaged state may contain entitlement watermarks without
    // their owner. Never attach those grants to an arbitrary database row or
    // incoming key merely because the protected ID is absent. Preserve both
    // sides for an authorised recovery; do not infer identity from the device.
    const unboundEntitlement = !protectedId && Boolean(
      state.perpetual || state.maxSeatLimit > 0 || state.licenseExpiresAt,
    );
    if (licenseId && ((protectedId && protectedId !== licenseId) || unboundEntitlement)) {
      throw new ForbiddenException({
        code: 'LICENSE_STATE_ID_MISMATCH',
        detail: 'حالة الترخيص المحمية على هذا الجهاز تخص ترخيصًا آخر غير ترخيص هذا المفتاح. أصدر المفتاح من الترخيص الأصلي الذي فُعّل به هذا الجهاز، أو اطلب من المورّد نقل الترخيص. لا تحذف البيانات. / The protected licence state does not match the database record. Preserve the data and seek an authorised recovery or transfer.',
      });
    }
  }

  // ──────────────────────────────────────────────────────────────── identity

  machineId(): string {
    if (this.machineIdOverride) return this.machineIdOverride;
    return machineFingerprint();
  }

  installId(): string {
    return this.store.current.installId;
  }

  // ──────────────────────────────────────────────────────────────── status

  /**
   * Retries a fingerprint save that a transient file lock refused. Throttled so
   * a locked file is not rewritten on every request, and silent on success
   * beyond one log line.
   */
  private retryPendingKeyPersist(): void {
    if (!this.pendingKeyPersist || !this.publicKeyPrint) return;
    const now = Date.now();
    if (this.pendingKeyPersistAt && now - this.pendingKeyPersistAt < 10_000) return;
    this.pendingKeyPersistAt = now;
    const print = this.publicKeyPrint;
    try {
      this.store.update((state) => {
        state.publicKeyFingerprint = print;
      });
      this.pendingKeyPersist = false;
      this.logger.log('The licence verification key fingerprint is now saved.');
    } catch (error) {
      this.logger.warn(
        `The licence key fingerprint still cannot be saved: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Whether the licence row's own claim is backed by the vendor signature that
   * produced it.
   *
   * The row lives in the application database, which the operator can edit, and
   * which arrives in every backup that is restored. Trusting `status` and
   * `expiresAt` from it means anybody who can write that row grants themselves a
   * licence. So the row is checked against the signed key stored beside it: the
   * same payload, bound to the same key id, licence, machine and text.
   *
   * Rows that predate the stored proof (legacy activations) have nothing to
   * verify. They are covered instead by the protected watermark: an installation
   * that was activated has `licenseExpiresAt`/`maxSeatLimit` in its signed state
   * file, and a row claiming far more than that was edited after the fact.
   */
  private async recordedRowIsProven(row: LicenseRow): Promise<boolean> {
    // No key loaded means no key can verify anything; `keyAvailable` already
    // blocks the installation in that case, and saying "unproven" here would
    // turn a missing key into a licence error.
    if (!this.publicKeyPem) return true;
    let records: Array<{
      keyId: string; licenseId: string; type: string; machineId: string | null;
      payloadJson: string; signedKey: string | null; appliedAt?: Date;
    }> = [];
    try {
      // A key issued without a machine binding (a vendor key typed into the
      // licence screen, a transfer) is recorded with a null machine, so it
      // belongs to this installation too: match the machine and the null.
      const candidates = (await this.prisma.licenseKeyRecord.findMany({
        where: { licenseId: row.licenseId },
        orderBy: { appliedAt: 'asc' },
        take: 40,
      })) as unknown as typeof records;
      records = candidates.filter((record) => record.machineId === row.machineId || record.machineId === null);
    } catch {
      // The database cannot answer: refuse rather than grant. The caller turns
      // this into a blocked state and the log line says why.
      return false;
    }

    // The same trust set that accepted the key when it was applied decides
    // whether the recorded proof is good. Activation goes through the keyring,
    // which carries the current AND the next vendor key during a rotation; the
    // proof used to be checked against the current key alone, so a licence
    // signed with the other half of the ring activated, stored its proof, and
    // then read as unproven on every launch - and every update that moved the
    // pinned key broke a working licence the same way, with no way out that did
    // not need a new key from the supplier.
    const proofKeys = [this.publicKeyPem, this.nextPublicKeyPem]
      .filter((pem): pem is string => !!pem && pem.trim().length > 0)
      .map((pem) => loadPublicKey(pem));
    const verified: Array<{ type: string; payload: any }> = [];
    for (const record of records) {
      if (!record.signedKey) continue;
      if (record.type === 'MAINTENANCE') {
        // A row the issuer upgraded in place carries the maintenance key that
        // authorised the upgrade, not an activation key: the register never
        // kept the original key text, so there was nothing to restore.
        for (const publicKey of proofKeys) {
          try {
            verifyRecordedMaintenanceProof(
              {
                keyId: record.keyId,
                licenseId: record.licenseId,
                type: record.type,
                machineId: record.machineId,
                payloadJson: record.payloadJson,
                signedKey: record.signedKey,
              },
              publicKey,
            );
            verified.push({ type: record.type, payload: JSON.parse(record.payloadJson) });
            break;
          } catch {
            // The other half of the ring may be the one that signed it.
          }
        }
        continue;
      }
      for (const publicKey of proofKeys) {
        try {
          verifyRecordedLicenseProof(
            {
              keyId: record.keyId,
              licenseId: record.licenseId,
              type: record.type,
              machineId: record.machineId,
              payloadJson: record.payloadJson,
              signedKey: record.signedKey,
            },
            publicKey,
          );
          verified.push({ type: record.type, payload: JSON.parse(record.payloadJson) });
          break;
        } catch {
          // One key does not condemn the record: the other half of the ring may
          // be the one that signed it. Only when every key fails is the record
          // not proof of anything.
        }
      }
    }

    if (verified.length === 0) {
      // Nothing signed proves this row at all. It is a claim in a database the
      // operator can edit, so it is refused - and the shop is told exactly what
      // to do: paste the key again, which stores its proof.
      this.noteLegacyProofOnce(row);
      this.logger.error(
        'No stored licence key proves this installation. The licence is treated as unproven and business operations stay blocked until the key is applied again from the licence screen or the supplier reissues it.',
      );
      return false;
    }

    // A verified key proves the vendor issued something for this installation.
    // The term the row claims still has to fit what the signed keys and the
    // protected watermark allow, or an edited `expiresAt` would extend a
    // licence without any key at all.
    let bound: number | null = null;
    for (const record of verified) {
      const end = signedTermBound(record.payload);
      if (end === Infinity) { bound = Infinity; break; }
      if (end !== null && (bound === null || end > bound)) bound = end;
    }
    const store = this.store.current;
    const own = !store.licenseId || row.licenseId === store.licenseId;
    if (own) {
      // A renewal moves the expiry forward without stating where it lands, so
      // the HMAC-signed state watermark is what covers it - and only for this
      // installation's own licence, which is the one it describes.
      if (store.perpetual) bound = Infinity;
      else if (store.licenseExpiresAt) {
        const watermark = new Date(store.licenseExpiresAt).getTime();
        if (Number.isFinite(watermark) && (bound === null || watermark > bound)) bound = watermark;
      }
    }
    if (bound === Infinity) return true;
    if (row.expiresAt === null) return false; // perpetual claimed without a perpetual key
    if (bound === null) return false; // nothing signed says how far this row may reach
    return row.expiresAt.getTime() <= bound + PROOF_GRACE_MS;
  }

  private noteLegacyProofOnce(row: LicenseRow): void {
    if (this.store.current.legacyProofNoted) return;
    try {
      this.store.update((state) => {
        state.legacyProofNoted = true;
      });
    } catch {
      // A state write that fails must not turn a working licence into a blocked
      // one; the note is retried on the next status check.
      return;
    }
    this.logger.warn(
      'This installation runs a licence row that predates the stored proof, so the row is treated as unproven and blocked until the key is applied again. It is recorded once for the supplier.',
    );
    void this.prisma.licenseEvent
      .create({
        data: {
          licenseId: row.licenseId,
          type: 'LEGACY_UNSIGNED',
          detail: 'licence row predates the stored vendor proof; protected watermark applies',
        },
      })
      .catch(() => undefined);
  }

  /**
   * A legacy row (no stored proof) may not claim more than this installation was
   * ever granted. The watermark lives in the HMAC-signed state file, so editing
   * the database cannot move it.
   *
   * A renewal writes the row and then the watermark; a write that fails leaves
   * the watermark behind by seconds, so only a claim far beyond it is refused.
   */
  async status(options: { fresh?: boolean; companyId?: string } = {}): Promise<LicenseStatus> {
    await this.ensureReady();
    this.retryPendingKeyPersist();
    const keyAvailable = await this.verificationKeyAvailable();
    const currentMachineId = this.machineId();
    const cacheKey = options.companyId ?? '';
    const cached = this.lastStatus.get(cacheKey);
    const cacheAge = cached ? this.clock().getTime() - cached.at : -1;
    if (
      // An enforced request re-reads the licence row and machine binding;
      // a cached ACTIVE result cannot authorise after a database replacement.
      !this.isEnforced() && !options.fresh &&
      cached &&
      cached.value.configured === keyAvailable &&
      cached.value.machineId === currentMachineId &&
      cacheAge >= 0 && cacheAge < STATUS_CACHE_MS
    ) {
      return cached.value;
    }

    await this.runClockCheck(false);

    // Which licence decides: the company's own when it holds one, and the
    // installation's when it does not - so an installation that was never
    // split into per-company licences keeps working exactly as it did. An
    // expired licence of one company therefore stops that company alone.
    const row = options.companyId
      ? await this.licenseRowOfCompany(options.companyId)
      : await this.licenseRow();
    // Another company's own licence is proven by its signed database row, not
    // by the protected state, which still names the installation's first
    // licence (the same rule a seat for that company follows).
    if (!(await this.isOtherCompanyLicence(this.prisma, row))) {
      this.assertLicenseIdentity(row?.licenseId);
    }
    const used = await this.usedSeats();
    const now = this.clock();
    const store = this.store.current;
    // A rollback warning must not make a licence valid again before startsAt
    // or extend its term: evaluate validity at the highest trusted time seen.
    const lastSeenAt = store.lastSeenAt ? new Date(store.lastSeenAt) : now;
    const validityNow = lastSeenAt.getTime() > now.getTime() ? lastSeenAt : now;

    // The row is a claim, not proof. Check it before it can make this
    // installation active; an unproven row is reported as an invalid status so
    // the shell asks for support instead of working on it.
    // With no usable verification key there is nothing to check against, and
    // `keyAvailable` already blocks the installation.
    const proven = row && keyAvailable ? await this.recordedRowIsProven(row) : true;

    let state: LicenseState;
    if (!row) state = 'UNLICENSED';
    // A row copied to another computer is named as such before the proof is
    // weighed: the proof for that machine cannot exist here, and "wrong machine"
    // is the answer the shop can act on.
    else if (row.machineId !== currentMachineId) state = 'WRONG_MACHINE';
    else if (!proven) state = 'INVALID_STATUS';
    else if (row.status === 'REVOKED') state = 'REVOKED';
    else if (!mutableLicenseStatus(row.status)) state = 'INVALID_STATUS';
    else if (row.status === 'SUSPENDED' || store.clockState === 'TAMPERED') {
      state = 'SUSPENDED';
    } else if (row.startsAt.getTime() > validityNow.getTime()) {
      state = 'NOT_YET_VALID';
    } else if (row.expiresAt && row.expiresAt.getTime() <= validityNow.getTime()) {
      state = 'EXPIRED';
    } else {
      state = 'ACTIVE';
    }

    const expiresAt = row?.expiresAt ?? null;
    const perpetual = row ? isPerpetual(row.expiresAt) : false;
    const days = daysRemaining(expiresAt, validityNow);
    const limit = row?.seatLimit ?? 0;
    const blocked =
      this.enforcement === 'enforce' && (state !== 'ACTIVE' || !keyAvailable);

    const value: LicenseStatus = {
      state,
      blocked,
      enforcement: this.enforcement,
      configured: keyAvailable,
      licenseId: row?.licenseId ?? store.licenseId,
      machineId: currentMachineId,
      installId: store.installId,
      issuedAt: row?.issuedAt?.toISOString() ?? null,
      startsAt: row?.startsAt?.toISOString() ?? null,
      expiresAt: expiresAt ? expiresAt.toISOString() : null,
      perpetual,
      daysRemaining: perpetual ? null : days,
      expiringSoon: perpetual ? false : days !== null && days <= 14 && state === 'ACTIVE',
      seats: {
        limit,
        used,
        available: limit > 0 ? Math.max(limit - used, 0) : null,
      },
      clock: {
        state: store.clockState === 'OK' && row?.clockState === 'WARNING'
          ? 'WARNING'
          : store.clockState,
        lastSeenAt: store.lastSeenAt,
        note: row?.clockNote ?? null,
      },
      publicKeyFingerprint: this.publicKeyPrint,
      requestCode: this.requestCodeObject().code,
      serverTime: now.toISOString(),
    };
    this.lastStatus.set(cacheKey, { at: now.getTime(), value });
    return value;
  }

  /**
   * What the desktop shell may know before anybody has signed in: whether this
   * copy enforces licences, and whether a verification key is installed.
   *
   * It reads memory only - no database, no clock check - because it is served
   * from the health route, which must answer even when the database cannot.
   * The shell compares it with what the installation's settings demand and
   * refuses to open the program against a server that quietly stopped
   * enforcing (turning LICENSE_ENFORCEMENT down and pointing the program at a
   * second server is otherwise a working way round the licence).
   */
  licenseSummary(): { enforcement: EnforcementMode; configured: boolean; stateError?: 'LICENSE_STATE_DAMAGED' } {
    // Retry in the background when an operator has restored a trusted backup.
    // Never make the health route wait for the database. Until bootstrap has
    // actually completed it continues to report the failure and fail closed.
    if (this.installedStateError && !this.ready) {
      void this.ensureReady().catch(() => undefined);
    }
    return {
      enforcement: this.enforcement,
      configured: this.installedDirectory ? this.installedKeyAvailable : Boolean(this.publicKeyPrint),
      ...(this.installedStateError ? { stateError: this.installedStateError } : {}),
    };
  }

  /// Repairs an installation with a key the issuer signed, and nothing else.
  ///
  /// The key is the permission: it names one machine, it carries a window, and
  /// it lists the repairs it authorises. What a repair may change is fixed
  /// here rather than described by the key, so a key can never ask for
  /// something the product does not already know how to do.
  ///
  /// Every repair reports what it changed, in the operator's words, so the
  /// person at the machine can read it back and the supplier can see it.
  async applyMaintenance(
    key: string,
    action: MaintenanceAction,
    actor: LicenseActor,
  ): Promise<{ action: MaintenanceAction; applied: boolean; changes: string[] }> {
    await this.ensureReady();
    const proofKeys = [this.publicKeyPem, this.nextPublicKeyPem]
      .filter((pem): pem is string => !!pem && pem.trim().length > 0)
      .map((pem) => loadPublicKey(pem));
    let verified: MaintenancePayload | null = null;
    let refusal: unknown = null;
    for (const publicKey of proofKeys) {
      try {
        verified = verifyMaintenanceKey(key, publicKey, { machineId: this.machineId() });
        break;
      } catch (error) {
        refusal = error;
      }
    }
    if (!verified) {
      const code = (refusal as { code?: string } | null)?.code ?? 'INVALID_PROOF';
      throw new ForbiddenException({
        code: `MAINTENANCE_${code}`,
        detail:
          'مفتاح الصيانة غير صالح لهذا الجهاز أو خارج مدته. / The maintenance key is not valid for this machine, or it is outside its window.',
      });
    }
    if (!authorises(verified, action)) {
      throw new ForbiddenException({
        code: 'MAINTENANCE_NOT_AUTHORISED',
        detail:
          'مفتاح الصيانة ده مش بيسمح بالإصلاح المطلوب. / This maintenance key does not authorise that repair.',
      });
    }

    switch (action) {
      case 'UPGRADE_LEGACY_ROW':
        return this.upgradeLegacyRow(verified, key, actor);
      default:
        throw new ForbiddenException({
          code: 'MAINTENANCE_ACTION_UNSUPPORTED',
          detail:
            'الإصلاح ده مش متاح في النسخة دي. / This repair is not available in this version.',
        });
    }
  }

  /// Brings a row written before proofs existed up to the signed form, in
  /// place. The row keeps its identity, its machine and its end date: what is
  /// added is the issuer's attestation that proves it, and an event that says
  /// who asked and which key did it.
  private async upgradeLegacyRow(
    verified: MaintenancePayload,
    keyText: string,
    actor: LicenseActor,
  ): Promise<{ action: MaintenanceAction; applied: boolean; changes: string[] }> {
    const attestation = verified.licence;
    if (!attestation) {
      throw new ForbiddenException({
        code: 'MAINTENANCE_KEY_INCOMPLETE',
        detail:
          'مفتاح الصيانة لا يحمل بيانات الترخيص. / The maintenance key carries no licence facts.',
      });
    }
    const row = await this.prisma.licenseInstallation.findFirst({
      where: { licenseId: attestation.licenseId },
    });
    if (!row) {
      throw new NotFoundException({
        code: 'LICENSE_NOT_INSTALLED',
        detail:
          'مفيش ترخيص بالرقم ده على الجهاز. / No licence with that id is installed on this computer.',
      });
    }
    if (row.machineId !== this.machineId()) {
      throw new ForbiddenException({
        code: 'MAINTENANCE_WRONG_MACHINE',
        detail:
          'الترخيص مربوط بجهاز تاني. / The licence is bound to another machine.',
      });
    }
    const changes: string[] = [];
    // The unique keyId is what makes a second run a no-op rather than a second
    // proof; reading it first turns the refusal into a plain answer.
    const already = await this.prisma.licenseKeyRecord.findUnique({
      where: { keyId: verified.keyId },
    });
    if (already) {
      changes.push(
        'هذا الإصلاح مطبَّق بالفعل على هذا الجهاز. / This repair is already applied on this computer.',
      );
      return { action: 'UPGRADE_LEGACY_ROW', applied: false, changes };
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.licenseKeyRecord.create({
        data: {
          keyId: verified.keyId,
          licenseId: attestation.licenseId,
          type: 'MAINTENANCE',
          payloadJson: JSON.stringify(verified),
          signedKey: keyText.replace(/\s+/g, '').trim(),
          machineId: verified.machineId,
          appliedBy: actor.userId ?? null,
          ipAddress: actor.ipAddress ?? null,
          note: verified.note ?? null,
        },
      });
      await tx.licenseEvent.create({
        data: {
          licenseId: attestation.licenseId,
          type: 'MAINTENANCE_UPGRADE',
          detail: 'licence row brought up to the signed form in place; identity, machine and end date unchanged',
        },
      });
    });
    changes.push(
      'تم إثبات الترخيص الموجود في مكانه. لم يتغيّر رقم الترخيص ولا الجهاز ولا تاريخ الانتهاء. / The existing licence is proven in place; its id, machine and end date are unchanged.',
    );
    this.lastStatus.clear();
    return { action: 'UPGRADE_LEGACY_ROW', applied: true, changes };
  }

  async isBlocked(): Promise<boolean> {
    try {
      const status = await this.status();
      return status.blocked;
    } catch {
      // A failure to establish validity is never permission to work. Avoid
      // copying arbitrary database or licence error data into the log.
      this.logger.error('The licence state could not be read; business operations are blocked.');
      return true;
    }
  }

  requestCodeObject(): { code: string; request: ActivationRequest } {
    const request: ActivationRequest = {
      v: 1,
      machineId: this.machineId(),
      installId: this.store ? this.store.current.installId : 'unknown',
      appVersion: this.appVersion,
      requestedAt: this.clock().toISOString(),
      nonce: randomBytes(8).toString('hex'),
    };
    return { code: buildRequestCode(request), request };
  }

  async requestCode(): Promise<{ code: string; machineId: string; appVersion: string }> {
    await this.ensureReady();
    const { code } = this.requestCodeObject();
    return { code, machineId: this.machineId(), appVersion: this.appVersion };
  }

  // ──────────────────────────────────────────────────────────────── keys

  private async assertVerificationKey(): Promise<void> {
    if (!(await this.verificationKeyAvailable())) {
      throw new ServiceUnavailableException({
        detail: 'The installed licence verification key is unavailable or does not match the protected fingerprint. Preserve the data and contact support.',
        code: 'LICENSE_PUBLIC_KEY_MISSING',
      });
    }
  }

  activate(key: string, actor: LicenseActor = {}): Promise<LicenseStatus> {
    return this.applyKey(key, 'ACTIVATION', actor);
  }

  renew(key: string, actor: LicenseActor = {}): Promise<LicenseStatus> {
    return this.applyKey(key, 'RENEWAL', actor);
  }

  addSeats(key: string, actor: LicenseActor = {}): Promise<LicenseStatus> {
    return this.applyKey(key, 'SEATS', actor);
  }

  /// One more company slot. Each key is single use, signed for this machine and this licence.
  addCompany(key: string, actor: LicenseActor = {}): Promise<LicenseStatus> {
    return this.applyKey(key, 'COMPANY', actor);
  }

  transfer(key: string, actor: LicenseActor = {}): Promise<LicenseStatus> {
    return this.applyKey(key, 'TRANSFER', actor);
  }

  private async applyKey(
    rawKey: string,
    expected: LicensePayload['type'],
    actor: LicenseActor,
  ): Promise<LicenseStatus> {
    await this.ensureReady();
    await this.assertVerificationKey();
    const parsed = this.verify(rawKey);
    const payload = parsed.payload;

    // The type is part of what the operator signed. A seats key presented as
    // an activation key (or the reverse) is refused here, before any row is
    // touched, so it cannot become a second grant of something else.
    if (payload.type !== expected) {
      throw new ForbiddenException({
        detail:
          `المفتاح ده نوعه مختلف عن الشاشة اللي بتستخدمها. استخدم الشاشة المطابقة لنوع المفتاح. لم يتغير شيء. / This is a ${describeType(payload.type)} key, and this screen applies ` +
          `${describeType(expected)} keys. Use the matching screen.`,
        code: 'LICENSE_KEY_WRONG_TYPE',
      });
    }

    const now = this.clock();
    const issuedAt = new Date(payload.issuedAt);
    if (issuedAt.getTime() > now.getTime() + 86_400_000) {
      throw new ForbiddenException({
        detail:
          'تاريخ المفتاح بعد تاريخ الجهاز. صحّح تاريخ ووقت الجهاز ثم جرّب تاني. لم يتغير شيء. / This key is dated in the future relative to this computer. Check the date and time of the machine, then try again.',
        code: 'LICENSE_KEY_FUTURE',
      });
    }

    const existing = await this.licenseRow();
    // A renewal or seat grant must never be spent against a copied licence.
    // A separately signed transfer to this machine remains the repair path.
    if (existing && existing.machineId !== this.machineId() && payload.type !== 'TRANSFER') {
      throw new ForbiddenException({
        detail: 'المفتاح ده لجهاز تاني. احفظ البيانات واطلب نقل ترخيص معتمد من المورّد. لم يتغير شيء. / This licence belongs to a different computer. Preserve the data and request an authorised transfer.',
        code: 'LICENSE_KEY_WRONG_MACHINE',
      });
    }
    // Re-entering the activation key that is already recorded for this licence
    // and machine is the recovery the licence screen promises to a row that
    // predates the stored proof ("paste the key again, which stores its
    // proof"). It has to be handled before the "already holds a licence"
    // refusal, which otherwise makes that promised recovery impossible: the
    // row stays unproven and blocked with no way out that does not need a new
    // key from the supplier. It grants nothing - the record keeps its key id,
    // licence and machine, and only the signed text it was created from is
    // written beside it.
    //
    // This sits above the replay checks on purpose. A row that predates the
    // stored proof has its key id in license_keys and in the protected
    // ledger, so the replay refusal would answer first and the recovery the
    // screen promises could never run. The guard below is what keeps that
    // safe: it only ever touches a record for this exact key, licence, type,
    // machine and payload text that carries no proof yet, and it grants no
    // term, no seat and no row.
    if (payload.type === 'ACTIVATION' && existing && existing.licenseId === payload.licenseId
      && existing.status !== 'REVOKED') {
      // A row whose key record is there but carries no proof gets the proof of
      // the same signed key. It grants nothing: the row keeps its term, its
      // seats and its status. A row with no key record at all is NOT repaired
      // here: that is indistinguishable from a replay in which the ledger was
      // deleted, and the replay refusals below must keep answering first.
      if (await this.storeProofOnExistingRecord(payload, parsed)) {
        this.assertLicenseIdentity(payload.licenseId);
        this.lastStatus.clear();
        return this.status({ fresh: true });
      }
    }
    if (existing && !mutableLicenseStatus(existing.status)) {
      throw invalidLicenseStatus();
    }
    const replay = await this.prisma.licenseKeyRecord.findUnique({
      where: { keyId: payload.keyId },
    });
    if (replay) {
      throw new ForbiddenException({
        detail:
          'المفتاح ده استُخدم قبل كده على التركيب ده. المفتاح بيتصرف مرة واحدة، اطلب من المورّد مفتاحًا جديدًا. / This key was already used on this installation. A key is spent once it has been applied; ask the supplier for a new one.',
        code: 'LICENSE_KEY_ALREADY_USED',
      });
    }
    // The protected ledger is authoritative even if an older restored
    // database predates the installation and therefore has no licence row.
    if (this.store.current.appliedKeys.includes(payload.keyId)) {
      throw new ForbiddenException({
        detail:
          'المفتاح ده استُخدم قبل كده على التركيب ده. المفتاح بيتصرف مرة واحدة، اطلب من المورّد مفتاحًا جديدًا. / This key was already used on this installation. A key is spent once it has been applied; ask the supplier for a new one.',
        code: 'LICENSE_KEY_ALREADY_USED',
      });
    }

    if (payload.type === 'ACTIVATION' || payload.type === 'TRANSFER' || payload.type === 'COMPANY') {
      if (payload.machineId !== this.machineId()) {
        throw new ForbiddenException({
          detail:
            'المفتاح صادر لجهاز تاني. ابعت للمورّد كود التفعيل اللي على الشاشة عشان يصدر مفتاحًا لجهازك. / This key was issued for a different computer. Send the supplier the activation code shown on this screen so a key for this machine can be issued.',
          code: 'LICENSE_KEY_WRONG_MACHINE',
        });
      }
    }
    if (payload.type !== 'ACTIVATION' && existing) {
      if (existing.licenseId !== payload.licenseId) {
        throw new ForbiddenException({
          detail:
            'المفتاح ده بيخص ترخيصًا غير المركّب على الجهاز. راجع الترخيص الحالي واطلب المفتاح الصحيح. لم يتغير شيء. / This key belongs to a different licence from the one installed on this computer.',
          code: 'LICENSE_KEY_WRONG_LICENSE',
        });
      }
    }
    // An already-installed licence takes precedence over a mismatch between
    // this activation key and the protected watermark: activation cannot
    // replace it, regardless of which licence the key names.
    if (payload.type === 'ACTIVATION' && existing) {
      throw new ForbiddenException({
        detail:
          'الجهاز عليه ترخيص بالفعل. للتجديد استخدم مفتاح تجديد، ولزيادة المقاعد مفتاح مقاعد، ومفتاح التفعيل التاني مش بيتقبل. / This computer already holds a licence. Use a renewal key to extend it or a seat key to raise the limit; a second activation key would replace nothing.',
        code: 'LICENSE_ALREADY_ACTIVE',
      });
    }
    // Compare the signed key with the protected watermark after the database
    // identity check, so a wrong-licence key gets the precise refusal reason.
    this.assertLicenseIdentity(payload.licenseId);
    // A renewal or a seat increase changes something that must already be
    // there. A transfer is the opposite: it arrives on a machine that has no
    // licence precisely because the licence is being moved onto it.
    if (
      (payload.type === 'RENEWAL' || payload.type === 'SEATS' || payload.type === 'COMPANY') &&
      !existing
    ) {
      throw new ForbiddenException({
        detail:
          'مفيش ترخيص على الجهاز يتعدّل. طبّق مفتاح تفعيل جديد الأول. / There is no licence on this computer to change. Apply a new activation key first.',
        code: 'LICENSE_NOT_INSTALLED',
      });
    }
    if (payload.type === 'TRANSFER' && !payload.state) {
      throw new ForbiddenException({
        detail: 'The transfer key carries no licence state to move.',
        code: 'LICENSE_KEY_INCOMPLETE',
      });
    }

    const used = await this.usedSeats();
    // Recheck after asynchronous preflight work, immediately before starting
    // a transaction that would spend the key or alter licence entitlements.
    await this.assertVerificationKey();

    const result = await this.prisma.$transaction(async (tx) => {
      // Writing the key first is the anti-replay lock: the unique keyId makes
      // a concurrent second attempt with the same key fail before it can
      // grant anything.
      await tx.licenseKeyRecord.create({
        data: {
          keyId: payload.keyId,
          licenseId: payload.licenseId,
          type: payload.type,
          payloadJson: parsed.payloadJson,
          // Persist only the key that has just passed signature verification.
          // Legacy rows lack this evidence; no recovery is inferred from them.
          signedKey: `${parsed.signedText}.${parsed.signature}`,
          machineId: payload.machineId,
          appliedBy: actor.userId ?? null,
          ipAddress: actor.ipAddress ?? null,
          note: payload.note ?? null,
        },
      });

      let outcome: AppliedOutcome;
      switch (payload.type) {
        case 'ACTIVATION':
          outcome = await this.insertOrUpdateOnActivation(tx, payload, used, now);
          break;
        case 'RENEWAL':
          outcome = await this.applyRenewal(tx, payload, existing!, now);
          break;
        case 'SEATS':
          outcome = await this.applySeats(tx, payload, existing!, used);
          break;
        case 'TRANSFER':
          outcome = await this.applyTransfer(tx, payload, used, existing);
          break;
        case 'COMPANY':
          outcome = await this.applyCompany(tx, existing!, used);
          break;
        default:
          throw new ForbiddenException({
            detail: 'The key type is not supported by this version.',
            code: 'LICENSE_KEY_WRONG_TYPE',
          });
      }

      // Reserve the key before committing its DB transaction. If this write
      // fails, the DB must roll back. If the commit fails after this write,
      // the key remains consumed and must be reissued; never reopen replay.
      // Do not pre-grant the term or seats: the transaction may still abort.
      this.store.update((state) => {
        state.appliedKeys = [...state.appliedKeys, payload.keyId];
      });
      return outcome;
    });

    // Remaining entitlement watermarks are advanced only after commit. A
    // failure here cannot unspend the already protected key, even if an old
    // database is later restored. It can require reconciliation/reissue.
    this.store.update((state) => {
      state.appliedKeys = [...state.appliedKeys, payload.keyId];
      state.licenseId = payload.licenseId;
      state.maxSeatsUsed = Math.max(state.maxSeatsUsed, result.seatsUsed);
      state.maxSeatLimit = Math.max(state.maxSeatLimit, result.seatLimit);
      if (result.perpetual) {
        state.perpetual = true;
        state.licenseExpiresAt = null;
      } else if (result.expiresAt) {
        const previous = state.licenseExpiresAt
          ? new Date(state.licenseExpiresAt)
          : null;
        if (!previous || result.expiresAt > previous) {
          state.licenseExpiresAt = result.expiresAt.toISOString();
        }
      }
      state.clockState = 'OK';
      state.clockSuspects = [];
      state.lastSeenAt = now.toISOString();
    });

    this.lastStatus.clear();
    await this.prisma.licenseEvent.create({
      data: {
        licenseId: payload.licenseId,
        type: payload.type,
        detail:
          `key ${payload.keyId} applied` +
          (result.expiresAt
            ? `; expires ${result.expiresAt.toISOString()}`
            : '; perpetual') +
          `; seats ${result.seatLimit}`,
      },
    });
    this.logger.log('A verified licence operation was applied.');
    return this.status({ fresh: true });
  }

  /**
   * Gives an existing key record back the vendor proof it was created from.
   *
   * Only a record that is already there for this exact key id, licence, type
   * and payload text is eligible, and only while it carries no proof. A record
   * that carries no machine at all (written before that column was filled) is
   * bound to the machine its signed payload names, which is this one.
   * Nothing is granted and nothing is spent: no row is written, no term moves
   * and no seat changes. Anything else falls through to the normal refusals, so
   * this cannot be used to replay a key that already granted something.
   */
  private async storeProofOnExistingRecord(
    payload: LicensePayload,
    parsed: ParsedLicenseKey,
  ): Promise<boolean> {
    const record = (await this.prisma.licenseKeyRecord.findUnique({
      where: { keyId: payload.keyId },
    })) as unknown as {
      keyId: string; licenseId: string; type: string;
      machineId: string | null; payloadJson: string; signedKey: string | null;
    } | null;
    // One line per refusal, without the key or its payload: a shop that pastes
    // its key and is refused again needs the server log to say which condition
    // stopped the recovery, not only the screen's refusal.
    const refuse = (why: string): boolean => {
      this.logger.warn(
        `The stored licence key was not given its proof: ${why}. Nothing changed.`,
      );
      return false;
    };
    if (!record) return refuse('no key record with this key id on this installation');
    if (record.licenseId !== payload.licenseId) return refuse('the record names another licence');
    if (record.type !== payload.type) return refuse('the record names another key type');
    if (record.machineId !== null && record.machineId !== payload.machineId) {
      return refuse('the record names another machine');
    }
    if (record.payloadJson !== parsed.payloadJson) {
      return refuse('the recorded payload text differs from the key');
    }
    if (record.signedKey) return refuse('the record already carries its proof');
    // A machine-bound key may only ever be bound to the machine it runs on. A
    // new row is checked for that further down; this path returns before it, so
    // the check is repeated here rather than skipped.
    if (payload.machineId !== this.machineId()) {
      return refuse('the key was issued for another computer');
    }
    await this.prisma.licenseKeyRecord.update({
      where: { keyId: record.keyId },
      data: {
        signedKey: `${parsed.signedText}.${parsed.signature}`,
        // A record written before the machine was stored beside it carries no
        // machine, and the proof cannot verify against a null machine. The
        // signed payload names this machine, and the check above proved it, so
        // the record is bound to it as the proof is written.
        ...(record.machineId === null ? { machineId: payload.machineId } : {}),
      },
    });
    this.logger.log(
      'A stored licence key record was given its vendor proof again; no entitlement changed.',
    );
    return true;
  }

  /**
   * Gives the proof to a licence row that has no key record at all.
   *
   * A row written by a build that stored no record beside it leaves the
   * installation blocked with nothing to verify against, and re-entering the
   * key it was activated with was refused as already used. The key pasted here
   * is signed by the vendor and names this licence, this type and this
   * machine, and the row is already the row it names - so the record it should
   * have had is written now.
   *
   * Nothing is granted: no row is created or changed, no term moves, no seat
   * changes, and nothing is spent. A record for this key id already being
   * there is not this path's business (the repair above owns it), and a row
   * that is not this machine's or not this licence's is refused before it.
   */
  private verify(rawKey: string): ParsedLicenseKey {
    if (!this.publicKeyPem) {
      throw new ServiceUnavailableException({
        detail:
          'This installation has no licence verification key, so it cannot check any key. The program was not built for issuing licences; install the public key supplied with the product.',
        code: 'LICENSE_PUBLIC_KEY_MISSING',
      });
    }
    try {
      return this.publicKeyring
        ? this.publicKeyring.verify(rawKey).parsed
        : verifyKey(rawKey, loadPublicKey(this.publicKeyPem));
    } catch (error) {
      if (error instanceof LicenseKeyError) {
        throw new ForbiddenException({
          detail: error.message,
          code: `LICENSE_KEY_${error.code}`,
        });
      }
      throw error;
    }
  }

  // ──────────────────────────────────────────────── per-type application

  private async insertOrUpdateOnActivation(
    tx: PrismaLike,
    payload: LicensePayload,
    used: number,
    now: Date,
  ): Promise<AppliedOutcome> {
    const term = payload.term!;
    const startsAt = now;
    const expiresAt = activationEnd(term, startsAt);
    const seatLimit =
      payload.seats && payload.seats.mode !== 'PRESERVE'
        ? payload.seats.value
        : 0;
    // A first activation may not set the limit below the accounts that already
    // exist: a removed account never returns its seat, so such a key would leave
    // the installation over its limit from the first minute. Nothing is written.
    if (seatLimit > 0 && seatLimit < used) {
      throw new ForbiddenException({
        detail:
          `المفتاح ده بيحدد المقاعد بعدد أقل من المستخدمين الموجودين. قلّل الحسابات المستخدمة أو اطلب مفتاحًا بعدد مقاعد أكبر. لم يتغير شيء. / This key would set the seat limit to ${seatLimit}, but ${used} account(s) ` +
          'are already in use and a removed account never returns its seat. ' +
          'Ask the supplier for a key that covers at least that many.',
        code: 'LICENSE_SEATS_BELOW_USED',
      });
    }

    await tx.licenseInstallation.create({
      data: {
        licenseId: payload.licenseId,
        machineId: payload.machineId!,
        customerRef: payload.note ?? null,
        issuedAt: new Date(payload.issuedAt),
        startsAt,
        expiresAt,
        seatLimit,
        status: 'ACTIVE',
        lastKeyId: payload.keyId,
        lastSeenAt: now,
        clockState: 'OK',
      },
    });
    // Rows written before a licence existed (the migration's backfill and any
    // account created during first-run setup) now belong to this licence.
    // Only the installation's first licence adopts them: a later company's
    // activation must not take the seats that belong to the existing company.
    if ((await this.installationCount(tx)) <= 1) {
      await tx.licenseSeatUsage.updateMany({
        where: { licenseId: null },
        data: { licenseId: payload.licenseId },
      });
    }
    return {
      expiresAt,
      seatLimit: Math.max(seatLimit, used),
      seatsUsed: Math.max(used, 0),
      perpetual: isPerpetual(expiresAt),
    };
  }

  private async applyRenewal(
    tx: PrismaLike,
    payload: LicensePayload,
    existing: LicenseRow,
    now: Date,
  ): Promise<AppliedOutcome> {
    const term = payload.term!;
    let expiresAt: Date | null;
    if (term.kind === 'PERPETUAL') {
      // An operator may turn a temporary licence permanent. It is a renewal
      // in the sense that it replaces the end date, and it is explicit.
      expiresAt = null;
    } else {
      expiresAt = renewalEnd(existing.expiresAt, term, now);
    }
    const changed = await tx.licenseInstallation.updateMany({
      where: { licenseId: existing.licenseId, machineId: existing.machineId,
        status: { in: ['ACTIVE', 'SUSPENDED'] } },
      data: {
        expiresAt,
        status: 'ACTIVE',
        lastKeyId: payload.keyId,
        lastSeenAt: now,
        clockState: 'OK',
        clockNote: null,
      },
    });
    if (changed.count !== 1) throw invalidLicenseStatus();
    return {
      expiresAt,
      seatLimit: existing.seatLimit,
      seatsUsed: await this.seatsUsedInTx(tx, existing.seatLimit),
      perpetual: isPerpetual(expiresAt),
    };
  }

  /// A company key changes no term and no seats. Its effect is the key record itself (one more
  /// company slot, counted by setup) and the installation switch that lets a second company exist.
  private async applyCompany(tx: PrismaLike, existing: LicenseRow, used: number): Promise<AppliedOutcome> {
    await tx.$executeRawUnsafe(
      `INSERT INTO installation_flags (key, enabled, "updatedAt") VALUES ('multi_company', true, now())
       ON CONFLICT (key) DO UPDATE SET enabled = true, "updatedAt" = now()`,
    );
    return {
      expiresAt: existing.expiresAt,
      seatLimit: existing.seatLimit,
      seatsUsed: used,
      perpetual: isPerpetual(existing.expiresAt),
    };
  }

  private async applySeats(
    tx: PrismaLike,
    payload: LicensePayload,
    existing: LicenseRow,
    used: number,
  ): Promise<AppliedOutcome> {
    const grant = payload.seats!;
    const limit =
      grant.mode === 'INCREASE'
        ? existing.seatLimit + grant.value
        : grant.value;
    if (limit < used) {
      throw new ForbiddenException({
        detail:
          `المفتاح ده بيحدد المقاعد بعدد أقل من المستخدمين الموجودين. قلّل الحسابات المستخدمة أو اطلب مفتاحًا بعدد مقاعد أكبر. لم يتغير شيء. / This key would set the seat limit to ${limit}, but ${used} account(s) ` +
          'are already in use and a removed account never returns its seat. ' +
          'Ask the supplier for a key that covers at least that many.',
        code: 'LICENSE_SEATS_BELOW_USED',
      });
    }
    const changed = await tx.licenseInstallation.updateMany({
      where: { licenseId: existing.licenseId, machineId: existing.machineId,
        status: { in: ['ACTIVE', 'SUSPENDED'] } },
      data: {
        seatLimit: limit,
        lastKeyId: payload.keyId,
        lastSeenAt: this.clock(),
      },
    });
    if (changed.count !== 1) throw invalidLicenseStatus();
    return {
      expiresAt: existing.expiresAt,
      seatLimit: limit,
      seatsUsed: used,
      perpetual: isPerpetual(existing.expiresAt),
    };
  }

  private async applyTransfer(
    tx: PrismaLike,
    payload: LicensePayload,
    used: number,
    existing: LicenseRow | null,
  ): Promise<AppliedOutcome> {
    const state = payload.state!;
    if (state.seatLimit < used) {
      throw new ForbiddenException({
        detail:
          `الترخيص المنقول مسجّل بعدد مقاعد أقل من المستخدمين على التركيب ده. راجع المقاعد قبل النقل. لم يتغير شيء. / The licence being moved records ${state.seatLimit} seat(s), but this ` +
          `installation already holds ${used} account(s). Ask the supplier for a ` +
          'seat key for the new machine before transferring.',
        code: 'LICENSE_SEATS_BELOW_USED',
      });
    }
    const expiresAt = state.expiresAt ? new Date(state.expiresAt) : null;
    const data = {
      machineId: payload.machineId!,
      issuedAt: new Date(state.issuedAt),
      startsAt: new Date(state.startsAt),
      expiresAt,
      seatLimit: state.seatLimit,
      status: 'ACTIVE',
      lastKeyId: payload.keyId,
      lastSeenAt: this.clock(),
      clockState: 'OK',
      clockNote: null,
    };
    if (existing) {
      const changed = await tx.licenseInstallation.updateMany({
        where: { licenseId: existing.licenseId, machineId: existing.machineId,
          status: { in: ['ACTIVE', 'SUSPENDED'] } },
        data,
      });
      if (changed.count !== 1) throw invalidLicenseStatus();
    } else {
      // A concurrent install with the same licence id fails the unique insert,
      // rather than an upsert replacing a row that could have been revoked.
      await tx.licenseInstallation.create({ data: { licenseId: payload.licenseId, ...data } });
    }
    await tx.licenseSeatUsage.updateMany({
      where: { licenseId: null },
      data: { licenseId: payload.licenseId },
    });
    // The new machine may not have had every account the old one had at the
    // moment of transfer (for instance when the backup is still coming). The
    // generator's count is authoritative; make up the difference with a
    // marker row so the customer cannot create those seats again.
    const local = await tx.licenseSeatUsage.count();
    if (state.seatsUsed > local) {
      for (let index = local; index < state.seatsUsed; index += 1) {
        await tx.licenseSeatUsage.create({
          data: {
            licenseId: payload.licenseId,
            username: `(transferred ${index + 1})`,
            reason: 'TRANSFER_WATERMARK',
          },
        });
      }
    }
    return {
      expiresAt,
      seatLimit: state.seatLimit,
      seatsUsed: Math.max(local, state.seatsUsed),
      perpetual: isPerpetual(expiresAt),
    };
  }

  // ──────────────────────────────────────────────────────────────── seats

  /**
   * Reserves one seat inside the caller's transaction.
   *
   * The advisory lock is what makes concurrent creations safe: two requests
   * that arrive together are serialised on this key, so the second one counts
   * the first one's row and is refused when the limit is reached. A unique
   * idempotency key makes a retried request a no-op rather than a second seat.
   */
  async reserveSeat(
    tx: PrismaLike,
    input: ReserveSeatInput,
  ): Promise<{ reserved: boolean; alreadyApplied: boolean; used: number; limit: number }> {
    await this.ensureReady();
    // `pg_advisory_xact_lock` returns void, which the query API cannot
    // deserialize; `$executeRawUnsafe` runs the same statement and reports the
    // row count, which is all this needs. The lock is held until the caller's
    // transaction ends.
    // One lock per licence when the caller names one, so two companies never
    // wait on each other; the single installation lock otherwise.
    if (input.licenseId && !/^[A-Za-z0-9_.-]{1,128}$/.test(input.licenseId)) {
      throw new BadRequestException({ code: 'LICENCE_ID_INVALID', message: 'The licence identifier is not valid.' });
    }
    const lockName = input.licenseId ? `kayan.license.seats.${input.licenseId}` : 'kayan.license.seats';
    await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext('${lockName}'))`);

    const row = input.licenseId
      ? await tx.licenseInstallation.findFirst({ where: { licenseId: input.licenseId } })
      : input.companyId
        ? await this.licenseRowForCompany(tx, input.companyId)
        : await this.licenseRowIn(tx);
    if ((input.licenseId || (input.companyId && (await this.installationCount(tx)) > 0)) && !row) {
      throw new ForbiddenException({
        detail: 'No licence is recorded for this company.',
        code: 'LICENSE_NOT_FOUND_FOR_COMPANY',
      });
    }
    const scope = await this.seatScope(tx, row);
    // The protected state still names one licence (the installation's first).
    // A seat for another company's own licence is checked against its signed
    // database row (created only from a verified key), not against that name,
    // until the protected state itself becomes per-company.
    if (!(await this.isOtherCompanyLicence(tx, row))) this.assertLicenseIdentity(row?.licenseId);
    if (this.isEnforced() && row && row.machineId !== this.machineId()) {
      throw new ForbiddenException({
        detail: 'المفتاح ده لجهاز تاني. احفظ البيانات واطلب نقل ترخيص معتمد من المورّد. لم يتغير شيء. / This licence belongs to a different computer. Preserve the data and request an authorised transfer.',
        code: 'LICENSE_KEY_WRONG_MACHINE',
      });
    }

    if (input.idempotencyKey) {
      const prior = await tx.licenseSeatUsage.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      if (prior) {
        return {
          reserved: false,
          alreadyApplied: true,
          used: await tx.licenseSeatUsage.count(scope.where ? { where: scope.where } : undefined),
          limit: row?.seatLimit ?? 0,
        };
      }
    }

    const limit = row?.seatLimit ?? 0;
    let used = await tx.licenseSeatUsage.count(scope.where ? { where: scope.where } : undefined);

    // A restored backup can leave the database behind the file watermark.
    // The difference is written back as marker rows so every later count sees
    // the same number, and no seat is quietly handed back.
    // The file watermark is the single licence's. With several licences it
    // would inflate every company, so it applies only on the one-licence path;
    // per-licence watermarks come with the per-company state.
    const watermark = scope.multi ? 0 : this.store.current.maxSeatsUsed;
    if (watermark > used) {
      for (let index = used; index < watermark; index += 1) {
        await tx.licenseSeatUsage.create({
          data: {
            licenseId: row?.licenseId ?? null,
            username: `(restored ${index + 1})`,
            reason: 'RESTORE_WATERMARK',
          },
        });
      }
      used = watermark;
    }

    if (limit > 0 && used >= limit) {
      throw new ForbiddenException({
        detail:
          `الترخيص ده بيسمح بعدد حسابات أقل من المستخدمين الحاليين. عطّل أو احذف حسابًا قبل الترقية. لم يتغير شيء. / This licence allows ${limit} user account(s) and all of them are in use. ` +
          'Deleting or deactivating an account does not return its seat. Ask the ' +
          'supplier for a seat-increase key, then apply it on the licence screen.',
        code: 'LICENSE_SEATS_EXHAUSTED',
        license: { limit, used, available: 0 },
      });
    }

    await tx.licenseSeatUsage.create({
      data: {
        licenseId: row?.licenseId ?? null,
        companyId: input.companyId ?? null,
        userId: input.userId,
        username: input.username,
        reason: input.reason,
        idempotencyKey: input.idempotencyKey ?? null,
      },
    });

    // Persist before the transaction commits. A later database rollback can
    // overcount, but never grants a seat. If the file cannot be written while
    // enforcing, throw so the database transaction rolls back too.
    try {
      if (!scope.multi) this.store.update((state) => {
        state.maxSeatsUsed = Math.max(state.maxSeatsUsed, used + 1);
        state.maxSeatLimit = Math.max(state.maxSeatLimit, limit);
      });
    } catch {
      this.logger.error('The licence seat watermark could not be updated.');
      if (this.isEnforced()) {
        throw new ServiceUnavailableException({
          code: 'LICENSE_STATE_WRITE_FAILED',
          detail: 'The protected licence state could not be saved. The account was not created; preserve the data and contact support.',
        });
      }
    }
    this.lastStatus.clear();
    return { reserved: true, alreadyApplied: false, used: used + 1, limit };
  }

  /** How many licences this installation holds. Fakes without the call count as one. */
  private async installationCount(db: unknown): Promise<number> {
    const model = (db as { licenseInstallation?: { count?: () => Promise<number> } }).licenseInstallation;
    return typeof model?.count === 'function' ? model.count() : 1;
  }

  /**
   * Which seat rows belong to [row]. With one licence (today) every row counts,
   * exactly as before. With several, a licence counts only its own rows, and
   * the unowned legacy rows (no licence id) belong to the oldest licence only.
   */
  private async seatScope(
    db: unknown,
    row: LicenseRow | null,
  ): Promise<{ multi: boolean; where?: Record<string, unknown> }> {
    if (!row || (await this.installationCount(db)) <= 1) return { multi: false };
    const oldest = await (db as PrismaLike).licenseInstallation.findFirst({ orderBy: { createdAt: 'asc' } });
    const legacy = oldest?.licenseId === row.licenseId;
    return {
      multi: true,
      where: legacy ? { OR: [{ licenseId: row.licenseId }, { licenseId: null }] } : { licenseId: row.licenseId },
    };
  }

  private async isOtherCompanyLicence(db: unknown, row: LicenseRow | null): Promise<boolean> {
    const r = row as (LicenseRow & { companyId?: string | null }) | null;
    if (!r || !r.companyId || (await this.installationCount(db)) <= 1) return false;
    const oldest = await (db as PrismaLike).licenseInstallation.findFirst({ orderBy: { createdAt: 'asc' } });
    return oldest?.licenseId !== r.licenseId;
  }

  /** Seats used by one licence (its own rows only when the installation holds several). */
  async seatsUsedForLicense(licenseId: string): Promise<number> {
    const row = await this.prisma.licenseInstallation.findFirst({ where: { licenseId } });
    const scope = await this.seatScope(this.prisma, row as LicenseRow | null);
    return this.prisma.licenseSeatUsage.count(scope.where ? { where: scope.where } : undefined);
  }

  private async seatsUsedInTx(tx: PrismaLike, _limit: number): Promise<number> {
    const count = await tx.licenseSeatUsage.count();
    return Math.max(count, this.store.current.maxSeatsUsed);
  }

  async usedSeats(): Promise<number> {
    const count = await this.prisma.licenseSeatUsage.count();
    return Math.max(count, this.store.current.maxSeatsUsed);
  }

  // ─────────────────────────────────────────────────────────── clock & restore

  /**
   * Compares the wall clock with the highest moment this installation was
   * last seen at, and with the newest licence event in the database.
   *
   * A clock a few minutes behind is a drifting CMOS battery. A clock days
   * behind, seen more than once, is someone moving the date back to get past
   * an expiry - and a restored database whose newest event is in the future
   * is the same thing done by restore.
   */
  async runClockCheck(force: boolean): Promise<void> {
    const now = this.clock();
    const elapsed = now.getTime() - this.lastClockCheck;
    // A negative elapsed time means the clock moved backwards since the last
    // check: that is exactly the moment to check, not a reason to wait.
    if (!force && elapsed >= 0 && elapsed < CLOCK_CHECK_INTERVAL_MS) {
      return;
    }
    this.lastClockCheck = now.getTime();

    const store = this.store.current;
    const dbRow = await this.licenseRow();
    this.assertLicenseIdentity(dbRow?.licenseId);
    // Never update the copied licence or its clock state on the wrong machine.
    if (dbRow && (dbRow.machineId !== this.machineId() ||
        !mutableLicenseStatus(dbRow.status))) return;
    const lastSeenCandidates: Date[] = [];
    if (store.lastSeenAt) lastSeenCandidates.push(new Date(store.lastSeenAt));
    if (dbRow?.lastSeenAt) lastSeenCandidates.push(dbRow.lastSeenAt);

    // Rows that came in with a restored company file carry the clock of the
    // machine that made the file. They are not evidence about this machine, so
    // anything at or before the restore baseline is ignored.
    const baseline = store.dataClockBaselineAt
      ? new Date(store.dataClockBaselineAt).getTime()
      : 0;
    const dataCandidates: Date[] = [];
    const newestEvent = await this.prisma.licenseEvent.findFirst({
      orderBy: { occurredAt: 'desc' },
      select: { occurredAt: true },
    });
    if (newestEvent?.occurredAt) dataCandidates.push(newestEvent.occurredAt);

    const newestUser = await this.prisma.user.findFirst({
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (newestUser?.createdAt) dataCandidates.push(newestUser.createdAt);
    const ownLastSeen = lastSeenCandidates.reduce<Date | null>(
      (latest, candidate) =>
        !latest || candidate.getTime() > latest.getTime() ? candidate : latest,
      null,
    );
    for (const c of dataCandidates) {
      if (c.getTime() > baseline) lastSeenCandidates.push(c);
    }

    const lastSeen = lastSeenCandidates.reduce<Date | null>(
      (latest, candidate) =>
        !latest || candidate.getTime() > latest.getTime() ? candidate : latest,
      null,
    );

    if (!lastSeen) {
      this.advance(now);
      return;
    }

    const rollback = lastSeen.getTime() - now.getTime();
    if (rollback < CLOCK_WARN_MS) {
      this.advance(now);
      return;
    }

    const suspects = [
      ...store.clockSuspects.filter(
        (at) => now.getTime() - new Date(at).getTime() < CLOCK_SUSPECT_WINDOW_MS,
      ),
      now.toISOString(),
    ];
    const known = store.clockState === 'TAMPERED';
    const major = rollback >= CLOCK_MAJOR_MS;
    const repeated = suspects.length >= CLOCK_SUSPECT_LIMIT;
    const tampered = known || major || repeated;

    const note =
      `The system date (${now.toISOString()}) is ${Math.round(
        rollback / 3_600_000,
      )} hour(s) earlier than the last time this program was seen running ` +
      `(${lastSeen.toISOString()}).`;

    this.store.update((state) => {
      state.clockSuspects = suspects;
      state.clockState = tampered ? 'TAMPERED' : 'WARNING';
      // Keep the watermark to what this machine itself observed; a data row
      // must never move it into the future.
      if (ownLastSeen) state.lastSeenAt = ownLastSeen.toISOString();
    });

    if (tampered) {
      if (dbRow && dbRow.status !== 'SUSPENDED') {
        await this.prisma.licenseInstallation.updateMany({
          where: { licenseId: dbRow.licenseId, machineId: dbRow.machineId, status: 'ACTIVE' },
          data: { status: 'SUSPENDED', clockState: 'TAMPERED', clockNote: note },
        });
      }
      await this.prisma.licenseEvent.create({
        data: {
          licenseId: dbRow?.licenseId ?? store.licenseId,
          type: 'CLOCK_TAMPERED',
          detail: note,
        },
      });
      this.logger.error(`Clock check: ${note} The licence is suspended.`);
    } else {
      if (dbRow && dbRow.clockState !== 'WARNING') {
        await this.prisma.licenseInstallation.update({
          where: { licenseId: dbRow.licenseId },
          data: { clockState: 'WARNING', clockNote: note },
        });
      }
      await this.prisma.licenseEvent.create({
        data: {
          licenseId: dbRow?.licenseId ?? store.licenseId,
          type: 'CLOCK_WARNING',
          detail: note,
        },
      });
      this.logger.warn(`Clock check: ${note}`);
    }
    this.lastStatus.clear();
  }

  /**
   * Called after a company file is restored. Rows that came with the file are
   * stamped by the machine that made it, which may be ahead of this one. Record
   * their newest timestamp so they are not read as a rolled-back clock.
   */
  async acceptRestoredDataClock(): Promise<void> {
    if (!this.ensureReadyUnlessBootstrapping()) return;
    const times: number[] = [];
    const ev = await this.prisma.licenseEvent.findFirst({
      orderBy: { occurredAt: 'desc' }, select: { occurredAt: true },
    });
    if (ev?.occurredAt) times.push(ev.occurredAt.getTime());
    const us = await this.prisma.user.findFirst({
      orderBy: { createdAt: 'desc' }, select: { createdAt: true },
    });
    if (us?.createdAt) times.push(us.createdAt.getTime());
    const prev = this.store.current.dataClockBaselineAt;
    if (prev) times.push(new Date(prev).getTime());
    if (!times.length) return;
    const next = new Date(Math.max(...times)).toISOString();
    if (next === prev) return;
    this.store.update((state) => {
      state.dataClockBaselineAt = next;
    });
    this.lastClockCheck = 0;
  }

  private advance(now: Date): void {
    const store = this.store.current;
    if (!store.lastSeenAt || now.getTime() > new Date(store.lastSeenAt).getTime()) {
      this.store.update((state) => {
        state.lastSeenAt = now.toISOString();
        if (state.clockState === 'WARNING') {
          state.clockState = 'OK';
          state.clockSuspects = [];
        }
      });
    }
  }

  /**
   * Called at startup and after every restore.
   *
   * Repairs the database from the watermarks when the database is behind:
   * a restored backup is older than the licence it carries, and the customer
   * must not be able to re-spend seats or lose a term they were granted.
   */
  async reconcile(): Promise<void> {
    if (!this.ensureReadyUnlessBootstrapping()) return;
    const row = await this.licenseRow();
    this.assertLicenseIdentity(row?.licenseId);
    // Do not import foreign entitlements or spent-key state from a copied DB.
    if (row && (row.machineId !== this.machineId() ||
        !mutableLicenseStatus(row.status))) return;
    const store = this.store.current;
    const used = await this.prisma.licenseSeatUsage.count();
    // Older versions discarded keys after 500 entries. Recover any still
    // present in the current database into the independent protected ledger
    // before a later database rollback can make them replayable again.
    const knownKeys = await this.prisma.licenseKeyRecord.findMany({ select: { keyId: true } });

    // Compare the exact installation snapshot before applying watermarks:
    // the asynchronous reads above may overlap a revoke, transfer or renewal.
    this.assertLicenseIdentity(row?.licenseId);
    if (row) {
      const data: { expiresAt?: Date | null; seatLimit?: number } = {};
      if (store.perpetual && row.expiresAt !== null) {
        data.expiresAt = null;
      } else if (row.expiresAt && store.licenseExpiresAt &&
          new Date(store.licenseExpiresAt).getTime() > row.expiresAt.getTime()) {
        data.expiresAt = new Date(store.licenseExpiresAt);
      }
      if (store.maxSeatLimit > row.seatLimit) data.seatLimit = store.maxSeatLimit;

      const changed = Object.keys(data).length > 0;
      // Even when no watermark needs reapplication, verify the snapshot before
      // importing key and seat data. Writing the same limit obtains the same
      // atomic compare-and-set check without changing an entitlement.
      if (!changed) data.seatLimit = row.seatLimit;
      await this.prisma.$transaction(async (tx) => {
        const result = await tx.licenseInstallation.updateMany({
          where: {
            licenseId: row.licenseId,
            machineId: row.machineId,
            status: row.status,
            expiresAt: row.expiresAt,
            seatLimit: row.seatLimit,
          },
          data,
        });
        if (result.count !== 1) {
          throw new ForbiddenException({
            detail: 'الترخيص اتغير أثناء المطابقة. راجع حالته الحالية وجرّب تاني. / The licence changed during reconciliation. Check its current state and retry.',
            code: 'LICENSE_RECONCILE_STALE',
          });
        }
        if (changed) {
          await tx.licenseEvent.create({
            data: {
              licenseId: row.licenseId,
              type: 'RESTORED_FROM_WATERMARK',
              detail: 'The database was behind the licence watermarks (a restored copy or a reset); the term and seat limit were restored from the protected state file.',
            },
          });
        }
      });
      if (changed) this.lastStatus.clear();
    }

    // File and database writes are not a distributed transaction. Import only
    // after a guarded database write succeeds; this does not claim to solve
    // cross-process file races or crash recovery.
    this.assertLicenseIdentity(row?.licenseId);
    this.store.update((state) => {
      state.appliedKeys = [...state.appliedKeys, ...knownKeys.map((key) => key.keyId)];
      state.maxSeatsUsed = Math.max(state.maxSeatsUsed, used);
      if (row) {
        state.maxSeatLimit = Math.max(state.maxSeatLimit, row.seatLimit);
        state.licenseId = row.licenseId;
        if (row.expiresAt) {
          const previous = state.licenseExpiresAt ? new Date(state.licenseExpiresAt) : null;
          if (!previous || row.expiresAt.getTime() > previous.getTime()) {
            state.licenseExpiresAt = row.expiresAt.toISOString();
          }
        } else {
          state.perpetual = true;
        }
      }
    });
  }

  /**
   * Called from bootstrap(), before `ready` resolves - so it must not wait on
   * `ready`, and must do nothing at all if the store never opened. Returns
   * false in that case so the caller skips its work instead of dereferencing
   * a store that does not exist.
   */
  private ensureReadyUnlessBootstrapping(): boolean {
    return Boolean(this.store);
  }

  /** Lets an administrator who has fixed the clock clear a suspension. */
  async confirmClock(actor: LicenseActor): Promise<LicenseStatus> {
    await this.ensureReady();
    await this.assertVerificationKey();
    const row = await this.licenseRow();
    this.assertLicenseIdentity(row?.licenseId);
    if (!row) {
      throw new ForbiddenException({
        detail: 'There is no licence on this computer.',
        code: 'LICENSE_NOT_INSTALLED',
      });
    }
    if (row.machineId !== this.machineId()) {
      throw new ForbiddenException({
        detail: 'المفتاح ده لجهاز تاني. احفظ البيانات واطلب نقل ترخيص معتمد من المورّد. لم يتغير شيء. / This licence belongs to a different computer. Preserve the data and request an authorised transfer.',
        code: 'LICENSE_KEY_WRONG_MACHINE',
      });
    }
    if (!mutableLicenseStatus(row.status)) throw invalidLicenseStatus();
    const now = this.clock();
    const store = this.store.current;
    const lastSeen = store.lastSeenAt ? new Date(store.lastSeenAt) : null;
    if (lastSeen && now.getTime() < lastSeen.getTime() - CLOCK_WARN_MS) {
      throw new ForbiddenException({
        detail:
          'تاريخ النظام لسه قبل آخر تشغيل مسجل. صحّح تاريخ ووقت الجهاز ثم جرّب تاني. / The system date is still earlier than the last recorded run. Correct the date and time of this computer first, then confirm again.',
        code: 'LICENSE_CLOCK_STILL_BEHIND',
      });
    }
    const changed = await this.prisma.licenseInstallation.updateMany({
      where: { licenseId: row.licenseId, machineId: row.machineId,
        status: { in: ['ACTIVE', 'SUSPENDED'] } },
      data: { status: 'ACTIVE', clockState: 'OK', clockNote: null },
    });
    if (changed.count !== 1) throw invalidLicenseStatus();
    this.store.update((state) => {
      state.clockState = 'OK';
      state.clockSuspects = [];
      state.lastSeenAt = now.toISOString();
    });
    await this.prisma.licenseEvent.create({
      data: {
        licenseId: row.licenseId,
        type: 'CLOCK_CONFIRMED',
        detail: `clock confirmed at ${now.toISOString()} by ${
          actor.userId ?? 'an administrator'
        }`,
      },
    });
    this.lastStatus.clear();
    return this.status({ fresh: true });
  }

  /// The same history, for the licence report tool.
  ///
  /// The tool runs on the shop's own machine, without a login, and its job is to
  /// say what happened to this licence and when - the state alone does not
  /// explain "the licence stopped working". So this returns the event types,
  /// their times and the operator's own note, and nothing else: no keys, no
  /// payloads, no account details.
  async history(limit = 50): Promise<
    Array<{ type: string; detail: string | null; occurredAt: string }>
  > {
    return this.events(limit);
  }

  async events(limit = 50): Promise<
    Array<{ type: string; detail: string | null; occurredAt: string }>
  > {
    const rows = await this.prisma.licenseEvent.findMany({
      orderBy: { occurredAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 200),
    });
    return rows.map((row) => ({
      type: row.type,
      detail: row.detail,
      occurredAt: row.occurredAt.toISOString(),
    }));
  }

  // ──────────────────────────────────────────────────────────────── helpers

  /** True when the licence is enforced. */
  isEnforced(): boolean {
    return this.enforcement === 'enforce';
  }

  /// The licence a company holds of its own, or the installation's one when the
  /// company has none yet (an installation licensed as a whole).
  private async licenseRowOfCompany(companyId: string): Promise<LicenseRow | null> {
    const own = await this.prisma.licenseInstallation.findFirst({
      where: { companyId },
      orderBy: { createdAt: 'asc' },
    });
    return own ?? (await this.licenseRow());
  }

  private async licenseRow(): Promise<LicenseRow | null> {
    const row = await this.prisma.licenseInstallation.findFirst({
      orderBy: { createdAt: 'asc' },
    });
    return row ?? null;
  }

  /**
   * The licence of one company. A company that has none yet takes the one
   * licence no company has used (the first activation binds to the first
   * company that needs it, once). If every licence already belongs to another
   * company the answer is "none": a seat is never drawn from a neighbour's
   * licence, and the caller refuses.
   */
  private async licenseRowForCompany(tx: PrismaLike, companyId: string): Promise<LicenseRow | null> {
    const own = await tx.licenseInstallation.findFirst({ where: { companyId } });
    if (own) return own;
    const unlinked = await tx.licenseInstallation.findFirst({ where: { companyId: null }, orderBy: { createdAt: 'asc' } });
    if (!unlinked) return null;
    const bound = await tx.licenseInstallation.updateMany({ where: { id: unlinked.id, companyId: null }, data: { companyId } });
    return bound.count === 1 ? { ...unlinked, companyId } : null;
  }

  private async licenseRowIn(tx: PrismaLike): Promise<LicenseRow | null> {
    const row = await tx.licenseInstallation.findFirst({
      orderBy: { createdAt: 'asc' },
    });
    return row ?? null;
  }
}

type LicenseRow = {
  id?: string;
  companyId?: string | null;
  licenseId: string;
  machineId: string;
  seatLimit: number;
  expiresAt: Date | null;
  issuedAt: Date;
  startsAt: Date;
  status: string;
  clockState: string;
  clockNote: string | null;
  lastSeenAt: Date | null;
};

type AppliedOutcome = {
  expiresAt: Date | null;
  seatLimit: number;
  seatsUsed: number;
  perpetual: boolean;
};

/** The subset of Prisma's transaction client this service uses. */
export type PrismaLike = {
  $executeRawUnsafe(query: string): Promise<number>;
  licenseInstallation: {
    count?(): Promise<number>;
    create(args: unknown): Promise<unknown>;
    update(args: unknown): Promise<unknown>;
    updateMany(args: unknown): Promise<{ count: number }>;
    findFirst(args: unknown): Promise<LicenseRow | null>;
  };
  licenseKeyRecord: {
    create(args: unknown): Promise<unknown>;
    findUnique(args: unknown): Promise<unknown>;
  };
  licenseSeatUsage: {
    create(args: unknown): Promise<unknown>;
    count(args?: unknown): Promise<number>;
    findUnique(args: unknown): Promise<unknown>;
    updateMany(args: unknown): Promise<unknown>;
  };
  licenseEvent: { create(args: unknown): Promise<unknown> };
};

/**
 * How far past the signed bound a row may sit. A renewal writes the row and then the
 * watermark, so a write that fails leaves the watermark behind by seconds; forty days is
 * generous for that, and still far short of extending a licence.
 */
const PROOF_GRACE_MS = 40 * 24 * 60 * 60 * 1000;

/**
 * The furthest expiry a signed payload can justify, from the payload alone:
 *
 *  - a transfer states the licence's whole state, expiry included;
 *  - an activation states a term, counted from the payload's own `issuedAt` - never from
 *    the row's dates, which are the editable part;
 *  - a renewal or a seat key states no landing date (it moves the expiry forward), so it
 *    bounds nothing here and the protected watermark covers it instead.
 */
function signedTermBound(payload: any): number | null {
  // An in-place upgrade states the licence it attests rather than a term: the
  // issuer wrote the end date itself, so that date is the bound.
  if (payload?.kind === 'MAINTENANCE') {
    const licence = payload?.licence;
    if (!licence) return null;
    if (licence.perpetual) return Infinity;
    const at = Date.parse(String(licence.expiresAt));
    return Number.isFinite(at) ? at : null;
  }
  const state = payload?.state;
  if (state && Object.prototype.hasOwnProperty.call(state, 'expiresAt')) {
    if (state.expiresAt === null) return Infinity;
    const at = Date.parse(String(state.expiresAt));
    return Number.isFinite(at) ? at : null;
  }
  const term = payload?.term;
  if (!term) return null;
  if (term.kind === 'PERPETUAL') return Infinity;
  const issued = Date.parse(String(payload?.issuedAt ?? ''));
  if (!Number.isFinite(issued)) return null;
  const end = activationEnd(term as any, new Date(issued));
  return end === null ? Infinity : end.getTime();
}

function describeType(type: LicensePayload['type']): string {
  switch (type) {
    case 'ACTIVATION':
      return 'new activation';
    case 'RENEWAL':
      return 'renewal';
    case 'SEATS':
      return 'seat increase';
    case 'TRANSFER':
      return 'licence transfer';
    case 'COMPANY':
      return 'additional company';
  }
}

/**
 * The licence folder Setup creates on a Windows installation, or null when
 * this copy was never installed.
 *
 * `C:\ProgramData` is spelled out first rather than read from the environment:
 * the environment belongs to whoever launched the program, and this is the one
 * path in the product that must not be redirectable by the person using it.
 * The folder is created with write access for Administrators and the
 * PostgreSQL service account only, so an ordinary user cannot replace the
 * public key or rewrite the recorded enforcement. The environment is consulted
 * only when the standard folder is absent, which keeps installations on a
 * computer whose Windows drive is not C: working.
 */
export function installedLicenceDirectory(): string | null {
  if (platform() !== 'win32') return null;
  const candidates: string[] = ['C:\\ProgramData\\KAYAN-ERP\\license'];
  if (process.env.ProgramData) {
    candidates.push(join(process.env.ProgramData, 'KAYAN-ERP', 'license'));
  }
  for (const candidate of candidates) {
    // The folder alone proves nothing: any run of the program creates it for
    // its state file. It is the installer's two files that say this copy is
    // meant to require a licence - the operator's public key, and the marker
    // that records enforcement was switched on. Both are written by Setup
    // into a folder only Administrators can change.
    if (
      existsSync(join(candidate, 'public-key.pem')) ||
      existsSync(join(candidate, 'enforcement.required'))
    ) {
      return candidate;
    }
  }
  return null;
}

/** The text of a file, or null when it is absent or unreadable. */
function readTextIfPresent(path: string): string | null {
  try {
    if (!existsSync(path)) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** Where the protected state lives when nothing says otherwise. */
export function defaultStateDirectory(): string {
  if (process.env.ProgramData) {
    return join(process.env.ProgramData, 'KAYAN-ERP', 'license');
  }
  const home = process.env.USERPROFILE ?? process.env.HOME ?? '.';
  return join(home, '.kayan', 'license');
}

function readBackendVersion(): string {
  // One level from src/, one more from dist/src/.
  for (const relative of ['../../../package.json', '../../../../package.json']) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const pkg = require(relative) as { version?: string };
      if (pkg?.version) return pkg.version;
    } catch {
      // Try the next layout.
    }
  }
  return '0.0.0';
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function base32(buffer: Buffer, length: number): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5 && output.length < length) {
      output += CROCKFORD[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    if (output.length >= length) break;
  }
  return output;
}

/**
 * A machine id the operator can ask for over the phone: stable across
 * restarts, hostname changes and network changes on Windows (it is built from
 * the registry's MachineGuid), and short enough to read aloud.
 *
 * It is derived, not stored, so it needs no file and cannot drift between the
 * service and the desktop shell. Reinstalling Windows changes the MachineGuid;
 * that is a new machine id and needs a transfer key, by design.
 */
export function machineFingerprint(): string {
  const parts: string[] = [platform(), arch()];
  const guid = windowsMachineGuid();
  if (guid) {
    parts.push(`guid:${guid}`);
  } else {
    parts.push(`host:${hostname()}`);
    const mac = firstMacAddress();
    if (mac) parts.push(`mac:${mac}`);
  }
  const digest = createHash('sha256').update(parts.join('|')).digest();
  const body = base32(digest, 20);
  return `KM-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}-${body.slice(
    12,
    16,
  )}-${body.slice(16, 20)}`;
}

function windowsMachineGuid(): string | null {
  if (platform() !== 'win32') return null;
  try {
    const output = execFileSync(
      'reg',
      [
        'query',
        'HKLM\\SOFTWARE\\Microsoft\\Cryptography',
        '/v',
        'MachineGuid',
      ],
      { encoding: 'utf8', timeout: 3_000, windowsHide: true },
    );
    const match = /MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]{16,})/.exec(output);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function firstMacAddress(): string | null {
  const interfaces = networkInterfaces();
  const names = Object.keys(interfaces).sort();
  for (const name of names) {
    for (const entry of interfaces[name] ?? []) {
      if (entry.internal) continue;
      if (!entry.mac || entry.mac === '00:00:00:00:00:00') continue;
      return entry.mac.toLowerCase();
    }
  }
  return null;
}
