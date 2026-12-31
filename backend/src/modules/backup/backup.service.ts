import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  NotFoundException,
} from '@nestjs/common';
import { basename, extname, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, unlink } from 'node:fs/promises';
import { backupDirectory } from './system/pg-support';
import { acquireRestoreLock } from './system/restore-lock';
import { assertRestoreAuthority } from './system/restore-authority';
import { RestoreJournalStore, isUnfinished } from './system/restore-journal';

import { PeriodStatus, Prisma } from '@prisma/client';

import {
  AuditPurgeRequest,
  AuditPurgeService,
} from '../../common/audit/audit-purge.service';
import { AuditService } from '../../common/audit/audit.service';
import { LicensingService } from '../licensing/licensing.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { MaintenanceService } from '../../common/maintenance/maintenance';
import type { EditionMode } from '../../common/settings/edition-mode';
import { keepRestoreActor, reconcileRestoredAccess } from './restore-access';
import { addMissingCatalogueRoles } from '../admin/role-catalogue.company';
import { eightDigitViolationDetail } from '../accounting/account-code-scheme';
import { countRawRows, deleteRawRows, discoverRawPlan, insertRawRows, readRawRows, type RawPlanResult } from './backup-raw-tables';
import { addonVersionRefusalMessage, olderInstalledAddons } from './backup-addon-version';
import {
  LEGACY_LOGO_MIME,
  LOGO_MAX_BYTES,
  logoDimensions,
  uploadsDir,
  validateLogo,
} from '../company/company.service';

/// The file format. Kept as a constant so a backup taken today can still be
/// recognised by a later version of the program.
export const BACKUP_FORMAT = 'kayan-backup';
export const BACKUP_VERSION = 1;

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  version: number;
  createdAt: string;
  /// The build that wrote the file, when it knows it. A company file carries
  /// the permission catalogue of the build that produced it, so a restore on a
  /// different build must be able to see the mismatch instead of discovering
  /// it as missing grants afterwards.
  generatedFromCommit?: string | null;
  companyId: string;
  companyCode: string;
  companyName: string;
  /// Portable profile fields. The installation-specific company code/ID are
  /// deliberately not restored; they identify the target company, not its
  /// display profile. Older version-1 files may omit this payload.
  companyProfile?: {
    nameEn: string;
    nameAr: string;
    taxId: string | null;
    commercialRegistration: string | null;
    addressEn: string | null;
    addressAr: string | null;
    phone: string | null;
    email: string | null;
    address: string | null;
    currency: string;
    timezone: string;
    logoBase64: string | null;
    logoMime: string | null;
    /// How account codes are written in this company. Older files omit it.
    accountCodeScheme?: 'LEGACY' | 'EIGHT_DIGIT';
  };
  counts: Record<string, number>;
  tables: Record<string, Array<Record<string, unknown>>>;
  /// Tables made by hand-written SQL migrations (cheques, instalments, HR,
  /// payroll, contracts, serial numbers, ...). Older files do not have them.
  rawTables?: Record<string, Array<Record<string, unknown>>>;
  /// The version of every add-on whose rows this file carries, by add-on id.
  /// A restore refuses a computer whose add-on is older, because the newer
  /// columns have nowhere to land and their values would be dropped silently.
  /// Older files do not have it.
  addons?: Record<string, string>;
  /// Tables that could not be tied to this company and were therefore left out
  /// of the file. Shown with the restore result instead of a buried log line:
  /// what is not in the file is what a restore cannot bring back.
  skippedTables?: string[];
}

/// Who asked for the restore and what they agreed to. The identity travels
/// into the transaction so the audit trail names a person, not an event.
export interface RestoreOptions {
  authority?: import('../../common/decorators/current-user.decorator').AuthUser;
  replace: boolean;
  actorUserId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface RestoreSummary {
  companyId: string;
  companyName: string;
  createdAt: string;
  replaced: boolean;
  written: Record<string, number>;
  total: number;
  safetyBackup: string;
  /// The add-on versions the file was written with.
  addons: Record<string, string>;
  /// Tables the file itself says it does not carry, so the screen can say what
  /// this restore could not bring back instead of leaving it in the log.
  notInBackup: string[];
  /// Rows the restore left out on purpose, with the reason and the keys.
  skipped: RestoreSkip[];
  /// What the person has to know after a restore that finished: a barcode that
  /// appears twice, an add-on that is not installed here. A warning never
  /// blocks the restore.
  warnings: string[];
}

/// A row the restore left out because the database's own uniqueness rule
/// refused it, or a whole table it left out because the add-on that owns the
/// table is not installed here.
///
/// A company file is the one file a person cannot edit by hand, and it is the
/// file they reach for when a machine has died. Refusing the whole company
/// because one legacy row clashes with a rule added since then leaves them with
/// nothing they can do; finishing the restore and naming what was left out
/// leaves them with their books and a short list to correct.
export interface RestoreSkip {
  table: string;
  kind: 'DUPLICATE_KEY' | 'ADDON_MISSING';
  count: number;
  /// The keys the database named (or the row's own id), so the rows can be
  /// found again in the file.
  keys: string[];
}

/// The triggers that keep a barcode unique inside one company (see migration
/// 20261027120000). A restore names them so it can switch them off for its own
/// transaction and report the duplicates instead of refusing the file.
const BARCODE_TRIGGERS: ReadonlyArray<readonly [string, string]> = [
  ['items', 'items_barcode_unique'],
  ['item_units', 'item_units_barcode_unique'],
];

/// A row the database refused for a reason that cannot be skipped: a value the
/// column's type does not accept, a check constraint, a missing parent. It
/// carries the row, because the transaction's rollback would otherwise take the
/// evidence with it.
class RestoreRowRefused extends Error {
  constructor(
    readonly model: string,
    readonly row: Record<string, unknown>,
    readonly refusal: unknown,
    /// A file that carries the same row twice is corrupt, not old; the sentence
    /// the person reads has to say which of the two it is.
    readonly reason: 'rejected' | 'duplicate-row' = 'rejected',
  ) {
    super(`The restore was refused at ${model}`);
    this.name = 'RestoreRowRefused';
  }
}

/// The database client a restore writes through.
///
/// Reads and the pre-flight counts use the root client; everything a restore
/// deletes or inserts goes through the transaction's own client, so the whole
/// restore is one unit of work. Using the root client inside the transaction —
/// which is what this file used to do — sends each statement to a different
/// connection from the pool, and a failure half way then leaves a company that
/// is neither the old one nor the new one.
type RestoreClient = Prisma.TransactionClient | PrismaService;

// Models are selected from TABLES at runtime; this is the shared subset of
// their delegates rather than an unchecked `any` for the whole client.
interface BackupModelDelegate {
  findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
  deleteMany(args: unknown): Promise<unknown>;
  createMany(args: unknown): Promise<{ count: number }>;
}

/// One table in the backup.
///
/// `company` tables carry a companyId of their own. `child` tables do not -
/// a sales invoice line, for instance, belongs to the company only through its
/// invoice - so they are read and written through their parent.
interface TableSpec {
  /// The name in the file and in the Prisma client.
  model: string;
  scope: 'company' | 'child';
  /// For a child: the table it hangs from and the column that points at it.
  parent?: string;
  foreignKey?: string;
  /// For a child whose parent has no companyId of its own (a journal line
  /// allocation hangs from a journal line, which hangs from the entry). The
  /// relation filter that reaches the company in one step.
  companyWhere?: (companyId: string) => Record<string, unknown>;
  /// Rows of this table may point at another row of the same table (an account
  /// has a parent account). Those are written parents first.
  selfReferencing?: boolean;
  /// The scalar column that names the parent row in this same table.
  selfReferenceField?: string;
  /// Columns that hold bytes. They are written to the file as base64 and read
  /// back as Buffers — a JSON file cannot carry a Buffer, and one that tried
  /// came back as `{type:"Buffer",data:[...]}`, which Prisma rejects with a
  /// validation error in the middle of a restore.
  binaryFields?: string[];
}

/// Backs everything up as one JSON file, and puts it back again.
///
/// Why JSON rather than a copy of the database files: the file has to survive
/// being moved to another machine, another PostgreSQL version and another
/// version of this program, and it has to be readable by a person who wants to
/// check what is inside it. A copy of the database files is none of those.
///
/// A backup covers one company. That is the unit a user thinks in, and it
/// means a restore can never quietly mix two companies' books together.
///
/// The order of this list is the order rows are written: everything a row
/// points at comes before it. Restoring in any other order breaks a foreign
/// key, which is exactly what a half-restore looks like.
/// Rows every installation creates when a company is set up: the branch it
/// starts in, its roles and their permissions, its first user, its fiscal
/// periods, its settings and its numbering. They are not the company's own
/// books - a company file replaces them wholesale - and a refusal based on
/// them would leave a brand-new installation with no company a demo file could
/// ever be restored into, which is the opposite of what the refusal is for.
const SETUP_ONLY_MODELS = new Set([
  'branch',
  'role',
  'rolePermission',
  'user',
  'userRole',
  'userBranch',
  'fiscalPeriod',
  // The first-run setup opens one warehouse (with its shelves) and one cost
  // centre, so a company that has just been created is not empty by these
  // counts either.
  'warehouse',
  'storageLocation',
  'costCenter',
  'companySetting',
  'documentSequence',
  'auditLog',
]);

export const TABLES: TableSpec[] = [
  // Insert parents before dependants. Restore deletes this list in reverse,
  // so every foreign-key dependant is removed before its parent.
  {
    model: 'branch',
    scope: 'company',
    selfReferencing: true,
    selfReferenceField: 'parentBranchId',
  },
  { model: 'role', scope: 'company' },
  { model: 'rolePermission', scope: 'child', parent: 'role', foreignKey: 'roleId' },
  { model: 'user', scope: 'company' },
  { model: 'userPermission', scope: 'child', parent: 'user', foreignKey: 'userId' },
  { model: 'userRole', scope: 'company' },
  { model: 'userBranch', scope: 'child', parent: 'user', foreignKey: 'userId' },
  { model: 'userProfilePhoto', scope: 'child', parent: 'user', foreignKey: 'userId', binaryFields: ['data'] },
  { model: 'fiscalPeriod', scope: 'company' },
  {
    model: 'account',
    scope: 'company',
    selfReferencing: true,
    selfReferenceField: 'parentId',
  },
  { model: 'costCenter', scope: 'company' },
  { model: 'notificationSetting', scope: 'company' },
  // An approval chain is configuration a company wrote, so it belongs in the
  // company's own backup. The levels hang from the policy and travel with it;
  // decisions are restored after the policies they point at, because the
  // policy link is nullable but the foreign key still has to resolve.
  { model: 'approvalPolicy', scope: 'company' },
  { model: 'approvalLevel', scope: 'child', parent: 'approvalPolicy', foreignKey: 'policyId' },
  { model: 'approvalDecision', scope: 'company' },
  { model: 'budget', scope: 'company' },
  { model: 'companySetting', scope: 'company' },
  { model: 'printPriceSetting', scope: 'company' },
  { model: 'quotationTermTemplate', scope: 'company' },
  { model: 'quotationColumnTemplate', scope: 'company' },
  { model: 'priceList', scope: 'company' },
  { model: 'itemCategory', scope: 'company' },
  { model: 'customer', scope: 'company' },
  { model: 'supplier', scope: 'company' },
  { model: 'item', scope: 'company' },
  // Item pictures are company data, not installation state: they are what the
  // catalogue looks like, and a restore without them loses every picture the
  // shop took. They travel as base64 inside the JSON file like any other bytes.
  { model: 'itemImage', scope: 'child', parent: 'item', foreignKey: 'itemId', binaryFields: ['data'] },
  { model: 'itemUnit', scope: 'child', parent: 'item', foreignKey: 'itemId' },
  { model: 'warehouse', scope: 'company' },
  {
    // A storage location can hang from another one (aisle > shelf > bin).
    model: 'storageLocation',
    scope: 'company',
    selfReferencing: true,
    selfReferenceField: 'parentId',
  },
  { model: 'itemWarehouseSetting', scope: 'company' },
  // Batches carry expiry dates and per-lot cost. Dropping them from a backup
  // would lose the expiry dates a shop needs to sell stock safely, and would
  // leave every restored movement pointing at a lot that no longer exists.
  { model: 'itemBatch', scope: 'company' },
  // The shelf book. `warehouses` cannot be cleared while these rows exist,
  // which is how a backup made without this table failed to restore at all.
  { model: 'warehouseStockBalance', scope: 'company' },
  { model: 'itemCostHistory', scope: 'company' },
  { model: 'userWarehouseAccess', scope: 'company' },
  // Both come before the documents that name them: a till invoice points at its device and the
  // device points at its cash account, so the clearing phase (which runs the list backwards) must
  // reach those documents first, and the writing phase must reach these rows first. The constraint
  // is a raw-SQL one from the pos_devices migration, which is why the schema alone does not show it.
  { model: 'cashAccount', scope: 'company' },
  // The tills: a device points at its warehouse, cash account, customer and sign-in user, all
  // written above; a till sale and a sync batch point at the device. A restored company keeps its
  // paired tills and their sale records, so a till that comes back online is not seen as new and
  // its sales are not booked twice.
  { model: 'posDevice', scope: 'company' },
  { model: 'stockTakeSession', scope: 'company' },
  { model: 'stockTakeLine', scope: 'child', parent: 'stockTakeSession', foreignKey: 'sessionId' },
  { model: 'notification', scope: 'company' },
  { model: 'priceListItem', scope: 'child', parent: 'priceList', foreignKey: 'priceListId' },
  { model: 'stockBalance', scope: 'company' },
  { model: 'stockMovement', scope: 'company' },
  {
    model: 'journalEntry',
    scope: 'company',
    selfReferencing: true,
    selfReferenceField: 'reversalOfId',
  },
  { model: 'journalLine', scope: 'child', parent: 'journalEntry', foreignKey: 'journalEntryId' },
  {
    // The split of one journal line across several cost centres. It is not a
    // column on the line: a line can belong to several centres at once, and a
    // backup that dropped these rows would silently move every split amount
    // into "unallocated" when the file was restored.
    model: 'journalLineAllocation',
    scope: 'child',
    companyWhere: (companyId) => ({ line: { entry: { companyId } } }),
  },
  { model: 'salesOrder', scope: 'company' },
  { model: 'salesOrderLine', scope: 'child', parent: 'salesOrder', foreignKey: 'orderId' },
  { model: 'orderCreationRequest', scope: 'company' },
  { model: 'purchaseOrder', scope: 'company' },
  { model: 'purchaseOrderLine', scope: 'child', parent: 'purchaseOrder', foreignKey: 'orderId' },
  {
    model: 'salesInvoice',
    scope: 'company',
    selfReferencing: true,
    selfReferenceField: 'originalInvoiceId',
  },
  {
    model: 'salesInvoiceLine',
    scope: 'child',
    parent: 'salesInvoice',
    foreignKey: 'invoiceId',
    selfReferencing: true,
    selfReferenceField: 'originalLineId',
  },
  {
    model: 'purchaseInvoice',
    scope: 'company',
    selfReferencing: true,
    selfReferenceField: 'originalInvoiceId',
  },
  {
    model: 'purchaseInvoiceLine',
    scope: 'child',
    parent: 'purchaseInvoice',
    foreignKey: 'invoiceId',
    selfReferencing: true,
    selfReferenceField: 'originalLineId',
  },
  // What the store counted against each line of a counted invoice. A child of
  // the invoice: on its own it counts nothing, and the invoice's own rows are
  // cleared first on restore.
  { model: 'purchaseReceiptLine', scope: 'child', parent: 'purchaseInvoice', foreignKey: 'invoiceId' },
  // A settlement between a customer and a supplier is a company document like
  // an invoice: left out of the file, a restored company keeps the invoices
  // but loses what closed them, and the balances come back open.
  {
    model: 'partyOffset',
    scope: 'company',
    selfReferencing: true,
    selfReferenceField: 'reversalOfId',
  },
  { model: 'partyOffsetLine', scope: 'child', parent: 'partyOffset', foreignKey: 'offsetId' },
  { model: 'stockTransfer', scope: 'company' },
  { model: 'stockTransferLine', scope: 'child', parent: 'stockTransfer', foreignKey: 'transferId' },
  { model: 'stockTransferAction', scope: 'child', parent: 'stockTransfer', foreignKey: 'transferId' },
  { model: 'stockDocument', scope: 'company' },
  { model: 'stockDocumentLine', scope: 'child', parent: 'stockDocument', foreignKey: 'documentId' },
  { model: 'stockDocumentCreationRequest', scope: 'company' },
  // Quotations point at the invoice they became, so they follow sales
  // invoices. The content snapshot is a column on the quotation, so an issued
  // offer survives the round trip exactly as it was sent.
  {
    model: 'quotation',
    scope: 'company',
    selfReferencing: true,
    selfReferenceField: 'revisionOfId',
  },
  {
    model: 'quotationTable',
    scope: 'child',
    companyWhere: (companyId) => ({ quotation: { companyId } }),
  },
  {
    model: 'quotationLine',
    scope: 'child',
    companyWhere: (companyId) => ({ table: { quotation: { companyId } } }),
  },
  {
    model: 'quotationEvent',
    scope: 'child',
    companyWhere: (companyId) => ({ quotation: { companyId } }),
  },
  { model: 'openingBalance', scope: 'company' },
  { model: 'openingBalanceLine', scope: 'child', parent: 'openingBalance', foreignKey: 'openingBalanceId' },
  { model: 'bankReconciliation', scope: 'company' },
  { model: 'cashVoucher', scope: 'company' },
  { model: 'cashTransfer', scope: 'company' },
  { model: 'cashVoucherAllocation', scope: 'child', parent: 'cashVoucher', foreignKey: 'voucherId' },
  // The asset register points at accounts, branches and cost centres, all
  // written above; a depreciation charge points at its run and its asset.
  { model: 'fixedAsset', scope: 'company' },
  { model: 'depreciationRun', scope: 'company' },
  { model: 'assetDepreciation', scope: 'company' },
  { model: 'posSale', scope: 'company' },
  { model: 'posSyncBatch', scope: 'company' },
  // A till return keeps the money it handed back and the credit note it became.
  { model: 'posReturn', scope: 'company' },
  { model: 'documentSequence', scope: 'company' },
  // Every message the program sent an employee: it is the shop's own record of
  // what left the machine, so a restored company keeps it.
  { model: 'whatsAppMessage', scope: 'company' },
  { model: 'auditLog', scope: 'company' },
];

/// Tables that are deliberately left out, and why. A backup file that silently
/// omits something is worse than one that says what it omits.
export const OMITTED: Record<string, string> = {
  permission: 'the list of permissions is part of the program, not of the data',
  refreshToken: 'sign-in sessions should not come back to life when a backup is restored',
  backupRun: 'backup history describes files on this installation, not portable company business data',
};

/// The account-code scheme a restore leaves the company with. A file that says
/// EIGHT_DIGIT sets it only when its whole chart obeys the 2/4/6/8 rule (the same
/// rule the explicit switch enforces), so a mislabelled file can never lock the
/// company out of posting. A file that says LEGACY sets LEGACY. A file that says
/// nothing leaves the company as it is.
export function restoredCodeScheme(
  scheme: 'LEGACY' | 'EIGHT_DIGIT' | undefined,
  accounts: Array<Record<string, unknown>>,
): { accountCodeScheme?: 'LEGACY' | 'EIGHT_DIGIT' } {
  if (scheme === 'LEGACY') return { accountCodeScheme: 'LEGACY' };
  if (scheme !== 'EIGHT_DIGIT') return {};
  const codeById = new Map(accounts.map((a) => [String(a.id), String(a.code ?? '')]));
  for (const a of accounts) {
    if (a.deletedAt) continue;
    const parentCode = a.parentId ? codeById.get(String(a.parentId)) ?? null : null;
    if (a.parentId && parentCode === null) return {};
    if (eightDigitViolationDetail({ code: String(a.code ?? ''), parentCode, isPostable: a.isPostable === true })) return {};
  }
  return accounts.length > 0 ? { accountCodeScheme: 'EIGHT_DIGIT' } : {};
}

@Injectable()
export class BackupService {
  private readonly logger = new Logger('BackupService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    /// The one place that is allowed to remove audit rows, and only inside the
    /// caller's transaction, with a reason, and never silently.
    private readonly purge: AuditPurgeService,
    /// The licence is installation-level state that a company file cannot
    /// carry; the restore asks it to re-assert its watermarks afterwards.
    private readonly licensing: LicensingService,
    private readonly maintenance: MaintenanceService,
  ) {}

