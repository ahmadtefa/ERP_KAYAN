import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { OMITTED, TABLES } from './backup.service';

/**
 * A company backup that omits a table is not a smaller backup - it is a
 * restore that either loses data or cannot run at all.
 *
 * Both happened. The inventory work added sixteen tables that carry a
 * companyId (`ItemBatch`, `WarehouseStockBalance`, `StorageLocation`, ...) and
 * never added them here, so:
 *
 *   * a downloaded file silently contained no batches, no expiry dates and no
 *     shelf balances; restoring it erased them, and
 *   * the restore transaction failed outright with P2003
 *     `update or delete on table "warehouses" violates foreign key constraint
 *     "warehouse_stock_balances_warehouseId_fkey"`, because the clearing phase
 *     deletes `warehouses` while rows in an unlisted table still point at them.
 *
 * The list is hand-maintained and will always be hand-maintained, because the
 * order matters (parents before dependants). This test is what makes forgetting
 * it a red build instead of a lost shop.
 */

const SCHEMA = readFileSync(join(__dirname, '..', '..', '..', 'prisma', 'schema.prisma'), 'utf8');

interface Model {
  name: string;
  delegate: string;
  hasCompanyId: boolean;
  body: string;
}

function models(): Model[] {
  const found: Model[] = [];
  const pattern = /model\s+(\w+)\s*\{([\s\S]*?)\n\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(SCHEMA)) !== null) {
    const name = match[1];
    const body = match[2];
    found.push({
      name,
      delegate: name.charAt(0).toLowerCase() + name.slice(1),
      hasCompanyId: /^\s*companyId\s+String/m.test(body),
      body,
    });
  }
  return found;
}

/**
 * Tables a company backup deliberately does not carry.
 *
 * Each entry names the reason, because "it is on the skip list" must never be
 * enough on its own.
 */
const NOT_PER_COMPANY_DATA: Record<string, string> = {
  // The installation itself: restoring one company's file must not rewrite the
  // identity or the code of the server it is restored into.
  company: 'the installation row; a backup restores a company, it does not replace it',
  // Global catalogues owned by the application, not by a company.
  permission: 'the application permission catalogue, recreated by the seed on every install',
  // Installation-local bookkeeping. Backup history describes files that sit on
  // this machine's disk, not portable company business data: restoring it into
  // another installation would describe files that are not there.
  backupRun: 'backup history describes files on this installation, not portable company data',
  // The add-on frame's bookkeeping. Which add-on is installed on this machine,
  // and which company was activated for it, is a licence record: a backup file
  // restores a company's books, and an activation key is re-entered for the
  // company it was signed for. The add-ons' own tables live in their own
  // schemas, which a company backup does not reach either.
  plugin: 'the add-on registry of this installation, not company business data',
  pluginCompany: 'add-on activation per company - a licence record, re-entered from its key',
  // Secrets. A backup file is a downloaded JSON document; it must never carry
  // refresh tokens or licence keys that could be replayed.
  refreshToken: 'live session secrets must never leave the database',
  licenseInstallation: 'the licence is bound to this machine, not to the company data',
  licenseKeyRecord: 'licence key material must never be written into a backup file',
  licenseSeatUsage: 'licence seat accounting belongs to this installation',
  licenseEvent: 'licence audit trail belongs to this installation',
  // The till sync revision and its tombstones are this installation's
  // bookkeeping: the numbers are handed out by triggers as rows are written, so
  // a restored company can never carry the same ones. Left out, a restored
  // office has no revision row, which makes every till take one full pull -
  // the correct answer for a machine whose office was rebuilt.
  posSyncState: 'the till revision trail belongs to this installation; a restored shop takes one full pull',
  posSyncTombstone: 'the till revision trail belongs to this installation; a restored shop takes one full pull',
};

