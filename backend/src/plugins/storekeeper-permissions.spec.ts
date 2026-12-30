import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseManifest, pickerPermissionsByRoute, storekeeperCodesFor } from './plugin-manifest';
import { ROLE_CATALOGUE } from '../../prisma/role-catalogue';

/**
 * The storekeeper's warehouse screens, in the program and in every add-on.
 *
 * The owner's report was plain: he installed add-ons and a storekeeper saw no
 * permission of theirs at all. Two things had to be true for him to be right
 * and the add-ons to be wrong: the add-on's permissions have to name the
 * warehouse work it does, and the role has to receive them without anybody
 * ticking a box.
 *
 * These cases read the packages that ship - their own manifests, from the
 * add-ons folder - so a version that renames a permission or forgets to name a
 * screen fails here rather than on the owner's machine.
 */
const repoRoot = join(__dirname, '..', '..', '..');
const ADDONS = ['agriculture', 'manufacturing', 'manufacturing-pro', 'dairy', 'maintenance'];

function manifestOf(id: string) {
  return parseManifest(JSON.parse(readFileSync(join(repoRoot, 'addons', id, 'manifest.json'), 'utf8')));
}

describe('the storekeeper role covers the warehouse screens', () => {
  it('holds the core warehouse work: vouchers, transfers, counts and settlement', () => {
    const storekeeper = ROLE_CATALOGUE.find((role) => role.code === 'STOREKEEPER');
    expect(storekeeper).toBeDefined();
    const held = new Set(storekeeper!.permissions);
    // The owner's list, one line each: receipt and issue vouchers, transfers,
    // counts, settlement. Approving stays with somebody else.
    for (const code of [
      'inventory.stock.voucher.create',
      'inventory.stock.voucher.post',
      'inventory.transfer.create',
      'inventory.transfer.dispatch',
      'inventory.transfer.receive',
      'inventory.stocktake.read',
      'inventory.stocktake.count',
      'inventory.stocktake.create',
      'inventory.stocktake.post',
      'inventory.stock.adjust',
      'inventory.writeoff.create',
      'inventory.batches.receive',
      'inventory.batches.issue',
    ]) {
      expect(held.has(code)).toBe(true);
    }
    // An approval is not his: the two that would let him approve his own count.
    expect(held.has('inventory.stocktake.approve')).toBe(false);
    expect(held.has('inventory.stock.approve')).toBe(false);
  });

  it('is given each add-on’s warehouse screens, including the ones that do not say stock', () => {
    const expected: Record<string, string[]> = {
      agriculture: [
        'plugin.agriculture.supplies.issue',
        'plugin.agriculture.supplies.return',
        'plugin.agriculture.cycles.read',
      ],
      manufacturing: ['plugin.manufacturing.stock.consume'],
      'manufacturing-pro': [
        'plugin.manufacturing-pro.stock.issue',
        'plugin.manufacturing-pro.stock.receipt',
      ],
      // The dairy's feed issue says nothing about stock in its code, which is
      // exactly the one a guess by name missed.
      dairy: ['plugin.dairy.feed.manage', 'plugin.dairy.stock.issue'],
      maintenance: [
        'plugin.maintenance.stock.move',
        'plugin.maintenance.stock.issue',
        'plugin.maintenance.stock.return',
      ],
    };
    for (const id of ADDONS) {
      const codes = storekeeperCodesFor(manifestOf(id));
      expect({ id, codes }).toEqual({ id, codes: expect.arrayContaining(expected[id]) });
    }
  });

  it('refuses a package that names a permission it never declares', () => {
    const manifest = JSON.parse(
      readFileSync(join(repoRoot, 'addons', 'maintenance', 'manifest.json'), 'utf8'),
    );
    manifest.storekeeperPermissions = ['plugin.maintenance.stock.move', 'plugin.maintenance.invented'];
    expect(() => parseManifest(manifest)).toThrow(/مش من صلاحيات الإضافة المعلنة/);
  });

  it('keeps the old name-based grant for a package that does not name its screens', () => {
    const manifest = parseManifest(
      JSON.parse(readFileSync(join(repoRoot, 'addons', 'agriculture', 'manifest.json'), 'utf8')),
    );
    const withoutList = { ...manifest, storekeeperPermissions: [] };
    const codes = storekeeperCodesFor(withoutList);
    expect(codes).toContain('plugin.agriculture.supplies.issue');
    expect(codes).not.toContain('plugin.agriculture.lands.manage');
  });
});

describe('a grant that a newer package renamed keeps opening its screen', () => {
  it('accepts the old grant for the supplies forms the agriculture package moved', () => {
    // The two codes the agriculture package moved from `expenses.manage`, read
    // from the package that ships so a later rename is caught here.
    const manifest = parseManifest(
      JSON.parse(readFileSync(join(repoRoot, 'addons', 'agriculture', 'manifest.json'), 'utf8')),
    );
    const supplies = (manifest.screens ?? [])
      .filter((screen) => screen.id === 'issue-supply' || screen.id === 'return-supply')
      .map((screen) => screen.permission);
    expect(supplies).toEqual([
      'plugin.agriculture.supplies.issue',
      'plugin.agriculture.supplies.return',
    ]);
  });
});

describe('a dropdown on a form is readable by whoever may open the form', () => {
  it('names the screen permission beside each picker route the packages declare', () => {
    // The storekeeper's own report: the cycle picker on the supplies issue
    // screen was there and could not be used, because the list behind it wanted
    // the lands permission. Whoever may issue may read the cycles to issue to.
    const manifest = parseManifest(
      JSON.parse(readFileSync(join(repoRoot, 'addons', 'agriculture', 'manifest.json'), 'utf8')),
    );
    const byRoute = pickerPermissionsByRoute(manifest);
    expect(byRoute.get('choices/cycles')).toEqual(
      expect.arrayContaining(['plugin.agriculture.supplies.issue', 'plugin.agriculture.harvests.manage']),
    );
    expect(byRoute.get('choices/raw-warehouses')).toEqual(
      expect.arrayContaining(['plugin.agriculture.supplies.issue']),
    );
  });

  it('covers every add-on that ships a picker', () => {
    const expected: Record<string, string> = {
      manufacturing: 'choices/finished-warehouses',
      'manufacturing-pro': 'choices/raw-warehouses',
      dairy: 'choices/animals',
      maintenance: 'choices/raw-warehouses',
    };
    for (const [id, route] of Object.entries(expected)) {
      const byRoute = pickerPermissionsByRoute(manifestOf(id));
      expect({ id, routes: [...byRoute.keys()] }).toEqual({
        id,
        routes: expect.arrayContaining([route]),
      });
    }
  });
});