  /// ───────────────────────────────────────────────────────── taking one

  /** Save and re-read a private, uniquely named company recovery file. A file
   * that cannot be written or verified must prevent the destructive restore.
   * This is a company backup, not a whole-system or licence backup. */
  private async writeSafetyBackup(companyId: string, client: RestoreClient): Promise<string> {
    const snapshot = await this.createSnapshot(client, companyId);
    this.validate(snapshot);
    const body = Buffer.from(JSON.stringify(snapshot, (_key, value: unknown) =>
      typeof value === 'bigint' ? value.toString() : value), 'utf8');
    // The recovery file must be usable by the same upload endpoint.
    if (body.length > 2 * 1024 * 1024 * 1024) {
      throw new ServiceUnavailableException({ code: 'BACKUP_WRITE_SAFETY_BACKUP_E039', message: 'The company safety backup exceeds the restore upload limit. The database was not changed.' });
    }
    const directory = backupDirectory();
    const name = `kayan-company-safety-${randomUUID()}.json`;
    const path = join(directory, name);
    let created = false;
    try {
      await mkdir(directory, { recursive: true });
      const handle = await open(path, 'wx', 0o600);
      created = true;
      try {
        await handle.writeFile(body);
        await handle.sync();
      } finally {
        await handle.close();
      }
      const saved = await readFile(path);
      if (createHash('sha256').update(saved).digest('hex') !== createHash('sha256').update(body).digest('hex')) {
        throw new Error('Safety file content mismatch');
      }
      const parsed = JSON.parse(saved.toString('utf8')) as BackupFile;
      this.validate(parsed);
      if (parsed.companyId !== companyId) throw new Error('Safety file company mismatch');
      return name;
    } catch {
      if (created) await unlink(path).catch(() => {});
      this.logger.error('The company safety backup could not be written or verified.');
      throw new ServiceUnavailableException({ code: 'BACKUP_WRITE_SAFETY_BACKUP_E040', message: 'Could not create and verify the company safety backup. The database was not changed.' });
    }
  }

  private async seatRestoredAccounts(tx: Prisma.TransactionClient, companyId: string): Promise<void> {
    if (typeof this.licensing?.reserveSeat !== 'function' || !tx?.user?.findMany || !tx?.licenseSeatUsage?.findFirst) return;
    // The restore has just replaced the company's accounts wholesale, so a
    // seat row pointing at an account that exists nowhere belongs to the
    // state the restore discarded. This is the only place a seat is ever
    // returned: removing an account in the app still keeps its seat. Without
    // this cleanup a machine move leaves the wiped setup administrator's row
    // behind, and the restored company pays one seat more than its accounts.
    if (typeof tx.licenseSeatUsage.deleteMany === 'function') {
      const surviving = (await tx.user.findMany({ select: { id: true } })) as Array<{ id: string }>;
      await tx.licenseSeatUsage.deleteMany({
        where: { userId: { not: null, notIn: surviving.map((account) => account.id) } },
      });
    }
    const accounts = (await tx.user.findMany({
      where: { companyId, deletedAt: null },
      select: { id: true, username: true },
    })) as Array<{ id: string; username: string }>;
    for (const account of accounts) {
      const seated = await tx.licenseSeatUsage.findFirst({ where: { userId: account.id }, select: { id: true } });
      if (seated) continue;
      try {
        await this.licensing.reserveSeat(tx, {
          userId: account.id,
          username: account.username,
          reason: 'RESTORE_USER',
          companyId,
          idempotencyKey: `user-restore:${account.id}`,
        });
      } catch (error) {
        const response = (error as { response?: { code?: string; license?: { limit?: number } } })?.response;
        const code = response?.code;
        if (code === 'LICENSE_NOT_FOUND_FOR_COMPANY') {
          throw new ForbiddenException({
            code: 'BACKUP_RESTORE_COMPANY_NOT_LICENSED',
            detail: 'This company has no activation key on this computer, so its users cannot be restored. Apply this company\'s activation key on the licence screen, then restore again. Nothing was restored.',
          });
        }
        if (code !== 'LICENSE_SEATS_EXHAUSTED') throw error;
        throw new ForbiddenException({
          code: 'BACKUP_RESTORE_SEATS_EXCEEDED',
          detail: `The backup holds ${accounts.length} user account(s) but the licence allows ${response?.license?.limit ?? 'fewer'}. Nothing was restored.`,
          license: { usersInFile: accounts.length, limit: response?.license?.limit ?? null },
        });
      }
    }
  }

  async create(companyId: string): Promise<BackupFile> {
    // A company archive covers many tables. Reading each on a different
    // snapshot can combine unrelated points in time and even leave children
    // without their parents. PostgreSQL repeatable-read keeps the entire
    // export on one consistent snapshot while normal business work continues.
    return this.prisma.$transaction(
      (tx) => this.createSnapshot(tx, companyId),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 300_000, maxWait: 30_000 },
    );
  }