describe('the company backup covers every table that belongs to a company', () => {
  const all = models();
  const listed = new Set(TABLES.map((spec) => spec.model));

  it('reads the schema it is guarding', () => {
    // A regex that quietly matches nothing would make every test below pass.
    expect(all.length).toBeGreaterThanOrEqual(70);
    expect(all.filter((model) => model.hasCompanyId).length).toBeGreaterThanOrEqual(45);
  });

  it('names only models that exist in the schema', () => {
    const known = new Set(all.map((model) => model.delegate));
    const invented = [...listed].filter((model) => !known.has(model));
    expect(invented).toEqual([]);
  });

  it('carries every company-scoped table, or says why not', () => {
    const missing = all
      .filter((model) => model.hasCompanyId && !listed.has(model.delegate))
      .filter((model) => !(model.delegate in NOT_PER_COMPANY_DATA))
      .map((model) => `${model.delegate} (${model.name})`);

    expect(missing).toEqual([]);
  });

  it('keeps the tables it was fixed to include', () => {
    // Named one by one: a reviewer reading this spec should be able to see the
    // data whose loss this file exists to prevent.
    for (const model of [
      'itemBatch', // expiry dates and per-lot cost
      'warehouseStockBalance', // the shelf book the reports read
      'storageLocation',
      'itemWarehouseSetting',
      'itemCostHistory',
      'userWarehouseAccess',
      'stockTakeSession',
      'stockTakeLine',
      'notification',
      'notificationSetting',
      'approvalPolicy',
      'approvalLevel',
      'approvalDecision',
      'printPriceSetting',
      'quotationTermTemplate',
      'quotationColumnTemplate',
      'budget',
      'stockDocumentCreationRequest',
      'stockTransfer',
      'stockTransferLine',
      'stockTransferAction',
      'orderCreationRequest',
      'userProfilePhoto',
      'posReturn', // a till return and the credit note it became
    ]) {
      expect(listed).toContain(model);
    }
  });

  it('lists a child table after the table it hangs from', () => {
    // Restore inserts in this order and clears in reverse, so a child listed
    // before its parent would be deleted after it - a foreign-key failure at
    // the end of a long restore.
    const position = new Map(TABLES.map((spec, index) => [spec.model, index]));
    for (const spec of TABLES) {
      if (spec.scope !== 'child' || !spec.parent) continue;
      const parentAt = position.get(spec.parent);
      const childAt = position.get(spec.model);
      expect(parentAt).toBeDefined();
      expect(childAt).toBeGreaterThan(parentAt as number);
    }
  });


  it('keeps every table after the tables its foreign keys point at', () => {
    // The order is not decoration: the restore clears the company by walking the list BACKWARDS and
    // writes it by walking it forwards, so a table must come after everything it points at. Only the
    // relations the Prisma schema declares were checked before, and a constraint added by raw SQL in
    // a migration is invisible there: `sales_invoices."posDeviceId"` points at `pos_devices` (added
    // in 20261205180000_pos_devices) while the invoice was listed first. A shop that had sold on a
    // till could then not restore its own backup: the clearing phase deleted `pos_devices` while its
    // invoice still pointed at it, and PostgreSQL refused with
    // `update or delete on table "pos_devices" violates foreign key constraint
    //  "sales_invoices_posDeviceId_fkey"`. Reading the migrations is what makes the next such
    // constraint a red build instead of a backup that will not restore.
    const migrationsDir = join(__dirname, '..', '..', '..', 'prisma', 'migrations');
    const physicalToDelegate = new Map<string, string>();
    for (const model of models()) {
      const map = model.body.match(/@@map\("(\w+)"\)/);
      physicalToDelegate.set(map ? map[1] : model.name, model.delegate);
    }
    const position = new Map(TABLES.map((spec, index) => [spec.model, index]));
    const pairs: Array<{ child: string; parent: string; where: string }> = [];
    for (const name of readdirSync(migrationsDir)) {
      const file = join(migrationsDir, name, 'migration.sql');
      if (!existsSync(file)) continue;
      const sql = readFileSync(file, 'utf8');
      for (const match of sql.matchAll(/ALTER TABLE "(\w+)"[\s\S]{0,400}?FOREIGN KEY[^;]*?REFERENCES "(\w+)"/g)) {
        pairs.push({ child: match[1], parent: match[2], where: name });
      }
      for (const table of sql.matchAll(/CREATE TABLE "(\w+)" \(([\s\S]*?)\n\);/g)) {
        for (const match of table[2].matchAll(/FOREIGN KEY[^,]*?REFERENCES "(\w+)"/g)) {
          pairs.push({ child: table[1], parent: match[1], where: name });
        }
      }
    }
    // A file the schema no longer knows was dropped later; it cannot be restored anyway.
    expect(pairs.length).toBeGreaterThan(100);
    const outOfOrder = pairs
      .map(({ child, parent, where }) => ({
        child: physicalToDelegate.get(child),
        parent: physicalToDelegate.get(parent),
        where,
        pair: `${child} -> ${parent}`,
      }))
      .filter((row) => row.child && row.parent && row.child !== row.parent)
      .filter((row) => position.has(row.child as string) && position.has(row.parent as string))
      .filter((row) => (position.get(row.parent as string) as number) > (position.get(row.child as string) as number))
      .map((row) => `${row.pair} (${row.where})`);
    expect(outOfOrder).toEqual([]);
  });

  it('never lists a table it also declares omitted', () => {
    // `backupRun` was in both lists: the file carried the rows while the
    // OMITTED map said they were left out. Whichever list is right, saying
    // both is a file that contradicts its own manifest - so the two must not
    // overlap. (It belongs in TABLES: the reset safety backup needs it, and
    // `backupRun.sizeBytes` is the schema's only BigInt, which is why the
    // safety backup has to serialise BigInt explicitly.)
    const contradictions = TABLES.filter((spec) => spec.model in OMITTED).map(
      (spec) => spec.model,
    );
    expect(contradictions).toEqual([]);
  });

  it('does not carry secrets', () => {
    for (const secret of ['refreshToken', 'licenseKeyRecord', 'licenseSeatUsage']) {
      expect(listed.has(secret)).toBe(false);
    }
  });
});