  private async createSnapshot(client: RestoreClient, companyId: string): Promise<BackupFile> {
    const company = await client.company.findUnique({
      where: { id: companyId },
    });
    if (!company) throw new BadRequestException({ code: 'BACKUP_COMPANY_MISSING', message: 'Company not found' });

    const logo = company.logoData?.length
      ? { data: company.logoData, mime: company.logoMime ?? 'image/png' }
      : await this.readLegacyLogo(company.logoPath);

    const tables: BackupFile['tables'] = {};
    const counts: Record<string, number> = {};

    for (const spec of TABLES) {
      const rows = await this.readTable(client, spec, companyId);
      tables[spec.model] = rows;
      // A count of zero is noise on the screen and in the file.
      if (rows.length > 0) counts[spec.model] = rows.length;
    }

    const rawTables: Record<string, Array<Record<string, unknown>>> = {};
    const rawPlan = await this.rawPlanFor(client);
    for (const entry of rawPlan?.plan ?? []) {
      const rows = await readRawRows(client as never, entry, companyId);
      rawTables[entry.table] = rows;
      if (rows.length > 0) counts[entry.table] = rows.length;
    }
    if (rawPlan && rawPlan.skipped.length > 0) {
      this.logger.warn(`Tables not tied to a company and left out of the company backup: ${rawPlan.skipped.join(', ')}`);
    }
    // The version of every add-on whose rows are in this file. Without it a
    // restore cannot tell that the file was written by a newer add-on than the
    // one on the computer, and the newer columns would be dropped in silence.
    const addons: Record<string, string> = {};
    const carried = new Set<string>();
    for (const [table, rows] of Object.entries(rawTables)) {
      if (!table.includes('.') || rows.length === 0) continue;
      carried.add(table.split('.')[0].replace(/^plugin_/, ''));
    }
    if (carried.size > 0) {
      const installed = await client.plugin.findMany({
        where: { id: { in: [...carried] } },
        select: { id: true, version: true },
      });
      const versionOf = new Map(installed.map((row) => [row.id, row.version]));
      for (const id of carried) addons[id] = versionOf.get(id) ?? '';
    }

    return {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      createdAt: new Date().toISOString(),
      generatedFromCommit: process.env.KAYAN_BUILD_COMMIT ?? null,
      companyId: company.id,
      companyCode: company.code,
      companyName: company.nameAr ?? company.nameEn,
      companyProfile: {
        nameEn: company.nameEn,
        nameAr: company.nameAr,
        taxId: company.taxId,
        commercialRegistration: company.commercialRegistration,
        addressEn: company.addressEn,
        addressAr: company.addressAr,
        phone: company.phone,
        email: company.email,
        address: company.address,
        currency: company.currency,
        timezone: company.timezone,
        logoBase64: logo ? Buffer.from(logo.data).toString('base64') : null,
        logoMime: logo?.mime ?? null,
        accountCodeScheme: company.accountCodeScheme === 'EIGHT_DIGIT' ? 'EIGHT_DIGIT' : 'LEGACY',
      },
      counts,
      tables,
      rawTables,
      ...(Object.keys(addons).length > 0 ? { addons } : {}),
      ...(rawPlan && rawPlan.skipped.length > 0 ? { skippedTables: rawPlan.skipped } : {}),
    };
  }

  /// The raw-SQL tables of this database. A client without raw access (a
  /// test double) has none; a real client always does.
  private async rawPlanFor(client: RestoreClient): Promise<RawPlanResult | null> {
    if (typeof (client as unknown as { $queryRawUnsafe?: unknown }).$queryRawUnsafe !== 'function') return null;
    return discoverRawPlan(client as never);
  }

  /// The sample backup is shipped as a discoverable download, but never
  /// inferred from a caller-supplied path. The first location is the packaged
  /// Windows layout; the second is the repository layout used in development.
  private async readLegacyLogo(logoPath: string | null) {
    if (!logoPath) return null;
    const name = basename(logoPath);
    const mime = LEGACY_LOGO_MIME[extname(name).toLowerCase()];
    try {
      if (!mime) throw new Error('Unsupported logo type');
      const path = join(uploadsDir(), name);
      const stat = await lstat(path);
      if (!stat.isFile() || stat.size > LOGO_MAX_BYTES) throw new Error('Invalid logo file');
      const logo = validateLogo(await readFile(path), mime);
      const { width, height } = logoDimensions(Buffer.from(logo.data), logo.mime) ?? {};
      if (!width || !height || width < 32 || height < 32 || width > 2048 || height > 2048) {
        throw new Error('Invalid logo dimensions');
      }
      return logo;
    } catch {
      throw new ServiceUnavailableException({ code: 'BACKUP_READ_LEGACY_LOGO_E041', message: 'تعذّر تضمين شعار الشركة القديم في النسخة. أعد رفع الشعار ثم أعد المحاولة. / Could not include the legacy company logo. Upload the logo again and retry.' });
    }
  }

  async demoBackup(): Promise<Buffer> {
    const fileName = 'kayan-company-backup-demo.json';
    const paths = [
      join(process.cwd(), 'demo-data', fileName),
      join(process.cwd(), '..', 'demo-data', fileName),
    ];
    for (const path of paths) {
      try {
        const data = await readFile(path);
        let parsed: BackupFile;
        try {
          parsed = JSON.parse(data.toString('utf8')) as BackupFile;
        } catch {
          throw new BadRequestException({ code: 'BACKUP_DEMO_UNAVAILABLE', message: 'The packaged demo company backup is not valid JSON.' });
        }
        this.validate(parsed);
        if (parsed.companyCode !== 'DEMO') {
          throw new BadRequestException({ code: 'BACKUP_DEMO_UNAVAILABLE', message: 'The packaged demo company backup has the wrong identity.' });
        }
        return data;
      } catch (error) {
        if (error instanceof BadRequestException) throw error;
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    throw new NotFoundException({ code: 'BACKUP_DEMO_UNAVAILABLE', message: 'The demo company backup is not included in this installation.' });
  }

  private delegate(
    client: RestoreClient,
    model: string,
  ): BackupModelDelegate {
    // Looked up by name so the whole backup is one table list rather than
    // twenty near-identical blocks. Every name in TABLES is a real model.
    return (client as unknown as Record<string, BackupModelDelegate>)[model];
  }

  /// Bytes → base64 for the file. A backup that carried a Buffer raw came back
  /// from JSON as `{type:"Buffer",data:[...]}`, and the restore then failed
  /// with "Expected Bytes, provided Object" halfway through writing.
  private encodeBinaryFields(
    rows: Array<Record<string, unknown>>,
    fields?: string[],
  ): Array<Record<string, unknown>> {
    if (!fields?.length) return rows;
    return rows.map((row) => {
      const copy = { ...row };
      for (const field of fields) {
        const value = copy[field];
        if (value === null || value === undefined) continue;
        copy[field] = Buffer.isBuffer(value)
          ? value.toString('base64')
          : value instanceof Uint8Array
            ? Buffer.from(value).toString('base64')
            : value;
      }
      return copy;
    });
  }

  /// base64 → bytes on the way back in. A file written before this existed (or
  /// by hand) may already hold a Buffer-shaped object; both are accepted.
  private decodeBinaryFields(
    rows: Array<Record<string, unknown>>,
    fields?: string[],
  ): Array<Record<string, unknown>> {
    if (!fields?.length) return rows;
    return rows.map((row) => {
      const copy = { ...row };
      for (const field of fields) {
        const value = copy[field];
        if (value === null || value === undefined) continue;
        if (typeof value === 'string') {
          copy[field] = Buffer.from(value, 'base64');
        } else if (
          typeof value === 'object' &&
          (value as { type?: string }).type === 'Buffer' &&
          Array.isArray((value as { data?: unknown }).data)
        ) {
          copy[field] = Buffer.from((value as { data: number[] }).data);
        }
      }
      return copy;
    });
  }

  /// What a backup would hold, as counts only. The screen asks for this on every visit, so it
  /// must not build the whole file (every row of every table) just to count it.
  async summary(companyId: string): Promise<{
    companyName: string;
    companyCode: string;
    counts: Record<string, number>;
  }> {
    const company = await this.prisma.company.findUnique({ where: { id: companyId } });
    if (!company) throw new BadRequestException({ code: 'BACKUP_COMPANY_MISSING', message: 'Company not found' });
    const counts: Record<string, number> = {};
    for (const spec of TABLES) {
      const delegate = this.delegate(this.prisma as unknown as RestoreClient, spec.model) as
        | { count?: (args: unknown) => Promise<number>; findMany?: (args: unknown) => Promise<unknown[]> }
        | undefined;
      if (!delegate) continue;
      let where: unknown;
      if (spec.scope === 'company') where = { companyId };
      else if (spec.companyWhere) where = spec.companyWhere(companyId);
      else {
        const parent = this.delegate(this.prisma as unknown as RestoreClient, spec.parent as string);
        const parents = (await parent.findMany({ where: { companyId }, select: { id: true } })) as Array<{ id: string }>;
        if (parents.length === 0) continue;
        where = { [spec.foreignKey as string]: { in: parents.map((row) => row.id) } };
      }
      const n = delegate.count
        ? await delegate.count({ where })
        : ((await delegate.findMany?.({ where })) ?? []).length;
      if (n > 0) counts[spec.model] = n;
    }
    return {
      companyName: company.nameAr ?? company.nameEn,
      companyCode: company.code,
      counts,
    };
  }

  private async readTable(
    client: RestoreClient,
    spec: TableSpec,
    companyId: string,
  ): Promise<Array<Record<string, unknown>>> {
    const delegate = this.delegate(client, spec.model);
    if (!delegate?.findMany) return [];

    // Bytes cannot survive JSON as bytes. Encode them once, on the way out, so
    // every return path below writes base64 into the file.
    const encode = (rows: Array<Record<string, unknown>>) =>
      // The sync revision is this installation's bookkeeping, not the shop's
      // data: it is handed out by triggers as rows are written, so a restored
      // company could never carry the same numbers, and a till that kept its
      // own would ask for changes it has already been sent. Left out of the
      // file, every row comes back at revision 0 and the restored office has
      // no revision row at all - which makes each till take one full pull,
      // exactly what a machine should do after its office is rebuilt.
      this.encodeBinaryFields(rows, spec.binaryFields).map((row) => {
        if (!('syncRev' in row)) return row;
        const { syncRev: _revision, ...rest } = row as Record<string, unknown>;
        return rest;
      });

    if (spec.scope === 'company') {
      return encode((await delegate.findMany({ where: { companyId } })) as Array<
        Record<string, unknown>
      >);
    }

    // A child that reaches the company through two relations is filtered
    // directly: its parent has no companyId to list.
    if (spec.companyWhere) {
      return encode((await delegate.findMany({
        where: spec.companyWhere(companyId),
      })) as Array<Record<string, unknown>>);
    }

    // A child table is reached through its parent's ids.
    const parent = this.delegate(client, spec.parent as string);
    const parents = (await parent.findMany({
      where: { companyId },
      select: { id: true },
    })) as Array<{ id: string }>;
    if (parents.length === 0) return [];

    const includePermissionCode =
      spec.model === 'rolePermission' || spec.model === 'userPermission';
    const rows = (await delegate.findMany({
      where: { [spec.foreignKey as string]: { in: parents.map((row) => row.id) } },
      ...(includePermissionCode ? { include: { permission: { select: { code: true } } } } : {}),
    })) as Array<Record<string, unknown>>;
    if (!includePermissionCode) return encode(rows);
    return encode(rows.map((row) => {
      const { permission, ...scalars } = row as Record<string, unknown> & {
        permission?: { code?: string } | null;
      };
      return {
        ...scalars,
        ...(permission?.code ? { permissionCode: permission.code } : {}),
      };
    }));
  }

  /// ───────────────────────────────────────────────────────── putting one back

  /// Puts a backup file back.
  ///
  /// `replace` decides what happens when the company already holds data. With
  /// it false - the default - the restore refuses rather than merging, because
  /// merging two sets of books produces a third set that never existed.
  async restore(
    file: BackupFile,
    requesterCompanyId: string,
    options: RestoreOptions,
  ): Promise<RestoreSummary> {
    this.validate(file);
    if (this.maintenance.isActive) {
      throw new ServiceUnavailableException({ code: 'BACKUP_RESTORE_E042', message: 'Another maintenance operation is running. The database was not changed.' });
    }
    // Claim before the first await and drain handlers and tracked background
    // jobs before reading the safety copy. This coordination is process-local.
    this.maintenance.begin('Restoring company data. Business work is temporarily paused.');
    let lock: Awaited<ReturnType<typeof acquireRestoreLock>> | null = null;
    let journalUnsafe = false;
    try {
      lock = await this.holdAdvisoryLock();
      if (options.authority) await assertRestoreAuthority(this.prisma, options.authority, false);
      try {
        await this.assertNoInterruptedSystemRestore();
      } catch (error) {
        journalUnsafe = true;
        this.maintenance.begin('The system restore journal requires recovery or investigation. Maintenance remains active.');
        throw error;
      }
      await this.maintenance.waitForBusinessRequests();
      try {
        await this.assertNoIdsHeldByOtherCompany(file, requesterCompanyId);
        return await this.performRestore(file, requesterCompanyId, options);
      } catch (error) {
        throw await this.readableRestoreError(error);
      }
    } finally {
      await lock?.end().catch(() => {});
      if (!journalUnsafe) this.maintenance.end();
    }
  }

  /// A restore keeps the ids in the file. When another company on this installation already holds one of
  /// them (the same file restored into two companies, for example) the insert would fail halfway; say so
  /// before anything is deleted.
  private async assertNoIdsHeldByOtherCompany(file: BackupFile, requesterCompanyId: string): Promise<void> {
    for (const spec of TABLES) {
      if (spec.scope !== 'company') continue;
      const ids = (file.tables?.[spec.model] ?? []).map((row) => row.id).filter((id): id is string => typeof id === 'string');
      if (ids.length === 0) continue;
      const delegate = this.delegate(this.prisma as unknown as RestoreClient, spec.model);
      if (typeof delegate?.findMany !== 'function') continue;
      for (let i = 0; i < ids.length; i += 5000) {
        // A table keyed by something other than `id` (document sequences, role links) has no id
        // to collide on; Prisma refuses the query for it, which means there is nothing to check.
        const held = await delegate.findMany({
          where: { id: { in: ids.slice(i, i + 5000) }, companyId: { not: requesterCompanyId } },
          select: { id: true },
          take: 1,
        }).catch((error: unknown) => {
          if (error instanceof Prisma.PrismaClientValidationError) return [];
          throw error;
        });
        if (Array.isArray(held) && held.length > 0) {
          this.logger.warn(`The restore file shares ids with another company in table ${spec.model}.`);
          throw new ConflictException({
            code: 'BACKUP_RESTORE_DATA_CONFLICT',
            message: 'The file holds records that already exist in another company on this installation. Nothing was changed. Use a backup taken from this company, or a file that was not restored into another company.',
          });
        }
      }
    }
  }

  /// An unexpected database error inside the restore transaction used to reach the person as a bare
  /// HTTP 500. The transaction has rolled back, so nothing changed; say that and say what to do.
  /// The real cause goes to the server log (error class and database code, never the data).
  private async readableRestoreError(error: unknown): Promise<unknown> {
    if (error instanceof HttpException) return error;
    // A row the database would not take gets its own sentence: the table, the
    // column and the value. "The restore could not be completed" tells the
    // person nothing they can act on, and this is the one error they meet while
    // their books are on the line.
    if (error instanceof RestoreRowRefused) return this.describeRefusal(error);
    const code = error instanceof Prisma.PrismaClientKnownRequestError ? error.code : undefined;
    // Busy server, deadlock and closed-transaction errors keep their own readable handling in the error filter.
    if (code === 'P2028' || code === 'P2024' || code === 'P2034') return error;
    // With the driver adapter, a raw database error can also arrive as a
    // DriverAdapterError (no Prisma code; the SQLSTATE sits on
    // cause.originalCode). Left unrecognised it escaped as a bare 500.
    const adapterCode = this.driverAdapterSqlState(error);
    // Deadlock and serialization failures keep their own readable handling in the error filter.
    if (adapterCode === '40P01' || adapterCode === '40001') return error;
    // Plain errors with their own readable text (row-count checks, storage) keep their behaviour; only
    // raw database errors are turned into the reviewed sentence.
    const isDatabaseError = error instanceof Prisma.PrismaClientKnownRequestError
      || error instanceof Prisma.PrismaClientUnknownRequestError
      || adapterCode !== undefined;
    if (!isDatabaseError) return error;
    const meta = error instanceof Prisma.PrismaClientKnownRequestError ? JSON.stringify(error.meta ?? {}).slice(0, 300) : (adapterCode ?? '');
    this.logger.error(`Company restore failed and was rolled back: ${error instanceof Error ? error.name : 'unknown'} ${code ?? ''} ${meta}`.trim());
    if (code === 'P2002' || code === 'P2003' || adapterCode === '23505' || adapterCode === '23503') {
      return new ConflictException({ code: 'BACKUP_RESTORE_DATA_CONFLICT', message: 'The backup holds records that clash with records already in this installation (another company, or data this file does not cover). Nothing was changed.' });
    }
    return new ConflictException({ code: 'BACKUP_RESTORE_FAILED', message: 'The restore could not be completed and was rolled back. Nothing was changed.' });
  }

  /// The sentence a refused row deserves: the table, the column and the value
  /// the database would not take. Everything is read from the refusal itself
  /// (the driver adapter's own words, then the constraint the database names),
  /// because the rollback has already taken the row away.
  private async describeRefusal(refusal: RestoreRowRefused): Promise<HttpException> {
    const original = databaseOriginalMessage(refusal.refusal);
    const table =
      /relation "([^"]+)"/i.exec(original)?.[1] ??
      /on table "([^"]+)"/i.exec(original)?.[1] ??
      this.tableNameFor(refusal.model) ??
      refusal.model;
    const constraintName = /constraint "([^"]+)"/i.exec(original)?.[1] ?? null;
    const columns = await this.refusedColumns(refusal, original, constraintName);
    const shown =
      columns.length > 0
        ? columns
            .map((column) => `${column} = ${quoteValue(refusal.row[column])}`)
            .join(', ')
        : `id = ${quoteValue(refusal.row.id)}`;
    const rule = constraintName ? `القيد "${constraintName}"` : 'قاعدة البيانات';
    const ruleEn = constraintName ? `constraint "${constraintName}"` : 'the database';
    this.logger.error(
      `Company restore refused at ${table}: ${original.slice(0, 300)}`,
    );
    const message =
      refusal.reason === 'duplicate-row'
        ? `الملف فيه نفس الصف مرتين في جدول "${table}" (${shown}). ده ملف تالف، مش بيانات قديمة، ` +
          'ومفيش أي تغيير اتحفظ. اطلب نسخة جديدة من الملف أو راجع اللي أنتجه. / ' +
          `The file carries the same row twice in table "${table}" (${shown}). ` +
          'That is a corrupt file rather than old data, and nothing was changed. ' +
          'Take a fresh backup, or check what produced this file.'
        : `الاستعادة اترفضت عند الجدول "${table}": ${rule} مش بيقبل ${shown}. ` +
          'الملف نفسه فيه صف مش مقبول في النسخة الحالية، ومفيش أي تغيير اتحفظ. ' +
          'صحّح الصف في الملف أو حدّث البرنامج، وبعدها أعد الاستعادة. / ' +
          `The restore was refused at table "${table}": ${ruleEn} does not accept ${shown}. ` +
          'The file itself carries a row this version cannot store, and nothing was changed. ' +
          'Correct the row in the file (or update the program) and restore again.';
    return new BadRequestException({
      code: 'BACKUP_RESTORE_ROW_REFUSED',
      message,
      params: { table, constraint: constraintName, columns, reason: refusal.reason },
    });
  }

  /// Which column the database objected to. The driver adapter names it for a
  /// unique key; a check, foreign key or not-null rule is named by constraint,
  /// and its columns are read from the catalogue once the transaction has
  /// rolled back. A type error names the value, so the row says which columns
  /// carry it.
  private async refusedColumns(
    refusal: RestoreRowRefused,
    original: string,
    constraintName: string | null,
  ): Promise<string[]> {
    const fields = driverAdapterConstraintFields(refusal.refusal);
    if (fields.length > 0) return fields;
    const named = /column "([^"]+)"/i.exec(original)?.[1];
    if (named) return [named];
    const badValue = /invalid input syntax for type \w+: "([^"]*)"/i.exec(original)?.[1];
    if (badValue !== undefined) {
      const keys = Object.keys(refusal.row).filter(
        (key) => String(refusal.row[key] ?? '') === badValue,
      );
      if (keys.length > 0) return keys;
    }
    return this.constraintColumns(constraintName);
  }

  private async constraintColumns(constraintName: string | null): Promise<string[]> {
    if (!constraintName) return [];
    try {
      const rows = await this.prisma.$queryRawUnsafe<Array<{ columns: string | null }>>(
        `SELECT (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
                   FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
                   JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS columns
           FROM pg_constraint c
          WHERE c.conname = $1
          LIMIT 1`,
        constraintName,
      );
      const columns = rows?.[0]?.columns;
      return typeof columns === 'string' && columns.length > 0 ? columns.split(',') : [];
    } catch {
      return [];
    }
  }

  /// The table a Prisma model is stored in. The schema maps most models to a
  /// plural snake-case table, so the model name alone would name nothing the
  /// person can find.
  private tableNameFor(model: string): string | null {
    const dmmf = (
      Prisma as unknown as {
        dmmf?: { datamodel?: { models?: Array<{ name: string; dbName?: string | null }> } };
      }
    ).dmmf;
    const modelName = model.charAt(0).toUpperCase() + model.slice(1);
    const info = dmmf?.datamodel?.models?.find((candidate) => candidate.name === modelName);
    return info?.dbName ?? info?.name ?? null;
  }

  /// The two barcode triggers, switched off for the length of this restore
  /// transaction and put back afterwards. `ALTER TABLE ... DISABLE TRIGGER` is
  /// transactional in PostgreSQL, so a rollback restores them by itself; the
  /// restore still asks for them back in a finally, and a closed transaction
  /// (which is what a failure leaves behind) simply cannot answer.
  private async setBarcodeTriggers(
    tx: Prisma.TransactionClient,
    on: boolean,
  ): Promise<void> {
    const action = on ? 'ENABLE' : 'DISABLE';
    for (const [table, trigger] of BARCODE_TRIGGERS) {
      try {
        await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ${action} TRIGGER "${trigger}"`);
      } catch (error) {
        // A database from before the rule has neither the trigger nor, on an
        // old enough installation, the table. Nothing to switch off.
        this.logger.warn(
          `Could not ${action.toLowerCase()} trigger ${trigger} on ${table} during the restore: ${errorText(error).slice(0, 200)}`,
        );
      }
    }
  }

  /// SAVEPOINT / RELEASE / ROLLBACK TO on whichever client the restore writes
  /// through. A test double without raw access simply has none, and the restore
  /// behaves as it did before.
  private async savepoint(
    client: RestoreClient,
    name: string,
    action: 'start' | 'release' | 'rollback',
  ): Promise<void> {
    const raw = client as unknown as {
      $executeRawUnsafe?: (sql: string) => Promise<unknown>;
    };
    if (typeof raw.$executeRawUnsafe !== 'function') return;
    const sql =
      action === 'start'
        ? `SAVEPOINT ${name}`
        : action === 'release'
          ? `RELEASE SAVEPOINT ${name}`
          : `ROLLBACK TO SAVEPOINT ${name}`;
    await raw.$executeRawUnsafe(sql);
  }

  /// Barcodes that appear on more than one item or unit of this company once
  /// the restore is in. The database refuses to create them today; a file from
  /// before that rule brings them back, and a scanner cannot tell two things
  /// with one code apart, so the person hears about it instead of the restore
  /// being refused.
  private async duplicateBarcodes(
    client: RestoreClient,
    companyId: string,
  ): Promise<Array<{ barcode: string; count: number }>> {
    const reader = client as unknown as {
      $queryRawUnsafe?: <T>(sql: string, ...params: unknown[]) => Promise<T>;
    };
    if (typeof reader.$queryRawUnsafe !== 'function') return [];
    const rows = await reader.$queryRawUnsafe<Array<{ barcode: string; count: number | bigint }>>(
      `WITH codes AS (
         SELECT i.barcode AS barcode
           FROM items i
          WHERE i."companyId" = $1::uuid
            AND i."deletedAt" IS NULL
            AND i.barcode IS NOT NULL
            AND btrim(i.barcode) <> ''
         UNION ALL
         SELECT u.barcode
           FROM item_units u
           JOIN items i ON i.id = u."itemId"
          WHERE i."companyId" = $1::uuid
            AND i."deletedAt" IS NULL
            AND u.barcode IS NOT NULL
            AND btrim(u.barcode) <> ''
       )
       SELECT barcode, count(*)::int AS count
         FROM codes
        GROUP BY barcode
       HAVING count(*) > 1
        ORDER BY count DESC, barcode
        LIMIT 50`,
      companyId,
    );
    return (rows ?? [])
      .filter(
        (row) =>
          typeof row?.barcode === 'string' &&
          row.barcode.length > 0 &&
          Number.isFinite(Number(row.count)) &&
          Number(row.count) > 1,
      )
      .map((row) => ({ barcode: String(row.barcode), count: Number(row.count) }));
  }

  /// What the person must know after a restore that finished anyway. A warning
  /// never blocks: the books are in, and this is the short list of what the
  /// file brought that this program cannot treat as ordinary data.
  private restoreWarnings(
    skipped: RestoreSkip[],
    duplicateBarcodes: Array<{ barcode: string; count: number }>,
    keptActor: { kept: 'row' | 'username' | 'recreated' | 'none'; username: string | null } = {
      kept: 'none',
      username: null,
    },
  ): string[] {
    const warnings: string[] = [];
    if (keptActor.kept === 'username' || keptActor.kept === 'recreated') {
      warnings.push(
        `حسابك اللي عملت بيه الاستعادة (${keptActor.username}) اتحفظ ومازال المدير الأعلى للجهاز، بنفس كلمة السر اللي دخلت بيها. ` +
          'الملف مش بيقدر ياخد صلاحية المدير الأعلى للجهاز، فالحساب اللي بيعمل الاستعادة بيفضل موجود دايمًا. / ' +
          `Your own account (${keptActor.username}) was kept and is still the device super administrator, with the password you signed in with. ` +
          'A company file never carries installation-wide super-admin powers, so the account that ran the restore always survives it.',
      );
    }
    if (duplicateBarcodes.length > 0) {
      const total = duplicateBarcodes.reduce((sum, entry) => sum + entry.count, 0);
      const shown = duplicateBarcodes
        .slice(0, 10)
        .map((entry) => `${entry.barcode} (${entry.count})`)
        .join('، ');
      warnings.push(
        `الملف فيه ${duplicateBarcodes.length} باركود مكرر على ${total} صنف/وحدة، منهم: ${shown}. ` +
          'البيانات اتسترجعت كلها زي ما هي، بس السكانر مش هيعرف يفرّق بينهم لحد ما كل باركود يبقى لوحده. / ' +
          `The file carries ${duplicateBarcodes.length} barcode(s) that appear more than once across ${total} item or unit rows, including: ${shown}. ` +
          'Everything was restored as it was; a scanner cannot tell those apart until each code is unique.',
      );
    }
    for (const skip of skipped) {
      if (skip.kind === 'ADDON_MISSING') {
        const addon = skip.table.split('.')[0];
        warnings.push(
          `تم تخطي ${skip.count} صف من جدول الإضافة «${skip.table}» لأن الإضافة «${addon}» مش مركبة على البرنامج. ` +
            'ركّب الإضافة وبعدها أعد الاستعادة لو محتاج بياناتها. / ' +
            `${skip.count} row(s) of add-on table "${skip.table}" were left out: the add-on "${addon}" is not installed here. ` +
            'Install it and restore again if you need that data.',
        );
        continue;
      }
      const shownKeys = skip.keys.slice(0, 5).join(' | ');
      const more = skip.keys.length > 5 ? ' …' : '';
      warnings.push(
        `تم تخطي ${skip.count} صف من جدول «${skip.table}» لأن الملف بيكرر مفتاح البرنامج بيعتبره فريد (${shownKeys}${more}). ` +
          'باقي الصفوف اتسترجعت. / ' +
          `${skip.count} row(s) of table "${skip.table}" were left out because the file repeats a key this program keeps unique (${shownKeys}${more}). ` +
          'Every other row was restored.',
      );
    }
    return warnings;
  }

  /// One row the database refused because a unique key already holds it. The
  /// row stays out and the person hears about it: the alternative is refusing a
  /// whole company file over a rule that arrived after the file was written.
  private noteSkippedRow(
    skips: RestoreSkip[],
    model: string,
    row: Record<string, unknown>,
    error: unknown,
  ): void {
    const fields = driverAdapterConstraintFields(error);
    const key =
      fields.length > 0
        ? fields.map((field) => `${field}=${quoteValue(row[field])}`).join(', ')
        : `id=${quoteValue(row.id)}`;
    this.noteSkippedTable(skips, model, 'DUPLICATE_KEY', 1, key);
  }

  private noteSkippedTable(
    skips: RestoreSkip[],
    table: string,
    kind: RestoreSkip['kind'],
    count: number,
    key?: string,
  ): void {
    const existing = skips.find((entry) => entry.table === table && entry.kind === kind);
    if (existing) {
      existing.count += count;
      if (key && existing.keys.length < 20 && !existing.keys.includes(key)) {
        existing.keys.push(key);
      }
      return;
    }
    skips.push({ table, kind, count, keys: key ? [key] : [] });
  }

  private async holdAdvisoryLock() {
    return acquireRestoreLock();
  }

  /// The pg driver adapter reports raw database errors as a DriverAdapterError:
  /// no Prisma error class, the SQLSTATE on cause.originalCode. Returns the
  /// SQLSTATE when the error has that shape.
  private driverAdapterSqlState(error: unknown): string | undefined {
    if (!error || typeof error !== 'object') return undefined;
    const candidate = error as { constructor?: { name?: string }; cause?: { originalCode?: unknown } };
    if (candidate.constructor?.name !== 'DriverAdapterError') return undefined;
    const code = candidate.cause?.originalCode;
    return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
  }

  private async assertNoInterruptedSystemRestore(): Promise<void> {
    let journal;
    try {
      journal = await new RestoreJournalStore(backupDirectory()).read();
    } catch {
      throw new ServiceUnavailableException({ code: 'BACKUP_ASSERT_NO_INTERRUPTED_SYSTEM_RESTORE_E043', message: 'The restore journal cannot be verified. Resolve it before restoring company data.' });
    }
    if (isUnfinished(journal)) {
      throw new ServiceUnavailableException({ code: 'BACKUP_ASSERT_NO_INTERRUPTED_SYSTEM_RESTORE_E044', message: 'An interrupted system restore must be recovered before restoring company data.' });
    }
  }

  private async performRestore(
    file: BackupFile,
    requesterCompanyId: string,
    options: RestoreOptions,
  ): Promise<RestoreSummary> {
    const company = await this.prisma.company.findUnique({
      where: { id: requesterCompanyId },
    });
    if (!company) {
      throw new BadRequestException({ code: 'BACKUP_OTHER_COMPANY', message: 'The company in this backup does not exist here. Restore it on the installation it came from.' });
    }
    const previousLogoPath = company.logoPath;

    // The edition is what the company bought, not company data. A file taken
    // before the edition column existed, or from a company running the other
    // edition, would otherwise flip this installation: a warehouse-only
    // customer would get the office screens back, and a full company restored
    // from a warehouse file would lose them. The restore keeps the edition the
    // company runs on now, and the screens keep their own switch.
    const liveSettings = await this.prisma.companySetting.findFirst({
      where: { companyId: requesterCompanyId },
      select: { editionMode: true },
    });
    const liveEdition: EditionMode | null = liveSettings
      ? liveSettings.editionMode === 'WAREHOUSE_ONLY'
        ? 'WAREHOUSE_ONLY'
        : liveSettings.editionMode === 'CONTRACTING_ONLY'
          ? 'CONTRACTING_ONLY'
          : 'FULL'
      : null;

    const isMatch =
      file.companyId === requesterCompanyId ||
      file.companyCode === company.code ||
      file.companyCode === 'DEMO';

    // A demo file belongs to no company, which is what lets it open a company
    // that is still empty - and what makes it destructive on one that is not.
    // This is the strict test: the file is this company's own backup only if it
    // carries this company's id or this company's code. The demo allowance
    // above is deliberately not part of it.
    const fileIsThisCompanysOwn =
      file.companyId === requesterCompanyId || file.companyCode === company.code;

    if (!isMatch) {
      throw new BadRequestException({ code: 'BACKUP_OTHER_COMPANY', message: 'This backup belongs to another company. Sign in to that company and restore it there.' });
    }

    const actor = options.actorUserId &&
      typeof this.prisma.user?.findFirst === 'function'
      ? await this.prisma.user.findFirst({
          where: { id: options.actorUserId, companyId: requesterCompanyId, deletedAt: null },
          select: {
            id: true,
            username: true,
            email: true,
            fullNameEn: true,
            fullNameAr: true,
            passwordHash: true,
            isSuperAdmin: true,
          },
        })
      : null;
    // A file carries the permission catalogue of the build that wrote it. A
    // different build is not a refusal - the access repair below is what makes
    // an older file safe - but the mismatch belongs in the log and the audit
    // record rather than being discovered later as missing grants.
    const fileBuild = file.generatedFromCommit ?? null;
    const runningBuild = process.env.KAYAN_BUILD_COMMIT ?? null;
    if (fileBuild && runningBuild && fileBuild !== runningBuild) {
      this.logger.warn(
        `Restoring a company file written by build ${fileBuild} on build ${runningBuild}: role grants are repaired to this build's catalogue.`,
      );
    }

    let hasData = false;
    let safetyBackup = '';
    const written: Record<string, number> = {};
    /// What the file could not put back, and why. Reported to the person; never
    /// a refusal on its own.
    const skipped: RestoreSkip[] = [];
    let duplicateBarcodes: Array<{ barcode: string; count: number }> = [];
    /// Rows the purge removed, reported by the record written at the end.
    let removedTrailRows = 0;
    /// The account that ran the restore, and how it was kept (see keepRestoreActor).
    let keptActor: { kept: 'row' | 'username' | 'recreated' | 'none'; username: string | null } = {
      kept: 'none',
      username: null,
    };

    // One transaction: a restore that stops half way would leave a company that
    // is neither the old one nor the new one.
    await this.prisma.$transaction(
      async (tx) => {
        // PostgreSQL holds these locks until the transaction commits or rolls
        // back, including if this process dies. They wait for current writers
        // and prevent other database connections from writing while the
        // safety snapshot is taken and the company is replaced.
        await this.lockBusinessTables(tx);
        const existing = await this.countExisting(requesterCompanyId, tx);
        hasData = Object.values(existing).some((count) => count > 0);
        // What "already holds books" means for the demo refusal: the records a
        // person enters, not the structure setup creates. The chart of accounts
        // counts as setup only while nothing has been posted to it - an account
        // with a single entry behind it is a book, and a book is what the demo
        // file must never replace.
        const hasEntries =
          (existing.journalEntry ?? 0) > 0 || (existing.journalLine ?? 0) > 0;
        const booksHeld = Object.entries(existing).filter(
          ([model, count]) =>
            count > 0 &&
            !SETUP_ONLY_MODELS.has(model) &&
            !(model === 'account' && !hasEntries),
        );
        const holdsBooks = booksHeld.length > 0;
        const missingTablesWithLiveData = Object.entries(existing)
          .filter(([model, count]) => count > 0 && !Array.isArray(file.tables[model]) && !Array.isArray(file.rawTables?.[model]))
          .map(([model]) => model);
        if (missingTablesWithLiveData.length > 0) {
          throw new BadRequestException({ code: 'BACKUP_MISSING_TABLES', message: `This backup is missing tables that currently contain company data: ${missingTablesWithLiveData.join(', ')}. Create a new company backup with the current version before replacing data. Nothing was changed.` });
        }
        // A demo file over a company that already holds books is refused, not
        // confirmed: the confirm-and-continue path below exists for the
        // company's own backup, where the person is replacing their data with
        // the same data. A demo file would replace real accounts, entries,
        // documents and stock with a stranger's sample books, and no amount of
        // confirming makes that the right thing to do on this screen.
        if (holdsBooks && !fileIsThisCompanysOwn) {
          throw new BadRequestException({
            code: 'BACKUP_DEMO_OVER_REAL_DATA',
            message:
              `This file is not this company's own backup - it is a demo file or belongs to another company - and this company already holds data (${describe(Object.fromEntries(booksHeld))}). ` +
              "Restoring it here would replace real books with the file's, so it is refused. Nothing was changed. " +
              'To try a restore, sign in to an empty company or create a new one and restore the file there.',
          });
        }
        if (hasData && !options.replace) {
          throw new BadRequestException({ code: 'BACKUP_WOULD_REPLACE', message: `This company already holds data (${describe(existing)}). Confirm that you want to replace it to restore over it.` });
        }
        // The add-on the file was written with must not be older here: the
        // restore writes rows with jsonb_populate_recordset, which drops every
        // key the target table does not have, so the columns a newer add-on
        // added would lose their values with no error at all. Refused before
        // anything is cleared or written.
        const fileAddonIds = Object.keys(file.addons ?? {});
        if (fileAddonIds.length > 0) {
          const installedAddons = await tx.plugin.findMany({
            where: { id: { in: fileAddonIds } },
            select: { id: true, nameAr: true, version: true },
          });
          const refused = olderInstalledAddons(
            file.addons,
            installedAddons.map((row) => ({ id: row.id, name: row.nameAr, version: row.version })),
          );
          if (refused.length > 0) {
            throw new BadRequestException({
              code: 'RESTORE_ADDON_OUTDATED',
              message: addonVersionRefusalMessage(refused),
              addons: refused,
            });
          }
        }
        const rawPlan = await this.rawPlanFor(tx);
        const knownRaw = new Set((rawPlan?.plan ?? []).map((entry) => entry.table));
        for (const [name, rows] of Object.entries(file.rawTables ?? {})) {
          if (rows.length === 0 || knownRaw.has(name)) continue;
          // A table whose name carries a schema ("plugin_agriculture.plantings")
          // belongs to an add-on. A company that had the add-on installed
          // restores on a machine without it: the add-on's rows are left out
          // and the person is told which add-on to install, instead of the whole
          // company being refused over a module this machine may not need.
          if (name.includes('.')) {
            this.noteSkippedTable(skipped, name, 'ADDON_MISSING', rows.length);
            continue;
          }
          throw new BadRequestException({ code: 'BACKUP_TABLE_UNSUPPORTED', message: `The backup contains data for unsupported table "${name}". Use a matching program version; nothing was changed.` });
        }
        // A restore must never hand out a document number that was already
        // issued: the file's numbering counters are a snapshot of their
        // moment, so each restored counter is raised to the live value when
        // that is higher. Captured before the clearing phase removes them.
        const liveSequences = await tx.documentSequence.findMany({
          where: { companyId: requesterCompanyId },
          select: { key: true, nextValue: true },
        });
        safetyBackup = await this.writeSafetyBackup(requesterCompanyId, tx);

        // Everything is cleared first, children before parents. An empty
        // company has nothing to clear and the same code runs anyway, so the
        // two paths are the same path.
        // The audit trail is append-only in the database, so removing a
        // company's history needs the one service that is allowed to announce
        // a purge. The guard covers the whole clearing phase rather than the
        // single DELETE: deleting a user makes PostgreSQL itself try to clear
        // that user's `audit_logs.userId` references, and the trigger refuses
        // an UPDATE just as firmly as a DELETE — with or without the guard, by
        // design, because history is not editable. Those references are cleared
        // up front instead (see `detachUserLinks`), the guard goes back on
        // before anything is written, and the purge is recorded inside this
        // transaction.
        let purgeRequest: AuditPurgeRequest;
        await this.purge.openGuard(tx);
        try {
          // Rows that are not this company's but name one of its users survive
          // this restore; they lose the link to a person who is about to be
          // deleted, exactly as the foreign key intended.
          const detached = await this.purge.detachUserLinks(tx, requesterCompanyId, {
            keepCompanyId: requesterCompanyId,
          });

          purgeRequest = {
            companyId: requesterCompanyId,
            reason: 'company-json-restore',
            actorUserId: options.actorUserId ?? null,
            ipAddress: options.ipAddress ?? null,
            userAgent: options.userAgent ?? null,
            detail: {
              fileCompanyCode: file.companyCode,
              detachedLinksToUsers: detached,
            },
          };

          // Hand-made tables point at items, customers and invoices, so they go
          // first (children before parents) and come back last.
          for (const entry of [...(rawPlan?.plan ?? [])].reverse()) {
            await deleteRawRows(tx as never, entry, requesterCompanyId);
          }

          for (const spec of [...TABLES].reverse()) {
            if (spec.model === 'auditLog') {
              // Without the record for now: it names the administrator, and
              // the administrator's account is deleted further down this same
              // phase and put back from the file. See `recordPurge` below.
              removedTrailRows = await this.purge.removeTrail(tx, purgeRequest, {
                record: false,
              });
              continue;
            }
            await this.deleteTable(tx, spec, requesterCompanyId);
          }
        } finally {
          await this.purge.closeGuard(tx);
        }

        // A company's history can name a person whose login lives in another
        // company of this installation (the administrator who created the
        // company, a program administrator who posted a correction). A restore
        // only brings back this company's own users, so a link to anyone else
        // would break the foreign key and roll the whole restore back. Drop
        // the link and keep the row — exactly what the nullable key and the
        // purge's detachUserLinks already do for live rows.
        // The chart's numbering scheme is company state the accounts have to
        // agree with: a file's accounts carry the codes its own scheme allows,
        // and the trigger that enforces the 2/4/6/8 rule reads the company row.
        // It has to be set before the accounts go in, not after - a LEGACY
        // chart restored into a company still marked EIGHT_DIGIT is refused by
        // that trigger, and the whole restore rolls back with a check
        // violation the screen can only report as "could not be completed".
        if (file.companyProfile) {
          const schemeUpdate = restoredCodeScheme(
            file.companyProfile.accountCodeScheme,
            file.tables.account ?? [],
          );
          if (schemeUpdate.accountCodeScheme) {
            await tx.company.update({
              where: { id: requesterCompanyId },
              data: schemeUpdate,
            });
          }
        }

        // A barcode that appears twice in the file is not a reason to refuse the
        // company: the rule that keeps barcodes unique arrived after some of
        // these files were written, and the duplicates are reported to the
        // person instead (see `restoreWarnings`). The two triggers are switched
        // off for the length of this transaction only - PostgreSQL puts them
        // back when it commits or rolls back - and the finally asks for them
        // back even if a later step throws.
        await this.setBarcodeTriggers(tx, false);
        try {
          const fileUserIds = new Set((file.tables.user ?? []).map((row) => String(row.id)));
          for (const spec of TABLES) {
            const rows = file.tables[spec.model] ?? [];
            if (rows.length === 0) continue;
            // Historical documents must pass the same open-period triggers as
            // ordinary inserts. Periods are open only inside this transaction;
            // restore their saved closed state after all dependent rows exist.
            const restoreRows = (spec.model === 'fiscalPeriod'
              ? rows.map((row) => row.status === PeriodStatus.CLOSED
                  ? { ...row, status: PeriodStatus.OPEN }
                  : row)
              : rows).map((row) => {
              const userField = spec.model === 'auditLog' ? 'userId' : spec.model === 'journalEntry' ? 'createdBy' : null;
              if (userField === null) return row;
              const ref = row[userField];
              return typeof ref === 'string' && !fileUserIds.has(ref) ? { ...row, [userField]: null } : row;
            });
            written[spec.model] = await this.insertTable(tx, spec, restoreRows, requesterCompanyId, {
              actorUserId: actor?.id ?? null,
              actorIsSuperAdmin: actor?.isSuperAdmin === true,
            }, skipped);
          }

        } finally {
          await this.setBarcodeTriggers(tx, true);
        }
        duplicateBarcodes = await this.duplicateBarcodes(tx, requesterCompanyId);

        // Put the company's own edition back on the settings row the file just
        // wrote. A warehouse-only company that loses its row would read as FULL.
        if (liveEdition) {
          const kept = await tx.companySetting.updateMany({
            where: { companyId: requesterCompanyId },
            data: { editionMode: liveEdition },
          });
          if (kept.count === 0 && liveEdition === 'WAREHOUSE_ONLY') {
            await tx.companySetting.create({
              data: { companyId: requesterCompanyId, editionMode: liveEdition },
            });
          }
        }

        // Numbering never walks backwards over a restore.
        for (const live of liveSequences) {
          await tx.documentSequence.updateMany({
            where: {
              companyId: requesterCompanyId,
              key: live.key,
              nextValue: { lt: live.nextValue },
            },
            data: { nextValue: live.nextValue },
          });
        }

        for (const entry of rawPlan?.plan ?? []) {
          const sourceRows = file.rawTables?.[entry.table] ?? [];
          if (sourceRows.length === 0) continue;
          // An add-on's table exists only where that add-on is installed. A file
          // that carries its rows is refused by name rather than failing on a
          // missing table halfway through the restore.
          if (entry.table.includes('.')) {
            const present = await tx.$queryRawUnsafe<Array<{ name: string | null }>>(
              'SELECT to_regclass($1)::text AS name',
              entry.table,
            );
            if (!present?.[0]?.name) {
              throw new BadRequestException({
                code: 'RESTORE_ADDON_MISSING',
                message:
                  `النسخة دي فيها بيانات إضافة «${entry.table.split('.')[0]}»، والإضافة مش مركبة على البرنامج. ` +
                  'الإصلاح: ركّب الإضافة الأول من ملف السيتاب بتاعها، وبعدها أعد الاستعادة.',
              });
            }
          }
          // A file matched by company code can carry another company id; its
          // rows belong to this company now. The column that carries it is the
          // one the table itself uses: the program's tables say "companyId", an
          // add-on's tables say "company_id".
          const rows = sourceRows.map((row) => {
            const column = entry.companyColumn;
            if (column && column in row) return { ...row, [column]: requesterCompanyId };
            if ('companyId' in row) return { ...row, companyId: requesterCompanyId };
            return row;
          });
          written[entry.table] = await insertRawRows(tx as never, entry.table, rows);
        }

        for (const period of file.tables.fiscalPeriod ?? []) {
          if (period.status !== PeriodStatus.CLOSED) continue;
          await tx.fiscalPeriod.updateMany({
            where: { id: String(period.id), companyId: requesterCompanyId },
            data: { status: PeriodStatus.CLOSED },
          });
        }

        // The profile is part of a current company backup, but not of older
        // version-1 files. Keep legacy restore behaviour for files that omit
        // it; when present, restore the portable company details and image
        // without changing the target installation's identity/code.
        if (file.companyProfile) {
          const profile = file.companyProfile;
          const logo = profile.logoBase64 === null
            ? null
            : validateLogo(
                Buffer.from(profile.logoBase64, 'base64'),
                profile.logoMime ?? '',
              );
          await tx.company.update({
            where: { id: requesterCompanyId },
            data: {
              nameEn: profile.nameEn,
              nameAr: profile.nameAr,
              taxId: profile.taxId,
              commercialRegistration: profile.commercialRegistration,
              addressEn: profile.addressEn,
              addressAr: profile.addressAr,
              phone: profile.phone,
              email: profile.email,
              address: profile.address,
              currency: profile.currency,
              timezone: profile.timezone,
              logoData: logo?.data ?? null,
              logoMime: logo?.mime ?? null,
              logoPath: null,
            },
          });
        }

        // The file's role grants are a snapshot of the program that wrote
        // it: a backup made by an older version cannot contain permissions
        // the current version added since, and its user rows replace the
        // current ones wholesale — possibly leaving the company with no
        // super administrator at all, which silently disables the reset and
        // full-backup screens. Reconcile access with the *current* program
        // before anyone signs in to the restored data.
        const access = await reconcileRestoredAccess(tx, requesterCompanyId, {
          actorUserId: options.actorUserId ?? null,
          // The file's user rows replace the flag wholesale, so this is what
          // keeps the person who ran the restore able to work afterwards.
          actorWasSuperAdmin: Boolean(actor?.isSuperAdmin),
        });
        // The account that ran the restore must still be able to sign in after
        // it: the file's user rows replaced this company's, and a file can never
        // carry installation-wide super-admin powers. Without this the person
        // who restored a company is locked out of their own installation.
        keptActor = await keepRestoreActor(tx, requesterCompanyId, actor);
        // A file from an older version (or a demo file) may carry few roles: add the
        // ready job roles the program ships with, so the new-user screen offers them.
        await addMissingCatalogueRoles(tx, requesterCompanyId);

        // Accounts the file brought back that never held a seat take one now,
        // in this transaction: a file with more accounts than the licence
        // allows is refused as a whole (nothing is restored) instead of
        // quietly exceeding the seat limit.
        await this.seatRestoredAccounts(tx, requesterCompanyId);

        // The purge is recorded now that the accounts are back, and what was
        // put back is written right after it. Both live where the restore
        // itself cannot erase them: inside the same transaction, after the
        // file's rows are in.
        await this.purge.recordPurge(tx, purgeRequest, removedTrailRows);
        await tx.auditLog.create({
          data: {
            companyId: requesterCompanyId,
            // The administrator may be one of the accounts the file replaced.
            userId: await this.purge.actorUserIdFor(tx, options.actorUserId),
            action: hasData ? 'RESTORE_REPLACE' : 'RESTORE',
            entity: 'company_json_backup',
            entityId: requesterCompanyId,
            ipAddress: options.ipAddress ?? null,
            userAgent: options.userAgent ?? null,
            afterJson: {
              fileCreatedAt: file.createdAt,
              companyCode: file.companyCode,
              safetyBackup,
              written,
              accessReconciled: access,
              fileBuild,
              runningBuild,
            } as never,
          },
        });
      },
      // A large restore legitimately takes longer than the default.
      { timeout: 300_000, maxWait: 30_000 },
    );

    if (file.companyProfile && previousLogoPath) {
      await unlink(join(uploadsDir(), basename(previousLogoPath))).catch(() => {});
    }

    // The company file never contains licence rows, and the seat ledger is
    // outside it, so a restore cannot hand seats back. Reconcile anyway: it
    // records the restore in the licence history and proves the counters did
    // not move.
    await this.licensing?.acceptRestoredDataClock?.().catch((error: Error) => {
      this.logger.warn(`The restored data clock could not be recorded: ${error.message}`);
    });
    await this.licensing.reconcile().catch((error: Error) => {
      this.logger.warn(
        `The licence could not be reconciled after the restore: ${error.message}`,
      );
    });

    return {
      companyId: requesterCompanyId,
      companyName: file.companyProfile?.nameAr ?? file.companyName,
      createdAt: file.createdAt,
      replaced: hasData,
      written,
      safetyBackup,
      addons: file.addons ?? {},
      notInBackup: file.skippedTables ?? [],
      total: Object.values(written).reduce((sum, count) => sum + count, 0),
      skipped,
      warnings: this.restoreWarnings(skipped, duplicateBarcodes, keptActor),
    };
  }


  /// What an upload would replace, shown before anything is touched.
  async inspect(file: BackupFile, requesterCompanyId: string) {
    this.validate(file);
    const company = await this.prisma.company.findUnique({
      where: { id: requesterCompanyId },
      select: { code: true },
    });
    return {
      format: file.format,
      version: file.version,
      createdAt: file.createdAt,
      companyName: file.companyName,
      companyCode: file.companyCode,
      belongsToThisCompany:
        file.companyId === requesterCompanyId ||
        (company?.code != null && file.companyCode === company.code) ||
        file.companyCode === 'DEMO',
      usersInFile: (file.tables?.user ?? []).filter((row) => !(row as { deletedAt?: unknown }).deletedAt).length,
      contains: file.counts ?? {},
      current: await this.countExisting(requesterCompanyId),
      omitted: OMITTED,
      warnings: [
        'الاستعادة تستبدل سجل التدقيق الحالي بسجل هذا الملف نهائيًا، ولا يمكن التراجع عن ذلك بعد التنفيذ. صدّر سجل التدقيق الحالي قبل المتابعة إن كنت تحتاجه. / ' +
          'Restoring permanently replaces the current audit trail with the one in this file, and that cannot be undone afterwards. Export the current audit trail before continuing if you need it.',
        ...this.openCountSessionWarnings(file),
      ],
    };
  }

  /// A count session that was never posted comes back exactly as it was when
  /// the file was taken: the counting done after that is gone, and a full
  /// session keeps its warehouse frozen until somebody closes or posts it. The
  /// screen has to say so before the restore, not afterwards.
  private openCountSessionWarnings(file: BackupFile): string[] {
    const sessions = file.tables?.stockTakeSession ?? [];
    const open = sessions.filter((row) => {
      const status = String((row as { status?: unknown }).status ?? '').toUpperCase();
      return status !== '' && status !== 'POSTED' && status !== 'CANCELLED';
    }).length;
    if (open === 0) return [];
    return [
      `الملف يحتوي جلسات جرد لم تُرحَّل (العدد: ${open}). الاستعادة تعيدها كما كانت وقت أخذ النسخة، فيضيع كل عدّ سُجّل بعد ذلك، ويبقى المخزن مجمّدًا حتى تُغلق الجلسة أو تُرحَّل. أغلق جلسات الجرد أو رحّلها قبل الاستعادة. / ` +
        `The file holds ${open} count session(s) that were never posted. Restoring brings them back exactly as they were when the file was taken, so every count recorded after that is lost and a full count keeps its warehouse frozen until it is closed or posted. Close or post the count sessions before restoring.`,
    ];
  }

  /// ───────────────────────────────────────────────────────── helpers

  private validate(file: BackupFile): void {
    if (!file || typeof file !== 'object' || file.format !== BACKUP_FORMAT) {
      throw new BadRequestException({ code: 'BACKUP_NOT_KAYAN', message: 'This file is not a KAYAN backup. Choose a file that was downloaded from the backup screen.' });
    }
    if (
      !Number.isInteger(file.version) ||
      file.version < 1 ||
      file.version > BACKUP_VERSION
    ) {
      throw new BadRequestException({ code: 'BACKUP_NEWER_VERSION', message: `This backup was written by a newer version of the program (format ${file.version}). Update the program first.` });
    }
    if (!file.tables || typeof file.tables !== 'object' || Array.isArray(file.tables)) {
      throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: 'The backup file has no tables in it.' });
    }
    if (file.rawTables !== undefined) {
      if (!file.rawTables || typeof file.rawTables !== 'object' || Array.isArray(file.rawTables)) {
        throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: 'The backup tables list is invalid; nothing was changed.' });
      }
      for (const [name, rows] of Object.entries(file.rawTables)) {
        // The exporter uses schema.table for add-on rows. Only those qualified
        // names are portable; restore still checks them against its database plan.
        if (!/^(?:plugin_[a-z0-9_]+\.)?[a-z_][a-z0-9_]*$/.test(name) || !Array.isArray(rows) || rows.some((row) => !isRow(row))) {
          throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: `The backup table "${name}" must contain a list of rows; nothing was changed.` });
        }
      }
    }
    if (file.addons !== undefined) {
      if (!file.addons || typeof file.addons !== 'object' || Array.isArray(file.addons)) {
        throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: 'The backup add-on versions are invalid; nothing was changed.' });
      }
      for (const [id, version] of Object.entries(file.addons)) {
        // An add-on's own id: lower case, digits, dashes and underscores
        // (`manufacturing_pro` is a real one). A stricter pattern here refused
        // a valid company file on the installed-build proof.
        if (!/^[a-z0-9][a-z0-9_-]*$/.test(id) || typeof version !== 'string') {
          throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: `The backup add-on entry "${id}" is invalid; nothing was changed.` });
        }
      }
    }
    if (file.skippedTables !== undefined) {
      if (!Array.isArray(file.skippedTables) || file.skippedTables.some((name) => typeof name !== 'string')) {
        throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: 'The list of tables this backup does not carry is invalid; nothing was changed.' });
      }
    }
    const supportedTables = new Set(TABLES.map((spec) => spec.model));
    for (const [name, rows] of Object.entries(file.tables)) {
      if (!Array.isArray(rows)) {
        throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: `The backup table "${name}" must contain a list of rows.` });
      }
      if (!supportedTables.has(name) && rows.length > 0) {
        throw new BadRequestException({ code: 'BACKUP_TABLE_UNSUPPORTED', message: `The backup contains data for unsupported table "${name}". Use a matching program version; nothing was changed.` });
      }
      for (const [index, row] of rows.entries()) {
        if (!isRow(row)) {
          throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: `The backup row ${index + 1} in table "${name}" must be a JSON object; nothing was changed.` });
        }
      }
    }
    // Counts are a manifest, not merely a preview. If a file is edited or
    // truncated into valid JSON, restoring fewer rows than its own manifest
    // promises would silently discard the current data. Legacy archives may
    // omit counts or zero-valued entries, but every declared count must agree.
    if (file.counts !== undefined) {
      if (!file.counts || typeof file.counts !== 'object' || Array.isArray(file.counts)) {
        throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: 'The backup row counts are invalid; nothing was changed.' });
      }
      for (const [name, count] of Object.entries(file.counts)) {
        if (!Number.isSafeInteger(count) || count < 0 ||
            !(Array.isArray(file.tables[name]) ? file.tables[name] : file.rawTables?.[name])
              || (file.tables[name] ?? file.rawTables?.[name])?.length !== count) {
          throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: `The backup row count for "${name}" does not match its data; nothing was changed.` });
        }
      }
    }
    if (!file.companyId || !file.companyCode || !file.createdAt) {
      throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: 'The backup is missing its company identity or creation date.' });
    }

    if (file.companyProfile !== undefined) {
      const profile = file.companyProfile;
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
        throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: 'The backup company profile is invalid.' });
      }
      if (
        typeof profile.nameEn !== 'string' || !profile.nameEn.trim() ||
        typeof profile.nameAr !== 'string' || !profile.nameAr.trim() ||
        typeof profile.currency !== 'string' || !/^[A-Z]{3}$/.test(profile.currency) ||
        typeof profile.timezone !== 'string' || !profile.timezone.trim()
      ) {
        throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: 'The backup company profile is missing its required fields.' });
      }
      for (const field of [
        'taxId', 'commercialRegistration', 'addressEn', 'addressAr',
        'phone', 'email', 'address',
      ] as const) {
        const value = profile[field];
        if (value !== null && typeof value !== 'string') {
          throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: `The backup company profile field "${field}" is invalid.` });
        }
      }

      if (profile.accountCodeScheme !== undefined && profile.accountCodeScheme !== 'LEGACY' && profile.accountCodeScheme !== 'EIGHT_DIGIT') {
        throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: 'The backup company profile has an unknown account code scheme.' });
      }

      if (profile.logoBase64 !== null) {
        if (
          typeof profile.logoBase64 !== 'string' ||
          profile.logoBase64.length > Math.ceil(LOGO_MAX_BYTES * 4 / 3) + 4 ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(profile.logoBase64)
        ) {
          throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: 'The backup company logo is not valid base64.' });
        }
        const data = Buffer.from(profile.logoBase64, 'base64');
        if (data.toString('base64') !== profile.logoBase64) {
          throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: 'The backup company logo is not valid base64.' });
        }
        const logo = validateLogo(data, profile.logoMime ?? '');
        const dimensions = logoDimensions(data, logo.mime);
        if (
          !dimensions || dimensions.width < 32 || dimensions.height < 32 ||
          dimensions.width > 2048 || dimensions.height > 2048
        ) {
          throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: 'The backup company logo must be between 32px and 2048px.' });
        }
      } else if (profile.logoMime !== null) {
        throw new BadRequestException({ code: 'BACKUP_FILE_INVALID', message: 'The backup company logo type is inconsistent.' });
      }
    }
  }

  private async lockBusinessTables(tx: Prisma.TransactionClient): Promise<void> {
    // Table names come from PostgreSQL itself, then are quoted as identifiers;
    // no request or archive content is interpolated into this statement.
    const tables = await tx.$queryRaw<Array<{ name: string }>>`
      SELECT c.relname::text AS name
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      ORDER BY c.relname
    `;
    if (tables.length === 0) throw new ServiceUnavailableException({ code: 'BACKUP_LOCK_BUSINESS_TABLES_E045', message: 'Cannot lock the company database; no business tables were found.' });
    const names = tables.map(({ name }) => `"public"."${name.replace(/"/g, '""')}"`).join(', ');
    await tx.$executeRawUnsafe(`LOCK TABLE ${names} IN SHARE ROW EXCLUSIVE MODE`);
  }

  private async countExisting(companyId: string, client: RestoreClient = this.prisma): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const spec of TABLES) {
      const rows = await this.readTable(client, spec, companyId);
      if (rows.length > 0) counts[spec.model] = rows.length;
    }
    const rawPlan = await this.rawPlanFor(client);
    for (const entry of rawPlan?.plan ?? []) {
      const n = await countRawRows(client as never, entry, companyId);
      if (n > 0) counts[entry.table] = n;
    }
    return counts;
  }

  private async deleteTable(
    client: RestoreClient,
    spec: TableSpec,
    companyId: string,
  ): Promise<void> {
    const delegate = this.delegate(client, spec.model);
    if (!delegate?.deleteMany) return;

    if (spec.model === 'salesInvoiceLine') {
      await client.salesInvoiceLine.updateMany({
        where: { invoice: { companyId } },
        data: { originalLineId: null },
      });
    } else if (spec.model === 'salesInvoice') {
      await client.salesInvoice.updateMany({
        where: { companyId },
        data: { originalInvoiceId: null },
      });
    } else if (spec.model === 'purchaseInvoiceLine') {
      await client.purchaseInvoiceLine.updateMany({
        where: { invoice: { companyId } },
        data: { originalLineId: null },
      });
    } else if (spec.model === 'purchaseInvoice') {
      await client.purchaseInvoice.updateMany({
        where: { companyId },
        data: { originalInvoiceId: null },
      });
    } else if (spec.model === 'account') {
      // No parentId nulling here. The whole chart goes in one DELETE, where
      // PostgreSQL checks the self-reference at the end of the statement.
      // An UPDATE of parentId would fire the eight-digit chart trigger on
      // every 4/6/8-digit account of an eight-digit company and abort the
      // transaction before the delete even ran.
    } else if (spec.model === 'branch') {
      await client.branch.updateMany({
        where: { companyId },
        data: { parentBranchId: null },
      }).catch(() => {});
    } else if (spec.model === 'quotation') {
      // Revisions point at one another. Break the chain before deleting so
      // the delete cannot fail on its own foreign key.
      await client.quotation.updateMany({
        where: { companyId },
        data: { revisionOfId: null },
      }).catch(() => {});
    }

    if (spec.scope === 'company') {
      await delegate.deleteMany({ where: { companyId } });
      return;
    }

    if (spec.companyWhere) {
      await delegate.deleteMany({ where: spec.companyWhere(companyId) });
      return;
    }

    const parent = this.delegate(client, spec.parent as string);
    const parents = (await parent.findMany({
      where: { companyId },
      select: { id: true },
    })) as Array<{ id: string }>;
    if (parents.length === 0) return;
    await delegate.deleteMany({
      where: { [spec.foreignKey as string]: { in: parents.map((row) => row.id) } },
    });
  }

  private async insertTable(
    client: RestoreClient,
    spec: TableSpec,
    rows: Array<Record<string, unknown>>,
    companyId: string,
    security: { actorUserId: string | null; actorIsSuperAdmin: boolean },
    skips: RestoreSkip[] = [],
  ): Promise<number> {
    const delegate = this.delegate(client, spec.model);
    if (!delegate?.createMany) {
      throw new ServiceUnavailableException({ code: 'BACKUP_INSERT_TABLE_E046', message: `Cannot restore table ${spec.model}; its database delegate is unavailable. Nothing was changed.`, params: { table: spec.model } });
    }

    rows = this.decodeBinaryFields(rows, spec.binaryFields);

    // Two fixes before writing. A company table gets its companyId back (the
    // file carries it, but this is what makes a restore into a repaired
    // database correct). Dates arrive as text and have to become dates again.
    let prepared = rows.map((row) => {
      const clean: Record<string, unknown> = { ...row };
      if (spec.scope === 'company' || ((spec.model === 'userProfilePhoto' || spec.model === 'itemImage') && 'companyId' in clean)) clean.companyId = companyId;
      // New cost fields default to the historical line value when a v1
      // purchase backup predates explicit landed-cost storage.
      if (spec.model === 'purchaseInvoice') {
        clean.landedCostAmount ??= '0';
        clean.landedCostCharges ??= [];
      }
      if (spec.model === 'purchaseInvoiceLine') {
        clean.landedCostAmount ??= '0';
        clean.inventoryCostTotal ??= clean.lineTotal ?? '0';
        clean.returnedCostTotal ??= '0';
      }
      if (spec.model === 'salesInvoiceLine') clean.returnedCostTotal ??= '0';
      // A JSON backup can restore company users and their role assignments,
      // but it can never grant installation-wide super-admin powers. Keep
      // that flag only for the currently authenticated account and only if it
      // already had that privilege on this installation.
      if (spec.model === 'user') {
        clean.isSuperAdmin =
          clean.id === security.actorUserId && security.actorIsSuperAdmin;
      }
      for (const [key, value] of Object.entries(clean)) {
        if (typeof value === 'string' && looksLikeDate(key, value)) {
          clean[key] = new Date(value);
        }
      }
      return clean;
    });

    if (
      (spec.model === 'rolePermission' || spec.model === 'userPermission') &&
      typeof client.permission?.findMany === 'function'
    ) {
      const targetPerms = (await client.permission.findMany({
        select: { id: true, code: true },
      })) as Array<{ id: string; code: string }>;
      const targetById = new Set(targetPerms.map((permission) => permission.id));
      const targetByCode = new Map(targetPerms.map((permission) => [permission.code, permission.id]));
      const assignmentField = spec.model === 'rolePermission' ? 'roleId' : 'userId';
      const seenPairs = new Set<string>();
      const remapped: Array<Record<string, unknown>> = [];
      const missingLegacyCodes: string[] = [];

      for (const row of prepared) {
        const assignmentId = String(row[assignmentField] ?? '');
        const sourcePermissionId = String(row.permissionId ?? '');
        const permissionCode =
          typeof row.permissionCode === 'string' ? row.permissionCode : null;
        const mappedPermissionId = permissionCode
          ? targetByCode.get(permissionCode)
          : targetById.has(sourcePermissionId)
            ? sourcePermissionId
            : undefined;

        if (!permissionCode && sourcePermissionId && !mappedPermissionId) {
          missingLegacyCodes.push(sourcePermissionId);
          continue;
        }
        // A newer backup can contain permissions the installed app does not
        // know yet. They are safely omitted rather than guessed by array
        // position and accidentally granted to the wrong role.
        if (!assignmentId || !mappedPermissionId) continue;
        const pairKey = `${assignmentId}:${mappedPermissionId}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        // Keep every other column (an explicit deny and its reason on a user
        // permission): dropping them turned a denied permission into an allow.
        // The file's own permissionCode/permissionId are dropped here; the
        // mapped permission of this installation takes their place.
        const rest = { ...row };
        delete rest.permissionCode;
        delete rest.permissionId;
        remapped.push({ ...rest, [assignmentField]: assignmentId, permissionId: mappedPermissionId });
      }

      if (missingLegacyCodes.length > 0) {
        throw new BadRequestException({ code: 'BACKUP_OLD_PERMISSIONS', message: 'This older backup does not include permission codes, and its permission IDs do not match this installation. ' +
            'Restore it on the original installation or create a new company JSON backup with a version that stores permission codes. Nothing was changed.' });
      }
      prepared = remapped;
    }

    // Prisma rejects columns that belonged to an older schema but no longer
    // exist. Filter each row against this generated client's scalar model
    // fields. Required fields and foreign keys are checked by PostgreSQL when
    // createMany runs inside the all-or-nothing restore transaction; any such
    // error rolls the complete restore back.
    const modelFields = this.scalarModelFields(spec.model);
    if (modelFields) {
      prepared = prepared.map((row) => {
        const clean: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(row)) {
          if (modelFields.has(key)) clean[key] = value;
        }
        return clean;
      });
    }

    const ordered = spec.selfReferencing
      ? parentsFirst(prepared, spec.selfReferenceField)
      : prepared;

    // In chunks, because a single statement with tens of thousands of rows
    // exceeds the parameter limit PostgreSQL accepts. The chunk is large
    // enough that a whole chart of accounts arrives in one statement, which
    // matters for the self-referencing tables: within one INSERT the foreign
    // key is checked after every row is in place.
    const size = 1000;
    let inserted = 0;
    for (let index = 0; index < ordered.length; index += size) {
      const chunk = ordered.slice(index, index + size);
      // A refusal inside a transaction aborts it, and PostgreSQL then answers
      // nothing but "current transaction is aborted" until it is rolled back to
      // a point before the failure. The savepoint is what makes the row-by-row
      // retry below possible at all.
      await this.savepoint(client, 'kayan_restore_batch', 'start');
      let wrote: number | null = null;
      let failure: unknown = null;
      try {
        wrote = (await delegate.createMany({ data: chunk, skipDuplicates: false })).count;
      } catch (error) {
        // A deadlock or a serialization failure is not about this row: the whole
        // transaction is gone, and the error filter turns it into a retry.
        if (isRetryableTransactionError(error)) throw error;
        failure = error;
      }
      if (failure === null && wrote !== null) {
        await this.savepoint(client, 'kayan_restore_batch', 'release');
        if (wrote !== chunk.length) {
          throw new ServiceUnavailableException({ code: 'BACKUP_INSERT_TABLE_E047', message: `The restored row count for ${spec.model} did not match the database result. Nothing was changed.`, params: { table: spec.model } });
        }
        inserted += wrote;
        continue;
      }
      await this.savepoint(client, 'kayan_restore_batch', 'rollback');
      // The database refused the batch. Writing it one row at a time says which
      // row it refused, and keeps every row it accepts: a legacy file repeats a
      // key that a rule added since then now holds unique, and refusing the
      // whole company over one repeated budget row would leave the person with
      // nothing they can do. A refusal that is not a uniqueness rule is a value
      // this program cannot store, and it is named rather than generalised. The
      // same row twice is a corrupt file, not an old one, and it is refused.
      for (const row of chunk) {
        await this.savepoint(client, 'kayan_restore_row', 'start');
        let rowFailure: unknown = null;
        try {
          await delegate.createMany({ data: [row], skipDuplicates: false });
        } catch (error) {
          rowFailure = error;
        }
        if (rowFailure === null) {
          await this.savepoint(client, 'kayan_restore_row', 'release');
          inserted += 1;
          continue;
        }
        await this.savepoint(client, 'kayan_restore_row', 'rollback');
        if (isRetryableTransactionError(rowFailure)) throw rowFailure;
        if (isPrimaryKeyClash(rowFailure)) {
          throw new RestoreRowRefused(spec.model, row, rowFailure, 'duplicate-row');
        }
        if (!isUniqueKeyClash(rowFailure)) {
          throw new RestoreRowRefused(spec.model, row, rowFailure);
        }
        this.noteSkippedRow(skips, spec.model, row, rowFailure);
      }
    }
    return inserted;
  }

  private scalarModelFields(model: string): Set<string> | null {
    const prismaWithDmmf = Prisma as unknown as {
      dmmf?: {
        datamodel?: {
          models?: Array<{
            name: string;
            fields: Array<{
              name: string;
              kind: string;
            }>;
          }>;
        };
      };
    };
    const dmmf = prismaWithDmmf.dmmf;
    const modelName = model.charAt(0).toUpperCase() + model.slice(1);
    const info = dmmf?.datamodel?.models?.find((candidate) => candidate.name === modelName);
    if (!info) return null;
    const scalar = info.fields.filter((field) => field.kind !== 'object');
    return new Set(scalar.map((field) => field.name));
  }
}

/// A unique-key refusal, whichever way Prisma's driver adapter wrapped it: the
/// Prisma code for a createMany, or the raw SQLSTATE on the adapter error.
function isUniqueKeyClash(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  if (code === 'P2002') return true;
  if (code === '23505') return true;
  const adapter = (error as {
    meta?: { driverAdapterError?: { cause?: { originalCode?: unknown; kind?: unknown } } };
    cause?: { originalCode?: unknown; kind?: unknown };
  } | null | undefined);
  const cause = adapter?.meta?.driverAdapterError?.cause ?? adapter?.cause;
  if (cause?.kind === 'UniqueConstraintViolation') return true;
  return cause?.originalCode === '23505';
}

/// A deadlock, a serialization failure or a transaction that was already
/// closed: the row is not the problem, and the error filter has its own
/// readable answer (retry), so the restore must not dress it up as a bad row.
function isRetryableTransactionError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  if (code === 'P2028' || code === 'P2024' || code === 'P2034') return true;
  const adapter = (error as {
    meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } };
    cause?: { originalCode?: unknown };
  } | null | undefined);
  const original = adapter?.meta?.driverAdapterError?.cause?.originalCode ?? adapter?.cause?.originalCode;
  return original === '40P01' || original === '40001';
}

/// The file repeats a row it already wrote: the same primary key twice. That is
/// a corrupt file rather than an old one, and the restore refuses it instead of
/// quietly keeping one of the two.
function isPrimaryKeyClash(error: unknown): boolean {
  const fields = driverAdapterConstraintFields(error);
  return fields.length === 1 && fields[0] === 'id';
}

/// The columns a unique key names, as the driver adapter reports them.
function driverAdapterConstraintFields(error: unknown): string[] {
  const meta = (error as {
    meta?: { driverAdapterError?: { cause?: { constraint?: { fields?: unknown } } } };
    cause?: { constraint?: { fields?: unknown } };
  } | null | undefined);
  const fields =
    meta?.meta?.driverAdapterError?.cause?.constraint?.fields ?? meta?.cause?.constraint?.fields;
  if (!Array.isArray(fields)) return [];
  return fields.map((field) => String(field).replace(/"/g, ''));
}

/// The database's own sentence for a refusal, dug out of whichever shape the
/// driver adapter wrapped it in. Prisma's own message is a call trace, so the
/// adapter's original text is preferred where it exists.
function databaseOriginalMessage(error: unknown): string {
  const seen = new Set<unknown>();
  const visit = (value: unknown, depth: number): string | null => {
    if (!value || typeof value !== 'object' || depth > 4 || seen.has(value)) return null;
    seen.add(value);
    const candidate = value as {
      originalMessage?: unknown;
      message?: unknown;
      meta?: { driverAdapterError?: { cause?: { originalMessage?: unknown } } };
      cause?: unknown;
    };
    const fromMeta = candidate.meta?.driverAdapterError?.cause?.originalMessage;
    if (typeof fromMeta === 'string') return fromMeta;
    const direct = candidate as { originalMessage?: unknown };
    if (typeof direct.originalMessage === 'string') return direct.originalMessage;
    const nested = visit(candidate.cause, depth + 1);
    if (nested) return nested;
    return typeof candidate.message === 'string' ? candidate.message : null;
  };
  return visit(error, 0) ?? '';
}

/// A value as the person would write it in the message.
function quoteValue(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  const text =
    typeof value === 'object' ? JSON.stringify(value) : String(value);
  const shown = text.length > 80 ? `${text.slice(0, 77)}...` : text;
  return `"${shown}"`;
}

/// Everything the restore logs or reports, without the data itself where the
/// data is not the point.
function errorText(error: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  const visit = (value: unknown, depth: number) => {
    if (!value || typeof value !== 'object' || depth > 3 || seen.has(value)) return;
    seen.add(value);
    const candidate = value as { message?: unknown; originalMessage?: unknown; cause?: unknown };
    if (typeof candidate.originalMessage === 'string') parts.push(candidate.originalMessage);
    else if (typeof candidate.message === 'string') parts.push(candidate.message);
    visit(candidate.cause, depth + 1);
  };
  visit(error, 0);
  return parts.join(' | ');
}

function isRow(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describe(counts: Record<string, number>): string {
  return Object.entries(counts)
    .map(([name, count]) => `${count} ${name}`)
    .join(', ');
}

/// Columns that hold a date. The names are matched by shape - anything ending
/// in "At", "Date" or "On" - rather than by a list that goes stale the moment
/// a model gains a column.
const DATE_SUFFIXES = ['At', 'Date', 'On'];

function looksLikeDate(key: string, value: string): boolean {
  if (!DATE_SUFFIXES.some((suffix) => key.endsWith(suffix))) return false;
  // An ISO-8601 timestamp, which is exactly what a backup writes.
  return /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?)?$/.test(
    value,
  );
}

/// Rows that point at another row of the same table are moved after the row
/// they point at: branch/account hierarchies and invoice/line return links.
function parentsFirst(
  rows: Array<Record<string, unknown>>,
  selfReferenceField?: string,
): Array<Record<string, unknown>> {
  const placed = new Set<string>();
  const remaining = [...rows];
  const out: Array<Record<string, unknown>> = [];

  let moved = true;
  while (remaining.length > 0 && moved) {
    moved = false;
    for (let index = remaining.length - 1; index >= 0; index -= 1) {
      const row = remaining[index];
      const parentId = selfReferenceField
        ? row[selfReferenceField]
        : row.parentId ?? row.parentBranchId;
      if (parentId === null || parentId === undefined || placed.has(String(parentId))) {
        placed.add(String(row.id));
        out.push(row);
        remaining.splice(index, 1);
        moved = true;
      }
    }
  }

  // A cycle - which the chart of accounts should never contain - leaves rows
  // here. They are appended rather than dropped: the database will refuse them
  // and the restore will say so, which is better than a silent partial file.
  return [...out, ...remaining];
}
