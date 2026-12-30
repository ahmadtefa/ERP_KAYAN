import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';

import { parseManifest } from './plugin-manifest';

/**
 * The agriculture add-on as it actually ships, on a real PostgreSQL engine with
 * two companies in the same database.
 *
 * The package's own manifest and code are loaded from `addons/agriculture`, and
 * its migration runs on PGlite, so the SQL the add-on will run on a customer's
 * installation is the SQL exercised here. The program is stubbed at its stock
 * door and its item lookup; the stub records what it was asked for, which is how
 * these cases prove the harvest reaches the store as a real stock movement and
 * that the add-on asks for no accounting entry of its own.
 */
const addonDir = join(__dirname, '..', '..', '..', 'addons', 'agriculture');

interface Route {
  method: string;
  path: string;
  permission: string;
  handler: (context: unknown) => Promise<unknown>;
}

function loadAddon() {
  const manifest = parseManifest(JSON.parse(readFileSync(join(addonDir, 'manifest.json'), 'utf8')));
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const code = require(join(addonDir, 'plugin.js')) as {
    activate: (context: { pluginId: string; schema: string; logger: { log: () => void } }) => { routes: Route[] };
  };
  const activation = code.activate({
    pluginId: manifest.id,
    schema: 'plugin_agriculture',
    logger: { log: () => undefined },
  });
  return { manifest, routes: activation.routes };
}

const addon = loadAddon();

function route(path: string, method = 'POST'): Route {
  const found = addon.routes.find((entry) => entry.path === path && entry.method === method);
  if (!found) throw new Error(`the add-on has no ${method} ${path}`);
  return found;
}

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';

const WHEAT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COTTON = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SERVICE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const FERTILIZER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

/** What the item card says a unit sells for. */
const SALE_PRICES: Record<string, string> = {
  [WHEAT]: '18.0000',
  [COTTON]: '30.0000',
};

/** What the store's own valuation puts on a unit of each item. */
const UNIT_COSTS: Record<string, string> = {
  [WHEAT]: '12.5000',
  [COTTON]: '20.0000',
  [FERTILIZER]: '25.0000',
};

interface StubItem {
  code: string;
  nameAr: string;
  isStockTracked: boolean;
}

const ITEMS: Record<string, StubItem> = {
  [WHEAT]: { code: 'CR-001', nameAr: 'قمح', isStockTracked: true },
  [COTTON]: { code: 'CR-002', nameAr: 'قطن', isStockTracked: true },
  [SERVICE]: { code: 'SRV-1', nameAr: 'خدمة حرث', isStockTracked: false },
  [FERTILIZER]: { code: 'IN-014', nameAr: 'سماد يوريا', isStockTracked: true },
};

function adapter(db: PGlite) {
  return {
    rows: async (text: string, params: unknown[] = []) => {
      const result = await db.query(text, params);
      return result.rows as Record<string, unknown>[];
    },
    run: async (text: string, params: unknown[] = []) => {
      const result = await db.query(text, params);
      return result.affectedRows ?? 0;
    },
  };
}

describe('the agriculture add-on on a real database', () => {
  let db: PGlite;
  let query: ReturnType<typeof adapter>;
  let stockCalls: {
    reason: string;
    reclass?: string;
    warehouseId?: string;
    idempotencyKey?: string;
    lines: { itemId: string; quantity: string; unitCost?: string }[];
  }[];
  let journalCalls: {
    description?: string;
    entryDate?: string;
    lines: { accountRole?: string; accountCode?: string; debit?: string; credit?: string }[];
  }[];
  let refuseStock: boolean;
  let refuseCashBox: boolean;
  let refuseJournal: boolean;

  const core = {
    // The farm pays from a box: every case below starts with one bound to the
    // account its settings name, exactly as a real company would.
    findCashBox: async (code: string) => (refuseCashBox ? null : { id: 'box-1', code: `BOX-${code}`, nameAr: 'خزنة' }),
    findItem: async (id: string) => {
      const item = ITEMS[id];
      if (!item) throw new Error('الصنف المختار مش موجود في شركة الجلسة الحالية.');
      return {
        id,
        code: item.code,
        nameAr: item.nameAr,
        nameEn: item.code,
        unit: 'كجم',
        salePrice: SALE_PRICES[id] ?? '0.0000',
        isStockTracked: item.isStockTracked,
        requiresBatch: false,
      };
    },
    findWarehouse: async (nameOrCode: string) => {
      if (nameOrCode !== 'WH-1' && nameOrCode !== 'مخزن المستلزمات') {
        throw new Error(`مفيش مخزن بالكود «${nameOrCode}» في الفرع الحالي.`);
      }
      return {
        id: '77777777-7777-4777-8777-777777777777',
        code: 'WH-1',
        nameAr: 'مخزن المستلزمات',
        nameEn: 'Supplies',
      };
    },
    postJournal: async (request: {
      description?: string;
      entryDate: string;
      lines: { accountRole?: string; accountCode?: string; debit?: string; credit?: string }[];
    }) => {
      journalCalls.push(request);
      if (refuseJournal) {
        refuseJournal = false;
        throw new Error('حساب التكلفة مش موجود في دليل حسابات الشركة.');
      }
      return {
        id: '88888888-8888-4888-8888-888888888888',
        number: `JV-${journalCalls.length}`,
        status: 'posted' as const,
        needsApproval: false,
        totalDebit: '0.0000',
        totalCredit: '0.0000',
      };
    },
    adjustStock: async (request: {
      reason: string;
      reclass?: string;
      warehouseId?: string;
      idempotencyKey?: string;
      lines: { itemId: string; quantity: string; unitCost?: string }[];
    }) => {
      stockCalls.push(request);
      if (refuseStock) {
        refuseStock = false;
        throw new Error('البرنامج رفض ترحيل حركة المخزون: المخزن مقفول في الفترة.');
      }
      return {
        documentId: '99999999-9999-4999-8999-999999999999',
        documentNumber: `ADJ-${stockCalls.length}`,
        value: '0.0000',
        lines: request.lines.map((line) => {
          const unit = UNIT_COSTS[line.itemId] ?? '0.0000';
          return {
            itemId: line.itemId,
            unitCost: unit,
            totalCost: (Math.abs(Number(line.quantity)) * Number(unit)).toFixed(4),
          };
        }),
        reclassJournalId: null,
        reclassJournalNumber: null,
        reclassStatus: 'none' as const,
      };
    },
  };

  const fail = (message: string): never => {
    throw new Error(message);
  };

  /** The entries the harvest wrote: the only ones that name an account by role. */
  const capitalisations = () =>
    journalCalls.filter((entry) => entry.lines.some((line) => line.accountRole === 'inventoryDifference'));
  const debits = (entry: (typeof journalCalls)[number]) =>
    entry.lines.reduce((total, line) => total + Number(line.debit ?? 0), 0);
  const credits = (entry: (typeof journalCalls)[number]) =>
    entry.lines.reduce((total, line) => total + Number(line.credit ?? 0), 0);

  const call = async (
    path: string,
    body: Record<string, unknown> = {},
    companyId = COMPANY_A,
    method = 'POST',
  ): Promise<Record<string, unknown>> => {
    await db.exec(`SET kayan.company_id = '${companyId}'`);
    const handler = route(path, method);
    return (await handler.handler({
      db: query,
      core,
      body,
      query: {},
      params: {},
      companyId,
      user: { userId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
      fail,
      logger: { log: () => undefined },
    })) as Record<string, unknown>;
  };

  beforeAll(async () => {
    db = new PGlite();
    await db.exec('CREATE SCHEMA plugin_agriculture');
    await db.exec('CREATE TABLE IF NOT EXISTS public.companies (id uuid PRIMARY KEY, code text)');
    await db.exec('CREATE TABLE IF NOT EXISTS public.users (id uuid PRIMARY KEY, "companyId" uuid)');
    await db.exec(`INSERT INTO public.companies (id, code) VALUES ('${COMPANY_A}', 'A'), ('${COMPANY_B}', 'B')`);
    await db.exec('SET search_path TO plugin_agriculture, public');
    await db.exec(`SET kayan.company_id = '${COMPANY_A}'`);
    for (const migration of [...addon.manifest.migrations].sort()) {
      await db.exec(readFileSync(join(addonDir, 'migrations', migration), 'utf8'));
    }
    query = adapter(db);
    // Activation fills a farm's accounts from its chart; the test company starts
    // the same way, so every case below posts through the codes it names.
    await db.exec(
      `INSERT INTO settings_all (company_id, labor_account, water_account, equipment_account,
                                 seeds_account, other_account, cash_account, accrual_account)
            VALUES ('${COMPANY_A}', '5101', '5102', '5103', '5104', '5105', '01010101', '2101')`,
    );
  }, 120_000);

  afterAll(async () => {
    await db.close();
  });

  beforeEach(() => {
    stockCalls = [];
    journalCalls = [];
    refuseStock = false;
    refuseCashBox = false;
    refuseJournal = false;
  });

  it('declares the screens, the capabilities and the routes the frame needs', () => {
    expect(addon.manifest.id).toBe('agriculture');
    expect(addon.manifest.coreCapabilities).toEqual(['masterdata.read', 'stock.adjust', 'journal.post']);
    // The journal door exists for one thing only: carrying the cycle's cost into
    // stock when the farm turns that on. With the switch off - the default - the
    // add-on posts nothing at all, which the harvest case below proves.
    const declared = new Set((addon.manifest.permissions ?? []).map((permission) => permission.code));
    for (const entry of addon.routes) {
      expect(declared.has(entry.permission)).toBe(true);
    }
    for (const screen of addon.manifest.screens) {
      if (!screen.permission) continue;
      const method = screen.type === 'form' ? 'POST' : 'GET';
      expect(addon.routes.some((entry) => entry.path === screen.endpoint && entry.method === method)).toBe(true);
    }
    expect(addon.manifest.screens.map((screen) => screen.id)).toEqual([
      'lands',
      'new-land',
      'cycles',
      'new-cycle',
      'add-expense',
      'expenses',
      'labor-kinds',
      'add-labor-kind',
      'harvest',
      'harvests',
      'cycle-supplies',
      'issue-supply',
      'return-supply',
      'land-rents',
      'add-rent',
      'recalc-rent',
      'report-cycles',
      'report-labor',
      'apply-overhead',
      'harvest-alerts',
      'report-seasons',
      'settings',
    ]);
  });

  it('records a piece of land once, with its own unit of area', async () => {
    const created = (await call('lands', { nameAr: 'أرض المروة الشرقية', area: '12.5', areaUnit: 'فدان' })) as {
      item: Record<string, string>;
    };
    expect(created.item).toMatchObject({ nameAr: 'أرض المروة الشرقية', area: '12.5000', areaUnit: 'فدان' });
    await expect(call('lands', { nameAr: 'أرض المروة الشرقية', area: '3', areaUnit: 'فدان' })).rejects.toThrow(
      /مسجلة بالفعل/,
    );
    await expect(call('lands', { nameAr: 'أرض تانية', area: '0', areaUnit: 'فدان' })).rejects.toThrow(/أكبر من صفر/);
  });

  it('opens a crop cycle on that land and refuses one on land nobody registered', async () => {
    await expect(
      call('cycles', { landName: 'أرض مش موجودة', cropItemId: WHEAT, plantedOn: '2026-11-01' }),
    ).rejects.toThrow(/مفيش أرض بالاسم/);
    await expect(
      call('cycles', { landName: 'أرض المروة الشرقية', cropItemId: SERVICE, plantedOn: '2026-11-01' }),
    ).rejects.toThrow(/مش صنف مخزون/);

    const created = (await call('cycles', {
      landName: 'أرض المروة الشرقية',
      cropItemId: WHEAT,
      plantedOn: '2026-11-01',
      expectedHarvestOn: '2027-04-15',
    })) as { item: Record<string, string> };
    expect(created.item.number).toBe('AG-000001');
    expect(created.item).toMatchObject({ landName: 'أرض المروة الشرقية', cropName: 'قمح', status: 'PLANTED' });
  });

  it('adds the cycle cost up from its own expenses, by kind', async () => {
    await call('cycles/expenses', {
      cycleNumber: 'AG-000001',
      kind: 'LABOR',
      laborKind: 'زراعة',
      description: 'عمالة حرث',
      amount: '4000',
    });
    await call('cycles/expenses', { cycleNumber: 'AG-000001', kind: 'WATER', amount: '1500', expenseDate: '2026-11-20' });
    await call('cycles/expenses', { cycleNumber: 'AG-000001', kind: 'SEEDS', amount: '2500' });

    const report = (await call('reports/cycles', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    expect(report.items).toHaveLength(1);
    expect(report.items[0]).toMatchObject({
      number: 'AG-000001',
      laborCost: '4000.0000',
      waterCost: '1500.0000',
      inputsCost: '2500.0000',
      equipmentCost: '0.0000',
      totalCost: '8000.0000',
    });
  });

  it('takes the harvest into the store as a stock movement, with no entry of its own', async () => {
    // A harvest lands in the store the farm named, so the farm names it first.
    await call('settings', { finishedWarehouse: 'WH-1' });
    const harvested = (await call('cycles/harvests', {
      cycleNumber: 'AG-000001',
      quantity: '1600',
      harvestDate: '2027-04-20',
    })) as { item: Record<string, string> };

    expect(stockCalls).toHaveLength(1);
    // A real receipt of the crop into the store...
    expect(stockCalls[0].lines).toEqual([{ itemId: WHEAT, quantity: '1600.0000' }]);
    // ...and no reclassification to work in progress, because the add-on never
    // debited work in progress for this crop: the program's own document is the
    // whole entry.
    expect(stockCalls[0].reclass).toBe('none');
    // ...into the store the farm named in its settings, not into whatever store
    // happened to be the branch default that day.
    expect(stockCalls[0].warehouseId).toBe('77777777-7777-4777-8777-777777777777');
    // With the switch off (the default) the harvest posts no entry of its own:
    // the only entries here are the three expenses recorded before it.
    expect(capitalisations()).toHaveLength(0);
    expect(harvested.item.stockDocument).toBe('ADJ-1');
    expect(harvested.item.harvestedQty).toBe('1600.0000');
    // 8000 of expenses over 1600 harvested units: the cost the farm actually paid.
    expect(harvested.item.unitCost).toBe('5.0000');

    const stored = await query.rows('SELECT status, harvested_qty::text AS qty FROM cycles WHERE number = $1', [
      'AG-000001',
    ]);
    expect(stored[0]).toEqual({ status: 'HARVESTED', qty: '1600.0000' });
  });

  it('says the program refused, and records nothing, when the store refuses the harvest', async () => {
    // A harvest lands in the store the farm named, so the farm names it first.
    await call('settings', { finishedWarehouse: 'WH-1' });
    refuseStock = true;
    await expect(call('cycles/harvests', { cycleNumber: 'AG-000001', quantity: '10' })).rejects.toThrow(
      /البرنامج رفض تسجيل الحصاد/,
    );
    const harvests = await query.rows('SELECT count(*)::int AS n FROM cycle_harvests');
    expect(harvests[0].n).toBe(1);
  });

  it('keeps every company to its own land, cycles and numbers', async () => {
    // Company B cannot see company A's land, so it cannot open a cycle on it.
    await expect(
      call('cycles', { landName: 'أرض المروة الشرقية', cropItemId: COTTON, plantedOn: '2026-12-01' }, COMPANY_B),
    ).rejects.toThrow(/مفيش أرض بالاسم/);
    expect((await call('lands', {}, COMPANY_B, 'GET')) as { items: unknown[] }).toEqual({ items: [] });
    expect((await call('cycles', {}, COMPANY_B, 'GET')) as { items: unknown[] }).toEqual({ items: [] });
    expect((await call('reports/cycles', {}, COMPANY_B, 'GET')) as { items: unknown[] }).toEqual({ items: [] });

    // Company B's first cycle is number one, not number two.
    await call('lands', { nameAr: 'أرض تانية', area: '5', areaUnit: 'فدان' }, COMPANY_B);
    const b = (await call(
      'cycles',
      { landName: 'أرض تانية', cropItemId: COTTON, plantedOn: '2026-12-02' },
      COMPANY_B,
    )) as { item: Record<string, string> };
    expect(b.item.number).toBe('AG-000001');

    // The same number in the two companies is two different cycles: asking for
    // AG-000001 as company B answers with company B's own cotton cycle, never
    // with company A's wheat one.
    await call('settings', { finishedWarehouse: 'WH-1' }, COMPANY_B);
    const bHarvest = (await call(
      'cycles/harvests',
      { cycleNumber: 'AG-000001', quantity: '20' },
      COMPANY_B,
    )) as { item: Record<string, string> };
    expect(bHarvest.item.cropName).toBe('قطن');

    // And a number that only company A could have answers nothing for B.
    await expect(
      call('cycles/expenses', { cycleNumber: 'AG-000009', kind: 'LABOR', laborKind: 'زراعة', amount: '100' }, COMPANY_B),
    ).rejects.toThrow(/مفيش دورة زراعية بالرقم/);
  });

  it('keeps harvest valuation off until the farm asks for it, and refuses a code that is not an account', async () => {
    const listed = (await call('settings', { finishedWarehouse: 'WH-1',}, COMPANY_A, 'GET')) as { items: Record<string, unknown>[] };
    // The one settings screen is a form, so the read answers with the values the
    // form posts back: a switch that is off, and every account box empty.
    expect(listed.items[0]).toMatchObject({
      harvestAtCost: false,
      areaUnit: 'فدان',
      reportPeriod: 'ALL',
    });
    // Activation fills the account boxes from the chart, so they open with a
    // code rather than empty: an empty picker would wipe them on the next save.
    expect(String(listed.items[0].laborAccount)).toMatch(/^\d+$/);
    expect(String(listed.items[0].cashAccount)).toMatch(/^\d+$/);

    await expect(call('settings', { finishedWarehouse: 'WH-1', harvestAtCost: true, laborAccount: 'عمالة' })).rejects.toThrow(
      /لازم يكون أرقام دليل الحسابات/,
    );
    const saved = (await call('settings', { finishedWarehouse: 'WH-1',
      harvestAtCost: true,
      laborAccount: '5101',
      waterAccount: '5102',
      equipmentAccount: '5103',
      seedsAccount: '5104',
      otherAccount: '5105',
    })) as { item: Record<string, unknown> };
    expect(saved.item).toMatchObject({ harvestAtCost: true, harvestAtCostLabel: 'مفعّل', laborAccount: '5101' });
  });

  it('keeps an account the screen was not given, instead of wiping it', async () => {
    // Activation fills these from the chart; opening the screen and pressing
    // save without touching a picker must leave them as they are.
    await call('settings', { finishedWarehouse: 'WH-1',
      harvestAtCost: true,
      laborAccount: '5201',
      waterAccount: '5202',
      cashAccount: '01010102',
    });
    const after = (await call('settings', { finishedWarehouse: 'WH-1', harvestAtCost: true, overheadMonthly: '10' })) as {
      item: Record<string, unknown>;
    };
    expect(after.item).toMatchObject({
      laborAccount: '5201',
      waterAccount: '5202',
      cashAccount: '01010102',
    });
    // Back to the codes and the switch the rest of the file works with.
    await call('settings', { finishedWarehouse: 'WH-1',
      harvestAtCost: true,
      laborAccount: '5101',
      waterAccount: '5102',
      cashAccount: '01010101',
    });
  });

  it('carries the cycle cost into stock when the switch is on, once per expense', async () => {
    await call('settings', { finishedWarehouse: 'WH-1', harvestAtCost: true });
    // A fresh cycle on its own land, so the cost of the first one is untouched.
    await call('lands', { nameAr: 'أرض الغربي', area: '8', areaUnit: 'فدان' });
    const cycle = (await call('cycles', {
      landName: 'أرض الغربي',
      cropItemId: COTTON,
      plantedOn: '2026-12-05',
    })) as { item: { number: string } };
    const number = cycle.item.number;
    await call('cycles/expenses', { cycleNumber: number, kind: 'LABOR', laborKind: 'حصاد', amount: '3000' });
    await call('cycles/expenses', { cycleNumber: number, kind: 'WATER', amount: '1000' });

    const harvested = (await call('cycles/harvests', { cycleNumber: number, quantity: '500' })) as {
      item: Record<string, string>;
    };

    // One entry, balanced: the stock difference the program's own document
    // credits is debited, and the two expense accounts the farm named are
    // credited with their own share.
    const carried = capitalisations();
    expect(carried).toHaveLength(1);
    expect(carried[0].lines).toEqual([
      { accountRole: 'inventoryDifference', debit: '4000.0000', description: expect.any(String) },
      { accountCode: '5101', credit: '3000.0000', description: expect.any(String) },
      { accountCode: '5102', credit: '1000.0000', description: expect.any(String) },
    ]);
    expect(debits(carried[0])).toBe(credits(carried[0]));

    // The crop enters the store at that cost, with no reclassification.
    expect(stockCalls).toHaveLength(1);
    expect(stockCalls[0].reclass).toBe('none');
    expect(stockCalls[0].lines).toEqual([{ itemId: COTTON, quantity: '500.0000', unitCost: '8.0000' }]);
    expect(harvested.item.capitalizedCost).toBe('4000.0000');
    expect(harvested.item.costJournal).toBe(`JV-${journalCalls.indexOf(carried[0]) + 1}`);

    // Those expenses are carried now, so a second harvest takes only what came
    // after them - here, nothing at all.
    await call('cycles/expenses', { cycleNumber: number, kind: 'EQUIPMENT', amount: '600' });
    const second = (await call('cycles/harvests', { cycleNumber: number, quantity: '100' })) as {
      item: Record<string, string>;
    };
    const secondCarried = capitalisations();
    expect(secondCarried).toHaveLength(2);
    expect(secondCarried[1].lines).toEqual([
      { accountRole: 'inventoryDifference', debit: '600.0000', description: expect.any(String) },
      { accountCode: '5103', credit: '600.0000', description: expect.any(String) },
    ]);
    expect(second.item.capitalizedCost).toBe('600.0000');
  });

  it('refuses the harvest before it moves anything when an account is missing', async () => {
    await call('settings', { finishedWarehouse: 'WH-1', harvestAtCost: true, laborAccount: '5101' });
    const cycle = (await call('cycles', {
      landName: 'أرض الغربي',
      cropItemId: WHEAT,
      plantedOn: '2026-12-06',
    })) as { item: { number: string } };
    await call('cycles/expenses', { cycleNumber: cycle.item.number, kind: 'WATER', amount: '700' });
    const expenseEntry = journalCalls.length;

    // The chart loses its water account after the expense was recorded - the
    // state a company is in when the account is deleted between the two screens.
    await query.run(
      `UPDATE settings_all SET water_account = NULL WHERE company_id = current_setting('kayan.company_id')::uuid`,
    );
    await expect(
      call('cycles/harvests', { cycleNumber: cycle.item.number, quantity: '50' }),
    ).rejects.toThrow(/اكتب كود حساب المياه/);
    // Nothing moved, nothing was carried, and no second entry was written.
    expect(stockCalls).toHaveLength(0);
    expect(journalCalls).toHaveLength(expenseEntry);
    await call('settings', { finishedWarehouse: 'WH-1', waterAccount: '5102' });
    const pending = await query.rows(
      'SELECT capitalized, amount::text AS amount FROM cycle_expenses WHERE capitalized = false',
    );
    expect(pending.map((row) => row.amount)).toContain('700.0000');
  });

  it('says the program refused the entry, and does not mark the expenses as carried', async () => {
    await call('settings', { finishedWarehouse: 'WH-1', harvestAtCost: true, laborAccount: '5101', waterAccount: '5102' });
    const cycle = (await call('cycles', {
      landName: 'أرض الغربي',
      cropItemId: COTTON,
      plantedOn: '2026-12-07',
    })) as { item: { number: string } };
    await call('cycles/expenses', {
      cycleNumber: cycle.item.number,
      kind: 'LABOR',
      laborKind: 'حصاد',
      amount: '250',
    });

    refuseJournal = true;
    await expect(
      call('cycles/harvests', { cycleNumber: cycle.item.number, quantity: '10' }),
    ).rejects.toThrow(/دليل حسابات الشركة/);
    expect(stockCalls).toHaveLength(0);
    const pending = await query.rows(
      'SELECT amount::text AS amount FROM cycle_expenses WHERE capitalized = false',
    );
    expect(pending.map((row) => row.amount)).toContain('250.0000');
  });

  it('records the planted part of the land on the cycle, and leaves the whole land as the default', async () => {
    const whole = (await call('cycles', {
      landName: 'أرض المروة الشرقية',
      cropItemId: COTTON,
      plantedOn: '2027-05-01',
    })) as { item: Record<string, string> };
    // No area typed: the cycle is the whole land, with the land's own unit.
    expect(whole.item).toMatchObject({ plantedArea: '12.5000', plantedAreaUnit: 'فدان' });

    const part = (await call('cycles', {
      landName: 'أرض المروة الشرقية',
      cropItemId: COTTON,
      plantedOn: '2027-05-02',
      plantedArea: '3.5',
      plantedAreaUnit: 'هكتار',
    })) as { item: Record<string, string> };
    expect(part.item).toMatchObject({ plantedArea: '3.5000', plantedAreaUnit: 'هكتار' });

    // A part of a land that does not exist, or an area that is not a number, is refused.
    await expect(
      call('cycles', { landName: 'أرض المروة الشرقية', cropItemId: COTTON, plantedArea: '0' }),
    ).rejects.toThrow(/المساحة المزروعة لازم تكون رقم أكبر من صفر/);
    await expect(
      call('cycles', {
        landName: 'أرض المروة الشرقية',
        cropItemId: COTTON,
        plantedArea: '2',
        plantedAreaUnit: 'دونم',
      }),
    ).rejects.toThrow(/وحدة المساحة لازم تكون فدان أو قيراط أو هكتار أو متر مربع/);

    const report = (await call('reports/cycles', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    const partRow = report.items.find((row) => row.number === part.item.number)!;
    // 3.5 hectares is 8.3333 feddans; with no expenses and no harvest yet the two
    // per-feddan figures are zero, not blank, because the area is known.
    expect(partRow).toMatchObject({
      plantedArea: '3.5000',
      plantedAreaUnit: 'هكتار',
      areaUnitLabel: 'فدان',
      yieldPerUnit: '0.0000',
      costPerUnit: '0.0000',
    });
  });

  it('starts a company with the four labour types and lets the farm add its own', async () => {
    const seeded = (await call('labor-kinds', {}, COMPANY_A, 'GET')) as {
      items: { nameAr: string; sortOrder: number; isActiveLabel: string }[];
    };
    expect(seeded.items.map((kind) => kind.nameAr)).toEqual(['زراعة', 'عزيق', 'حصاد', 'أخرى']);
    expect(seeded.items.every((kind) => kind.isActiveLabel === 'مفعّل')).toBe(true);

    const added = (await call('labor-kinds', { nameAr: 'تسميد يدوي', sortOrder: '15' })) as {
      item: Record<string, unknown>;
    };
    expect(added.item).toMatchObject({ nameAr: 'تسميد يدوي', sortOrder: 15, isActiveLabel: 'مفعّل' });
    const listed = (await call('labor-kinds', {}, COMPANY_A, 'GET')) as { items: { nameAr: string }[] };
    expect(listed.items.map((kind) => kind.nameAr)).toContain('تسميد يدوي');

    // A labour expense takes the new type; the type is required, and an unknown
    // name is refused with the ones that exist.
    const cycle = (await call('cycles', {
      landName: 'أرض المروة الشرقية',
      cropItemId: COTTON,
      plantedOn: '2027-07-01',
    })) as { item: { number: string } };
    await call('cycles/expenses', {
      cycleNumber: cycle.item.number,
      kind: 'LABOR',
      laborKind: 'تسميد يدوي',
      amount: '120',
    });
    await expect(
      call('cycles/expenses', { cycleNumber: cycle.item.number, kind: 'LABOR', amount: '50' }),
    ).rejects.toThrow(/محتاج «نوع العمالة»/);
    await expect(
      call('cycles/expenses', { cycleNumber: cycle.item.number, kind: 'LABOR', laborKind: 'نوع وهمي', amount: '50' }),
    ).rejects.toThrow(/مفيش نوع عمالة اسمه/);

    // A type switched off stays on the record but leaves the list.
    await call('labor-kinds', { nameAr: 'تسميد يدوي', sortOrder: '15', isActive: false });
    const after = (await call('labor-kinds', {}, COMPANY_A, 'GET')) as {
      items: { nameAr: string; isActiveLabel: string }[];
    };
    expect(after.items.find((kind) => kind.nameAr === 'تسميد يدوي')).toMatchObject({ isActiveLabel: 'موقوف' });
    await expect(
      call('cycles/expenses', {
        cycleNumber: cycle.item.number,
        kind: 'LABOR',
        laborKind: 'تسميد يدوي',
        amount: '50',
      }),
    ).rejects.toThrow(/مفيش نوع عمالة اسمه/);
  });

  it('offers the farm own labour types as a dropdown on the expense form', () => {
    // The list is the farm's, not four names written into the form: a type the
    // farm adds on the labour-types screen has to appear here without a new
    // build of the add-on.
    const form = addon.manifest.screens.find((screen) => screen.id === 'add-expense')!;
    const field = form.fields!.find((entry) => entry.key === 'laborKind')!;
    const declared = field as { type?: string; route?: string; optionValue?: string };
    expect(declared.type).toBe('selectRoute');
    expect(declared.route).toBe('labor-kinds');
    expect(declared.optionValue).toBe('nameAr');
  });

  it('keeps a labour expense recorded under an older type readable, and reports it as it is', async () => {
    const cycle = (await call('cycles', {
      landName: 'أرض المروة الشرقية',
      cropItemId: COTTON,
      plantedOn: '2027-07-03',
    })) as { item: { number: string } };
    const number = cycle.item.number;

    // A type the four no longer offer, recorded the way the add-on wrote it
    // before this version: the expense stays exactly as it was.
    await query.run(
      `INSERT INTO cycle_expenses_all (company_id, cycle_id, kind, labor_kind, description, amount, expense_date)
       SELECT $1::uuid, id, 'LABOR', 'ري', 'عمالة ري قديمة', 300, '2027-07-04' FROM cycles_all WHERE number = $2`,
      [COMPANY_A, number],
    );

    const expenses = (await call('cycles/expenses', {}, COMPANY_A, 'GET')) as {
      items: { cycleNumber: string; kind: string; laborKind: string }[];
    };
    expect(expenses.items.find((row) => row.cycleNumber === number)).toMatchObject({
      kind: 'LABOR',
      laborKind: 'ري',
    });

    const labour = (await call('reports/labor', {}, COMPANY_A, 'GET')) as {
      items: { cycleNumber: string; laborKind: string; amount: string }[];
    };
    expect(labour.items.find((row) => row.cycleNumber === number)).toMatchObject({
      laborKind: 'ري',
      amount: '300.0000',
    });

    const report = (await call('reports/cycles', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    expect(report.items.find((row) => row.number === number)).toMatchObject({ laborCost: '300.0000' });
  });

  it('names the labour type on the expense and in the labour report, and leaves other kinds alone', async () => {
    const cycle = (await call('cycles', {
      landName: 'أرض المروة الشرقية',
      cropItemId: COTTON,
      plantedOn: '2027-07-02',
    })) as { item: { number: string } };
    const number = cycle.item.number;
    await call('cycles/expenses', { cycleNumber: number, kind: 'LABOR', laborKind: 'زراعة', amount: '1000' });
    await call('cycles/expenses', { cycleNumber: number, kind: 'LABOR', laborKind: 'حصاد', amount: '400' });
    // A water expense carries no labour type at all.
    const water = (await call('cycles/expenses', { cycleNumber: number, kind: 'WATER', amount: '250' })) as {
      item: Record<string, string>;
    };
    expect(water.item.laborKind).toBe('');

    const expenses = (await call('cycles/expenses', {}, COMPANY_A, 'GET')) as {
      items: { cycleNumber: string; kind: string; laborKind: string }[];
    };
    const mine = expenses.items.filter((row) => row.cycleNumber === number);
    expect(mine.filter((row) => row.kind === 'LABOR').map((row) => row.laborKind).sort()).toEqual(['حصاد', 'زراعة']);
    expect(mine.find((row) => row.kind === 'WATER')!.laborKind).toBe('');

    const labour = (await call('reports/labor', {}, COMPANY_A, 'GET')) as {
      items: { cycleNumber: string; laborKind: string; amount: string }[];
    };
    const rows = labour.items.filter((row) => row.cycleNumber === number);
    expect(rows).toEqual([
      expect.objectContaining({ laborKind: 'حصاد', amount: '400.0000' }),
      expect.objectContaining({ laborKind: 'زراعة', amount: '1000.0000' }),
    ]);

    // The cycle cost still adds the labour up as one line, as before.
    const report = (await call('reports/cycles', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    expect(report.items.find((row) => row.number === number)).toMatchObject({
      laborCost: '1400.0000',
      waterCost: '250.0000',
      totalCost: '1650.0000',
    });
  });

  it('records what the harvest cost as expenses of the cycle, and does not count the same harvest twice', async () => {
    // An earlier case turned the harvest-at-cost switch on with only some of its
    // accounts; this case is about the harvest's own cost lines, so the switch is
    // off and the store values the crop itself, as on a fresh installation.
    await call('settings', { finishedWarehouse: 'WH-1', harvestAtCost: false });
    await call('lands', { nameAr: 'أرض الحصاد', area: '4', areaUnit: 'فدان' });
    const cycle = (await call('cycles', {
      landName: 'أرض الحصاد',
      cropItemId: WHEAT,
      plantedOn: '2027-06-01',
    })) as { item: { number: string } };
    const number = cycle.item.number;

    // A harvest with nothing typed costs nothing and records nothing extra.
    const plain = (await call('cycles/harvests', {
      cycleNumber: number,
      quantity: '100',
      harvestDate: '2027-09-01',
    })) as { item: Record<string, string> };
    expect(plain.item).toMatchObject({ harvestLabor: '0.0000', harvestEquipment: '0.0000', totalCost: '0.0000' });
    const none = await query.rows('SELECT count(*)::int AS n FROM cycle_expenses e JOIN cycles c ON c.id = e.cycle_id WHERE c.number = $1', [number]);
    expect(none[0].n).toBe(0);

    // Labour only.
    await call('cycles/harvests', {
      cycleNumber: number,
      quantity: '50',
      harvestDate: '2027-09-02',
      harvestLabor: '700',
    });
    const afterLabour = await query.rows(
      `SELECT kind, labor_kind, amount::text AS amount FROM cycle_expenses e
         JOIN cycles c ON c.id = e.cycle_id
        WHERE c.number = $1 ORDER BY amount`,
      [number],
    );
    expect(afterLabour).toEqual([{ kind: 'LABOR', labor_kind: 'حصاد', amount: '700.0000' }]);

    // Both.
    const both = (await call('cycles/harvests', {
      cycleNumber: number,
      quantity: '25',
      harvestDate: '2027-09-03',
      harvestLabor: '300',
      harvestEquipment: '450',
    })) as { item: Record<string, string> };
    expect(both.item).toMatchObject({ harvestLabor: '300.0000', harvestEquipment: '450.0000' });

    // The same harvest saved again: the two lines are replaced, not doubled.
    await call('cycles/harvests', {
      cycleNumber: number,
      quantity: '25',
      harvestDate: '2027-09-03',
      harvestLabor: '400',
      harvestEquipment: '500',
    });
    const harvests = await query.rows(
      'SELECT count(*)::int AS n FROM cycle_harvests h JOIN cycles c ON c.id = h.cycle_id WHERE c.number = $1',
      [number],
    );
    expect(harvests[0].n).toBe(3);
    const stored = await query.rows(
      `SELECT e.kind, e.labor_kind, e.amount::text AS amount, e.harvest_id
         FROM cycle_expenses e JOIN cycles c ON c.id = e.cycle_id
        WHERE c.number = $1 ORDER BY e.kind, e.amount`,
      [number],
    );
    expect(stored.map((row) => [row.kind, row.labor_kind, row.amount])).toEqual([
      ['EQUIPMENT', null, '500.0000'],
      ['LABOR', 'حصاد', '400.0000'],
      ['LABOR', 'حصاد', '700.0000'],
    ]);
    expect(stored.every((row) => row.harvest_id !== null)).toBe(true);

    // The cycle's own figures: 175 harvested, 1600 spent, so 9.1429 a unit.
    const totals = (await query.rows(
      'SELECT harvested_qty::text AS qty, total_cost::text AS cost, unit_cost::text AS unit FROM cycles WHERE number = $1',
      [number],
    )) as { qty: string; cost: string; unit: string }[];
    expect(totals[0]).toEqual({ qty: '175.0000', cost: '1600.0000', unit: '9.1429' });
  });

  /** Every account's running balance across the entries posted so far. */
  const balances = () => {
    const totals = new Map<string, { debit: number; credit: number }>();
    for (const entry of journalCalls) {
      for (const line of entry.lines) {
        const key = line.accountCode ?? line.accountRole ?? '?';
        const row = totals.get(key) ?? { debit: 0, credit: 0 };
        row.debit += Number(line.debit ?? 0);
        row.credit += Number(line.credit ?? 0);
        totals.set(key, row);
      }
    }
    return totals;
  };

  /** The balance table, printed so a person can read the numbers, not a word. */
  const printBalances = (label: string, totals: ReturnType<typeof balances>) => {
    const rows = [...totals.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([account, row]) => `${account}: debit ${row.debit.toFixed(4)} credit ${row.credit.toFixed(4)} net ${(row.debit - row.credit).toFixed(4)}`);
    // eslint-disable-next-line no-console
    console.log(`[balances ${label}] ${rows.join(' | ')}`);
  };

  it('pays the cycle cost once, then moves exactly that money into the crop and leaves every cost account on zero', async () => {
    // The ordinary flow: every cost of the season is an expense of the cycle, and
    // the harvest screen carries no figure of its own. The switch that carries the
    // cycle's cost into stock is on, so the trace below is expense -> stock.
    await call('settings', { finishedWarehouse: 'WH-1',
      harvestAtCost: true,
      laborAccount: '5101',
      waterAccount: '5102',
      equipmentAccount: '5103',
      seedsAccount: '5104',
      otherAccount: '5105',
      cashAccount: '01010101',
      accrualAccount: '2101',
    });
    await call('lands', { nameAr: 'أرض التتبع', area: '5', areaUnit: 'فدان' });
    const cycle = (await call('cycles', {
      landName: 'أرض التتبع',
      cropItemId: WHEAT,
      plantedOn: '2028-01-05',
    })) as { item: { number: string } };
    const number = cycle.item.number;

    // 1,000 labour, 400 machine, 200 water, 300 seed, 100 other: 2,000 spent.
    for (const expense of [
      { kind: 'LABOR', amount: '1000', laborKind: 'زراعة' },
      { kind: 'EQUIPMENT', amount: '400' },
      { kind: 'WATER', amount: '200' },
      { kind: 'SEEDS', amount: '300' },
      { kind: 'OTHER', amount: '100' },
    ]) {
      await call('cycles/expenses', {
        cycleNumber: number,
        description: `مصروف ${expense.kind}`,
        expenseDate: '2028-02-01',
        ...expense,
      });
    }
    const afterExpenses = balances();
    printBalances('after the five expenses', afterExpenses);
    // Each expense is one entry, and the money leaves the box once per expense.
    expect(journalCalls).toHaveLength(5);
    expect(afterExpenses.get('01010101')).toEqual({ debit: 0, credit: 2000 });
    expect(afterExpenses.get('5101')).toEqual({ debit: 1000, credit: 0 });
    expect(afterExpenses.get('5103')).toEqual({ debit: 400, credit: 0 });
    expect(afterExpenses.get('5102')).toEqual({ debit: 200, credit: 0 });
    expect(afterExpenses.get('5104')).toEqual({ debit: 300, credit: 0 });
    expect(afterExpenses.get('5105')).toEqual({ debit: 100, credit: 0 });

    const before = journalCalls.length;
    await call('cycles/harvests', { cycleNumber: number, quantity: '500', harvestDate: '2028-06-01' });
    // One entry for the harvest - the capitalisation - and it pays nobody.
    expect(journalCalls).toHaveLength(before + 1);
    const carried = journalCalls[before];
    expect(carried.lines.map((line) => line.accountCode ?? line.accountRole).sort()).toEqual([
      '5101', '5102', '5103', '5104', '5105', 'inventoryDifference',
    ].sort());
    expect(carried.lines.some((line) => line.accountCode === '01010101')).toBe(false);

    const afterHarvest = balances();
    printBalances('after the harvest was carried into stock', afterHarvest);
    // Every cost account closes on zero: what it was debited by the expense is
    // exactly what the capitalisation credited, and no credit is left over.
    for (const account of ['5101', '5102', '5103', '5104', '5105']) {
      const row = afterHarvest.get(account)!;
      expect(row.debit).toBeCloseTo(row.credit, 4);
      expect(row.debit - row.credit).toBeCloseTo(0, 4);
    }
    // The money left the box once, and the crop carries it.
    expect(afterHarvest.get('01010101')).toEqual({ debit: 0, credit: 2000 });
    expect(afterHarvest.get('inventoryDifference')).toEqual({ debit: 2000, credit: 0 });
    // The store's own document carries the unit cost of the same 2,000.
    expect(stockCalls).toHaveLength(1);
    expect(stockCalls[0].lines[0].unitCost).toBe('4.0000');
    // And the entries balance, line for line.
    const debitTotal = journalCalls.reduce((total, entry) => total + debits(entry), 0);
    const creditTotal = journalCalls.reduce((total, entry) => total + credits(entry), 0);
    expect(debitTotal).toBeCloseTo(creditTotal, 4);
    expect(debitTotal).toBeCloseTo(4000, 4);
  });

  it('pays the harvest crew once when the figures are typed on the harvest screen, and gives the first payment back when they change', async () => {
    // The switch that carries the cycle's cost into stock is off here, so a
    // correction is allowed and the whole trace is the payment itself.
    await call('settings', { finishedWarehouse: 'WH-1',
      harvestAtCost: false,
      laborAccount: '5101',
      waterAccount: '5102',
      equipmentAccount: '5103',
      seedsAccount: '5104',
      otherAccount: '5105',
      cashAccount: '01010101',
      accrualAccount: '2101',
    });
    await call('lands', { nameAr: 'أرض عمالة الحصاد', area: '3', areaUnit: 'فدان' });
    const cycle = (await call('cycles', {
      landName: 'أرض عمالة الحصاد',
      cropItemId: COTTON,
      plantedOn: '2028-07-01',
    })) as { item: { number: string } };
    const number = cycle.item.number;

    // 600 of harvest labour and 150 of machine, typed on the harvest screen.
    const harvest = (await call('cycles/harvests', {
      cycleNumber: number,
      quantity: '200',
      harvestDate: '2028-11-10',
      harvestLabor: '600',
      harvestEquipment: '150',
    })) as { item: Record<string, string> };
    printBalances('after the harvest screen paid the crew', balances());
    // Two entries, and only two: labour paid, machine paid. With the switch off
    // nothing is carried into stock, so the harvest posts no third entry.
    expect(journalCalls).toHaveLength(2);
    expect(journalCalls[0].lines).toEqual([
      expect.objectContaining({ accountCode: '5101', debit: '600.0000' }),
      expect.objectContaining({ accountCode: '01010101', credit: '600.0000' }),
    ]);
    expect(journalCalls[1].lines).toEqual([
      expect.objectContaining({ accountCode: '5103', debit: '150.0000' }),
      expect.objectContaining({ accountCode: '01010101', credit: '150.0000' }),
    ]);
    let after = balances();
    expect(after.get('5101')).toEqual({ debit: 600, credit: 0 });
    expect(after.get('5103')).toEqual({ debit: 150, credit: 0 });
    expect(after.get('01010101')).toEqual({ debit: 0, credit: 750 });
    expect(harvest.item.harvestedQty).toBe('200.0000');

    // The same harvest saved again with a new labour figure: the earlier payment
    // is given back and the new one is paid once, so the box gave 950 net.
    await call('cycles/harvests', {
      cycleNumber: number,
      quantity: '200',
      harvestDate: '2028-11-10',
      harvestLabor: '800',
      harvestEquipment: '150',
    });
    printBalances('after the labour figure was corrected', balances());
    after = balances();
    expect(after.get('01010101')!.credit - after.get('01010101')!.debit).toBeCloseTo(950, 4);
    // The labour account is left with exactly the 800 the crew is owed, not 1400.
    expect(after.get('5101')).toEqual({ debit: 1400, credit: 600 });
    expect(after.get('5103')).toEqual({ debit: 150, credit: 0 });
    // And the same figures saved again post nothing at all.
    const settled = journalCalls.length;
    await call('cycles/harvests', {
      cycleNumber: number,
      quantity: '200',
      harvestDate: '2028-11-10',
      harvestLabor: '800',
      harvestEquipment: '150',
    });
    expect(journalCalls).toHaveLength(settled);
  });

  it('refuses to change a harvest whose cost is already in stock, so the crop keeps the value it was carried at', async () => {
    await call('settings', { finishedWarehouse: 'WH-1',
      harvestAtCost: true,
      laborAccount: '5101',
      waterAccount: '5102',
      equipmentAccount: '5103',
      seedsAccount: '5104',
      otherAccount: '5105',
      cashAccount: '01010101',
      accrualAccount: '2101',
    });
    await call('lands', { nameAr: 'أرض التقييد', area: '2', areaUnit: 'فدان' });
    const cycle = (await call('cycles', {
      landName: 'أرض التقييد',
      cropItemId: WHEAT,
      plantedOn: '2028-12-01',
    })) as { item: { number: string } };
    const number = cycle.item.number;
    await call('cycles/harvests', {
      cycleNumber: number,
      quantity: '100',
      harvestDate: '2029-03-01',
      harvestLabor: '600',
      harvestEquipment: '150',
    });
    printBalances('after a harvest whose cost went into stock', balances());
    const carried = balances();
    expect(carried.get('5101')).toEqual({ debit: 600, credit: 600 });
    expect(carried.get('5103')).toEqual({ debit: 150, credit: 150 });
    expect(carried.get('inventoryDifference')).toEqual({ debit: 750, credit: 0 });
    expect(carried.get('01010101')).toEqual({ debit: 0, credit: 750 });

    const entries = journalCalls.length;
    await expect(
      call('cycles/harvests', {
        cycleNumber: number,
        quantity: '100',
        harvestDate: '2029-03-01',
        harvestLabor: '900',
        harvestEquipment: '150',
      }),
    ).rejects.toThrow(/اتحملت على المخزون/);
    // Nothing was paid and nothing was carried a second time.
    expect(journalCalls).toHaveLength(entries);
    const after = balances();
    expect(after.get('inventoryDifference')).toEqual({ debit: 750, credit: 0 });

    // The same figures saved again are the button pressed twice: no entry, and
    // the lines stay marked as already carried.
    await call('cycles/harvests', {
      cycleNumber: number,
      quantity: '100',
      harvestDate: '2029-03-01',
      harvestLabor: '600',
      harvestEquipment: '150',
    });
    expect(journalCalls).toHaveLength(entries);
    const rows = await query.rows(
      `SELECT count(*)::int AS n FROM cycle_expenses e JOIN cycles c ON c.id = e.cycle_id
        WHERE c.number = $1 AND e.capitalized`,
      [number],
    );
    expect(rows[0].n).toBe(2);
  });

  it('refuses to pay the harvest crew twice when the same money is already an expense of the cycle', async () => {
    await call('settings', { finishedWarehouse: 'WH-1',
      harvestAtCost: false,
      laborAccount: '5101',
      waterAccount: '5102',
      equipmentAccount: '5103',
      seedsAccount: '5104',
      otherAccount: '5105',
      cashAccount: '01010101',
      accrualAccount: '2101',
    });
    await call('lands', { nameAr: 'أرض التكرار', area: '2', areaUnit: 'فدان' });
    const cycle = (await call('cycles', {
      landName: 'أرض التكرار',
      cropItemId: WHEAT,
      plantedOn: '2028-08-01',
    })) as { item: { number: string } };
    const number = cycle.item.number;
    await call('cycles/expenses', {
      cycleNumber: number,
      kind: 'LABOR',
      laborKind: 'حصاد',
      amount: '700',
      expenseDate: '2028-10-01',
    });
    const before = journalCalls.length;
    await expect(
      call('cycles/harvests', {
        cycleNumber: number,
        quantity: '100',
        harvestDate: '2028-10-01',
        harvestLabor: '700',
      }),
    ).rejects.toThrow(/مسجلة بالفعل/);
    // Nothing was paid, nothing reached the store, nothing was written.
    expect(journalCalls).toHaveLength(before);
    expect(stockCalls).toHaveLength(0);
    const written = await query.rows(
      'SELECT count(*)::int AS n FROM cycle_harvests h JOIN cycles c ON c.id = h.cycle_id WHERE c.number = $1',
      [number],
    );
    expect(written[0].n).toBe(0);
  });

  it('refuses to pay out of an account no box is bound to, because nothing would guard its balance', async () => {
    // The program's balance guard reads a box's own balance. An account with no
    // box bound to it is an account the farm can pay out of until it is deep in
    // the red - which is exactly what a proof company did, reaching -13,250.
    await call('settings', { finishedWarehouse: 'WH-1',
      harvestAtCost: false,
      laborAccount: '5101',
      waterAccount: '5102',
      equipmentAccount: '5103',
      seedsAccount: '5104',
      otherAccount: '5105',
      cashAccount: '01010101',
      accrualAccount: '2101',
    });
    await call('lands', { nameAr: 'أرض بلا خزنة', area: '1', areaUnit: 'فدان' });
    const cycle = (await call('cycles', {
      landName: 'أرض بلا خزنة',
      cropItemId: COTTON,
      plantedOn: '2031-05-01',
    })) as { item: { number: string } };

    refuseCashBox = true;
    const before = journalCalls.length;
    await expect(
      call('cycles/expenses', {
        cycleNumber: cycle.item.number,
        kind: 'LABOR',
        laborKind: 'زراعة',
        amount: '500',
        expenseDate: '2029-06-01',
      }),
    ).rejects.toThrow(/مش مربوط بأي خزنة/);
    // Nothing was written and nothing was posted.
    expect(journalCalls).toHaveLength(before);
    const written = await query.rows(
      'SELECT count(*)::int AS n FROM cycle_expenses e JOIN cycles c ON c.id = e.cycle_id WHERE c.number = $1',
      [cycle.item.number],
    );
    expect(written[0].n).toBe(0);
    // The land and the cycle this case opened are removed: the seasons report
    // reads every cycle a company has, and a leftover would change its answer.
    await query.run('DELETE FROM cycles WHERE number = $1', [cycle.item.number]);
    await query.run("DELETE FROM lands WHERE name_ar = 'أرض بلا خزنة'");
  });

  it('takes supplies out of the store at the store own cost, and puts back what comes back', async () => {
    await call('settings', { finishedWarehouse: 'WH-1', harvestAtCost: false });
    await call('lands', { nameAr: 'أرض المستلزمات', area: '6', areaUnit: 'فدان' });
    const cycle = (await call('cycles', {
      landName: 'أرض المستلزمات',
      cropItemId: WHEAT,
      plantedOn: '2027-08-01',
    })) as { item: { number: string } };
    const number = cycle.item.number;

    // A service item cannot leave the store, and the store's own refusal is said
    // in the add-on's own words.
    await expect(
      call('cycles/supplies', { cycleNumber: number, itemId: SERVICE, quantity: '1' }),
    ).rejects.toThrow(/مش صنف مخزون/);

    const issued = (await call('cycles/supplies', {
      cycleNumber: number,
      itemId: FERTILIZER,
      quantity: '40',
      warehouseCode: 'WH-1',
      movedOn: '2027-08-05',
    })) as { item: Record<string, string> };
    // 40 x 25, the value the program itself put on what moved - not a figure
    // somebody typed into the add-on.
    expect(issued.item).toMatchObject({
      quantity: '40.0000',
      unitCost: '25.0000',
      cost: '1000.0000',
      suppliesCost: '1000.0000',
      totalCost: '1000.0000',
    });
    expect(stockCalls[0].lines).toEqual([{ itemId: FERTILIZER, quantity: '-40.0000' }]);

    // A second issue of the same item adds to the same line rather than opening
    // a second one, and the cost per unit is the weighted average.
    await call('cycles/supplies', { cycleNumber: number, itemId: FERTILIZER, quantity: '10', movedOn: '2027-08-06' });
    const supplies = (await call('cycles/supplies', {}, COMPANY_A, 'GET')) as {
      items: { cycleNumber: string; itemName: string; issuedQty: string; returnedQty: string; cost: string }[];
    };
    const mine = supplies.items.filter((row) => row.cycleNumber === number);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ issuedQty: '50.0000', returnedQty: '0.0000', cost: '1250.0000' });

    // What comes back goes back to the shelf at the cost it left with.
    const back = (await call('cycles/supplies/returns', {
      cycleNumber: number,
      itemId: FERTILIZER,
      quantity: '10',
      movedOn: '2027-08-07',
    })) as { item: Record<string, string> };
    expect(back.item).toMatchObject({ quantity: '10.0000', cost: '250.0000' });
    // The return carries the cost the item left with, so a shelf that is empty
    // by then does not have to price it: that is the case a farm could not get
    // past - it had issued the whole bag, so the store had nothing left to
    // value, and the return was refused for want of a price it already knew.
    expect(stockCalls[stockCalls.length - 1]!.lines).toEqual([
      { itemId: FERTILIZER, quantity: '10.0000', unitCost: '25.0000' },
    ]);
    await expect(
      call('cycles/supplies/returns', { cycleNumber: number, itemId: FERTILIZER, quantity: '41' }),
    ).rejects.toThrow(/أكبر من المصروف/);

    // The cycle's cost is its expenses plus its supplies, net of the return.
    const cycleRow = (await query.rows(
      'SELECT supplies_cost::text AS supplies, total_cost::text AS total FROM cycles WHERE number = $1',
      [number],
    )) as { supplies: string; total: string }[];
    expect(cycleRow[0]).toEqual({ supplies: '1000.0000', total: '1000.0000' });

    const report = (await call('reports/cycles', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    expect(report.items.find((row) => row.number === number)).toMatchObject({
      suppliesCost: '1000.0000',
      totalCost: '1000.0000',
    });

    // The two movements are on the record, each with the program's own document.
    const moves = (await query.rows(
      `SELECT m.kind, m.quantity::text AS qty, m.cost::text AS cost, m.stock_document_number AS document
         FROM cycle_supply_moves m JOIN cycles c ON c.id = m.cycle_id
        WHERE c.number = $1 ORDER BY m.moved_at`,
      [number],
    )) as { kind: string; qty: string; cost: string; document: string }[];
    expect(moves.map((row) => [row.kind, row.qty, row.cost])).toEqual([
      ['ISSUE', '40.0000', '1000.0000'],
      ['ISSUE', '10.0000', '250.0000'],
      ['RETURN', '10.0000', '250.0000'],
    ]);
    expect(moves.every((row) => row.document.startsWith('ADJ-'))).toBe(true);
  });

  it('harvests in instalments, each with its own cost, and totals the season on the whole quantity', async () => {
    await call('settings', { finishedWarehouse: 'WH-1', harvestAtCost: false });
    await call('lands', { nameAr: 'أرض الدفعات', area: '5', areaUnit: 'فدان' });
    const cycle = (await call('cycles', {
      landName: 'أرض الدفعات',
      cropItemId: COTTON,
      plantedOn: '2027-03-01',
    })) as { item: { number: string } };
    const number = cycle.item.number;

    // Two instalments, ten days apart, each with the crew and the machine it took.
    await call('cycles/harvests', {
      cycleNumber: number,
      quantity: '200',
      harvestDate: '2027-08-01',
      harvestLabor: '600',
      harvestEquipment: '300',
    });
    await call('cycles/harvests', {
      cycleNumber: number,
      quantity: '300',
      harvestDate: '2027-08-11',
      harvestLabor: '900',
      harvestEquipment: '450',
    });

    const harvests = (await call('cycles/harvests', {}, COMPANY_A, 'GET')) as {
      items: Record<string, string>[];
    };
    const mine = harvests.items.filter((row) => row.cycleNumber === number);
    expect(mine).toHaveLength(2);
    // Each instalment carries only its own two costs.
    expect(mine.map((row) => [row.harvestDate, row.quantity, row.instalmentCost])).toEqual([
      ['2027-08-11', '300.0000', '1350.0000'],
      ['2027-08-01', '200.0000', '900.0000'],
    ]);
    // And the per-unit figure on every row is the season's, over 500 units.
    expect(mine.every((row) => row.cycleHarvestedQty === '500.0000')).toBe(true);
    expect(mine.every((row) => row.cycleUnitCost === '4.5000')).toBe(true);

    const totals = (await query.rows(
      'SELECT harvested_qty::text AS qty, total_cost::text AS cost, unit_cost::text AS unit FROM cycles WHERE number = $1',
      [number],
    )) as { qty: string; cost: string; unit: string }[];
    expect(totals[0]).toEqual({ qty: '500.0000', cost: '2250.0000', unit: '4.5000' });
  });

  it('spreads the land rent over the cycles its period covers, by days and by planted area', async () => {
    await call('lands', { nameAr: 'أرض الإيجار', area: '10', areaUnit: 'فدان' });
    const first = (await call('cycles', {
      landName: 'أرض الإيجار',
      cropItemId: WHEAT,
      plantedOn: '2027-01-01',
      expectedHarvestOn: '2027-06-30',
      plantedArea: '5',
      plantedAreaUnit: 'فدان',
    })) as { item: { number: string } };

    // 36,500 for the year, half the land planted for the first 181 days of it:
    // 36,500 x 181/365 x 5/10 = 9,050.
    const rent = (await call('lands/rents', {
      landName: 'أرض الإيجار',
      amount: '36500',
      periodFrom: '2027-01-01',
      periodTo: '2027-12-31',
    })) as { item: Record<string, unknown> };
    expect(rent.item).toMatchObject({ cyclesCount: 1, amount: '36500.0000' });

    const afterFirst = (await query.rows(
      'SELECT total_cost::text AS cost FROM cycles WHERE number = $1',
      [first.item.number],
    )) as { cost: string }[];
    expect(afterFirst[0].cost).toBe('9050.0000');

    // A second cycle on the other half of the year joins the same rent when it is
    // recalculated, and the first one keeps exactly what it had.
    const second = (await call('cycles', {
      landName: 'أرض الإيجار',
      cropItemId: COTTON,
      plantedOn: '2027-07-01',
      expectedHarvestOn: '2027-12-31',
      plantedArea: '5',
      plantedAreaUnit: 'فدان',
    })) as { item: { number: string } };
    const recalc = (await call('lands/rents/recalc', { landName: 'أرض الإيجار' })) as {
      item: Record<string, unknown>;
    };
    expect(recalc.item).toMatchObject({ rents: 1, cyclesCount: 2 });

    const both = (await query.rows(
      'SELECT number, total_cost::text AS cost FROM cycles WHERE number IN ($1, $2) ORDER BY number',
      [first.item.number, second.item.number],
    )) as { number: string; cost: string }[];
    // 36,500 x 184/365 x 5/10 = 9,200 for the second half.
    expect(both).toEqual([
      { number: first.item.number, cost: '9050.0000' },
      { number: second.item.number, cost: '9200.0000' },
    ]);

    // Recalculating again changes nothing: the rent's own lines are replaced, not
    // added to.
    await call('lands/rents/recalc', { landName: 'أرض الإيجار' });
    const lines = await query.rows(
      'SELECT count(*)::int AS n FROM cycle_expenses WHERE rent_id IS NOT NULL',
    );
    expect(lines[0].n).toBe(2);

    const listed = (await call('lands/rents', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    expect(listed.items).toEqual([
      expect.objectContaining({ landName: 'أرض الإيجار', cyclesCount: 2, distributed: '18250.0000' }),
    ]);

    // The report shows the rent inside the cycle's cost, like any other expense.
    const report = (await call('reports/cycles', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    expect(report.items.find((row) => row.number === first.item.number)).toMatchObject({
      otherCost: '9050.0000',
      totalCost: '9050.0000',
    });
  });

  it('opens one settings screen that reads back every value it writes', async () => {
    const screen = addon.manifest.screens.find((entry) => entry.id === 'settings')!;
    // One screen per add-on, a form: the same shape the dairy settings screen
    // has, so a person learns one screen and every add-on follows it.
    expect(screen.type).toBe('form');
    expect(screen.endpoint).toBe('settings');
    expect(screen.fields!.map((field) => field.key)).toEqual([
      'harvestAtCost',
      'laborAccount',
      'areaUnit',
      'defaultWarehouse',
      'finishedWarehouse',
      'rentMethod',
      'overheadMonthly',
      'overheadPercent',
      'reportPeriod',
      'harvestAlertDays',
      'waterAccount',
      'equipmentAccount',
      'seedsAccount',
      'otherAccount',
      'cashAccount',
      'accrualAccount',
    ]);

    const read = (await call('settings', { finishedWarehouse: 'WH-1',}, COMPANY_A, 'GET')) as { items: Record<string, unknown>[] };
    const row = read.items[0];
    // Every field the form draws has a value to open with, under its own key:
    // a field the read does not answer opens empty and a save then writes that
    // emptiness over what the farm had set.
    for (const field of screen.fields!) {
      expect(Object.keys(row)).toContain(field.key);
    }
    expect(row).toMatchObject({
      harvestAtCost: false,
      areaUnit: 'فدان',
      rentMethod: 'AREA_DAYS',
      reportPeriod: 'ALL',
      overheadMonthly: '0.0000',
      harvestAlertDays: '0',
      defaultWarehouse: '',
    });

    // What the screen saves is what the screen reads back: no second screen and
    // no value that only lives in the form.
    await call('settings', { finishedWarehouse: 'WH-1',
      harvestAtCost: true,
      areaUnit: 'هكتار',
      defaultWarehouse: 'WH-1',
      rentMethod: 'EQUAL',
      overheadMonthly: '250',
      overheadPercent: '5',
      reportPeriod: 'MONTH',
      harvestAlertDays: '14',
      laborAccount: '5101',
      waterAccount: '5102',
      equipmentAccount: '5103',
      seedsAccount: '5104',
      otherAccount: '5105',
      cashAccount: '01010101',
      accrualAccount: '2101',
    });
    const again = (await call('settings', { finishedWarehouse: 'WH-1',}, COMPANY_A, 'GET')) as { items: Record<string, unknown>[] };
    expect(again.items[0]).toMatchObject({
      harvestAtCost: true,
      areaUnit: 'هكتار',
      defaultWarehouse: 'WH-1',
      rentMethod: 'EQUAL',
      overheadMonthly: '250.0000',
      overheadPercent: '5.0000',
      reportPeriod: 'MONTH',
      harvestAlertDays: '14',
      laborAccount: '5101',
      waterAccount: '5102',
      equipmentAccount: '5103',
      seedsAccount: '5104',
      otherAccount: '5105',
      cashAccount: '01010101',
      accrualAccount: '2101',
    });

    // The posting accounts still have their own read, with names and codes: the
    // pickers on the form are drawn from it.
    const accounts = (await call('settings/accounts', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    expect(accounts.items).toHaveLength(7);
    expect(accounts.items.every((entry) => entry.code.length > 0)).toBe(true);
    expect(accounts.items[5]).toEqual({ account: 'حساب الدفع (النقدية أو البنك)', code: '01010101' });
    expect(accounts.items[6]).toEqual({ account: 'حساب المصروفات المستحقة', code: '2101' });

    // Back to the values the rest of the file works with.
    await call('settings', { finishedWarehouse: 'WH-1',
      harvestAtCost: true,
      areaUnit: 'فدان',
      defaultWarehouse: '',
      rentMethod: 'AREA_DAYS',
      overheadMonthly: '0',
      overheadPercent: '0',
      reportPeriod: 'ALL',
      harvestAlertDays: '0',
    });
  });

  it('reports area and yield in hectares when the farm asks for hectares', async () => {
    const cycle = (await call('cycles', {
      landName: 'أرض المروة الشرقية',
      cropItemId: WHEAT,
      plantedOn: '2026-01-05',
      plantedArea: '4',
      plantedAreaUnit: 'فدان',
    })) as { item: { number: string } };
    await call('cycles/expenses', { cycleNumber: cycle.item.number, kind: 'SEEDS', amount: '4000' });
    await call('cycles/harvests', { cycleNumber: cycle.item.number, quantity: '800', harvestDate: '2026-05-05' });

    const feddan = (await call('reports/cycles', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    const asFeddan = feddan.items.find((row) => row.number === cycle.item.number)!;
    expect(asFeddan).toMatchObject({ areaUnitLabel: 'فدان', yieldPerUnit: '200.0000', costPerUnit: '1000.0000' });

    await call('settings', { finishedWarehouse: 'WH-1', areaUnit: 'هكتار' });
    const hectare = (await call('reports/cycles', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    const asHectare = hectare.items.find((row) => row.number === cycle.item.number)!;
    // 4 feddans is 1.6803 hectares: the same crop, counted in the unit asked for.
    const hectares = (4 * 4200.83) / 10000;
    expect(asHectare).toMatchObject({ areaUnitLabel: 'هكتار' });
    expect(asHectare.yieldPerUnit).toBe((800 / hectares).toFixed(4));
    expect(asHectare.costPerUnit).toBe((4000 / hectares).toFixed(4));
  });

  it('takes supplies from the default warehouse when the form names none', async () => {
    await call('settings', { finishedWarehouse: 'WH-1', defaultWarehouse: 'WH-1' });
    const cycle = (await call('cycles', {
      landName: 'أرض المروة الشرقية',
      cropItemId: COTTON,
      plantedOn: '2027-09-01',
    })) as { item: { number: string } };
    await call('cycles/supplies', { cycleNumber: cycle.item.number, itemId: FERTILIZER, quantity: '2' });
    expect(stockCalls[0].warehouseId).toBe('77777777-7777-4777-8777-777777777777');
  });

  it('splits the rent equally between the cycles when the farm chooses that', async () => {
    await call('settings', { finishedWarehouse: 'WH-1', rentMethod: 'EQUAL' });
    await call('lands', { nameAr: 'أرض إيجار متساوي', area: '10', areaUnit: 'فدان' });
    const first = (await call('cycles', {
      landName: 'أرض إيجار متساوي',
      cropItemId: WHEAT,
      plantedOn: '2026-01-01',
      expectedHarvestOn: '2026-06-30',
      plantedArea: '2',
      plantedAreaUnit: 'فدان',
    })) as { item: { number: string } };
    const second = (await call('cycles', {
      landName: 'أرض إيجار متساوي',
      cropItemId: COTTON,
      plantedOn: '2026-07-01',
      expectedHarvestOn: '2026-12-31',
      plantedArea: '8',
      plantedAreaUnit: 'فدان',
    })) as { item: { number: string } };

    await call('lands/rents', {
      landName: 'أرض إيجار متساوي',
      amount: '12000',
      periodFrom: '2026-01-01',
      periodTo: '2026-12-31',
    });

    const rows = (await query.rows(
      'SELECT number, total_cost::text AS cost FROM cycles WHERE number IN ($1, $2) ORDER BY number',
      [first.item.number, second.item.number],
    )) as { number: string; cost: string }[];
    // Six thousand each, though one planted a fifth of the land: that is what
    // "equal between the cycles" means, and it is the farm's choice.
    expect(rows).toEqual([
      { number: first.item.number, cost: '6000.0000' },
      { number: second.item.number, cost: '6000.0000' },
    ]);
  });

  it('posts the general expenses once a month against what the farm still owes, and refuses the same month twice', async () => {
    await call('settings', { finishedWarehouse: 'WH-1', overheadMonthly: '300', overheadPercent: '10' });
    await call('lands', { nameAr: 'أرض المصاريف العامة', area: '5', areaUnit: 'فدان' });
    const cycle = (await call('cycles', {
      landName: 'أرض المصاريف العامة',
      cropItemId: WHEAT,
      plantedOn: '2026-01-01',
      expectedHarvestOn: '2026-03-31',
    })) as { item: { number: string } };
    await call('cycles/expenses', { cycleNumber: cycle.item.number, kind: 'SEEDS', amount: '1000' });

    const before = journalCalls.length;
    const applied = (await call('overhead/apply', { periodMonth: '2026-03' })) as { item: Record<string, string> };
    expect(Number(applied.item.cycles)).toBeGreaterThan(0);
    expect(applied.item.month).toBe('2026-03');

    const line = (await query.rows(
      `SELECT amount::text AS amount FROM cycle_expenses e JOIN cycles c ON c.id = e.cycle_id
        WHERE c.number = $1 AND e.overhead AND e.overhead_month = '2026-03'`,
      [cycle.item.number],
    )) as { amount: string }[];
    // 90 days is three months: 300 x 3 + 10% of the 1,000 the cycle spent.
    expect(line[0].amount).toBe('1000.0000');

    // One entry for the whole month, dated its last day, balanced: the expense
    // the month used up, and what the farm still owes for it.
    expect(journalCalls).toHaveLength(before + 1);
    const entry = journalCalls[before];
    expect(entry.entryDate).toBe('2026-03-31');
    expect(entry.lines).toEqual([
      { accountCode: '5105', debit: applied.item.total, description: expect.any(String) },
      { accountCode: '2101', credit: applied.item.total, description: expect.any(String) },
    ]);
    expect(debits(entry)).toBe(credits(entry));
    expect(applied.item.journalNumber).toBe(`JV-${before + 1}`);

    // The same month again is refused: the farm's overhead is never doubled.
    await expect(call('overhead/apply', { periodMonth: '2026-03' })).rejects.toThrow(/اتعمل قيدها بالفعل/);
    expect(journalCalls).toHaveLength(before + 1);
    const again = (await query.rows(
      `SELECT count(*)::int AS n FROM cycle_expenses e JOIN cycles c ON c.id = e.cycle_id
        WHERE c.number = $1 AND e.overhead AND e.overhead_month = '2026-03'`,
      [cycle.item.number],
    )) as { n: number }[];
    expect(again[0].n).toBe(1);

    // A different month is its own entry, and leaves the first month alone.
    const next = (await call('overhead/apply', { periodMonth: '2026-04' })) as { item: Record<string, string> };
    expect(next.item.journalNumber).toBe(`JV-${before + 2}`);
    expect(journalCalls[before + 1].entryDate).toBe('2026-04-30');
    const months = await query.rows('SELECT period_month FROM overhead_runs ORDER BY period_month');
    expect(months.map((row) => row.period_month)).toEqual(['2026-03', '2026-04']);
  });

  it('refuses a monthly entry with no accrual account, and writes nothing', async () => {
    await call('settings', { finishedWarehouse: 'WH-1', overheadMonthly: '50' });
    await query.run(
      `UPDATE settings_all SET accrual_account = NULL WHERE company_id = current_setting('kayan.company_id')::uuid`,
    );
    const before = journalCalls.length;
    await expect(call('overhead/apply', { periodMonth: '2026-05' })).rejects.toThrow(
      /مفيش حساب «مصروفات مستحقة»/,
    );
    expect(journalCalls).toHaveLength(before);
    const written = await query.rows(
      `SELECT count(*)::int AS n FROM cycle_expenses WHERE overhead AND overhead_month = '2026-05'`,
    );
    expect(written[0].n).toBe(0);
    await call('settings', { finishedWarehouse: 'WH-1', accrualAccount: '2101' });
  });

  it('shows only the period the farm chose, and everything when it chose nothing', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const thisMonth = (await call('cycles', {
      landName: 'أرض المروة الشرقية',
      cropItemId: COTTON,
      plantedOn: today,
    })) as { item: { number: string } };

    await call('settings', { finishedWarehouse: 'WH-1', reportPeriod: 'ALL' });
    const all = (await call('reports/cycles', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    expect(all.items.some((row) => row.number === thisMonth.item.number)).toBe(true);
    expect(all.items.length).toBeGreaterThan(1);

    await call('settings', { finishedWarehouse: 'WH-1', reportPeriod: 'MONTH' });
    const month = (await call('reports/cycles', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    expect(month.items.map((row) => row.number)).toContain(thisMonth.item.number);
    expect(month.items.every((row) => row.plantedOn.slice(0, 7) === today.slice(0, 7))).toBe(true);
  });

  it('lists the harvests coming up within the days the farm asked to be warned', async () => {
    const soon = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const cycle = (await call('cycles', {
      landName: 'أرض المروة الشرقية',
      cropItemId: WHEAT,
      plantedOn: '2026-02-01',
      expectedHarvestOn: soon,
    })) as { item: { number: string } };

    await call('settings', { finishedWarehouse: 'WH-1', harvestAlertDays: 0 });
    const none = (await call('alerts/harvest', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    expect(none.items.some((row) => row.cycleNumber === cycle.item.number)).toBe(false);

    await call('settings', { finishedWarehouse: 'WH-1', harvestAlertDays: 7 });
    const alerted = (await call('alerts/harvest', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    const mine = alerted.items.find((row) => row.cycleNumber === cycle.item.number)!;
    expect(mine).toMatchObject({ cropName: 'قمح', expectedHarvestOn: soon });
    expect(Number(mine.daysLeft)).toBe(3);
  });

  it('keeps every idempotency key it sends inside the program\'s 128 characters', async () => {
    const cycle = (await call('cycles', {
      landName: 'أرض المروة الشرقية',
      cropItemId: WHEAT,
      plantedOn: '2026-03-01',
    })) as { item: { number: string } };
    const number = cycle.item.number;

    // The longest realistic figures: a full uuid, a nine-digit quantity with four
    // decimals, and a ten-character date.
    await call('cycles/supplies', {
      cycleNumber: number,
      itemId: FERTILIZER,
      quantity: '123456789.1234',
      movedOn: '2026-03-02',
    });
    await call('cycles/supplies/returns', {
      cycleNumber: number,
      itemId: FERTILIZER,
      quantity: '12345678.4321',
      movedOn: '2026-03-03',
    });
    await call('cycles/harvests', { cycleNumber: number, quantity: '98765432.1098', harvestDate: '2026-06-01' });

    const keys = stockCalls.map((call) => call.idempotencyKey ?? '');
    expect(keys).toHaveLength(3);
    for (const key of keys) {
      expect(key.length).toBeGreaterThanOrEqual(16);
      expect(key.length).toBeLessThanOrEqual(128);
    }
    // The two supplies keys name the cycle, not the company: the cycle already
    // belongs to one, and that is what keeps them short.
    expect(keys.slice(0, 2).every((key) => !key.includes(COMPANY_A))).toBe(true);
    expect(keys[0].startsWith('agri-supply-')).toBe(true);
    expect(keys[1].startsWith('agri-supply-return-')).toBe(true);
  });

  it('posts every kind of expense on the day it was spent, balanced, against what paid it', async () => {
    await call('lands', { nameAr: 'أرض المصروفات', area: '6', areaUnit: 'فدان' });
    const cycle = (await call('cycles', {
      landName: 'أرض المصروفات',
      cropItemId: WHEAT,
      plantedOn: '2028-01-10',
    })) as { item: { number: string } };
    const number = cycle.item.number;

    const kinds: [string, string, string, Record<string, unknown>][] = [
      ['LABOR', '5101', '2028-01-11', { laborKind: 'زراعة' }],
      ['WATER', '5102', '2028-01-12', {}],
      ['EQUIPMENT', '5103', '2028-01-13', {}],
      ['SEEDS', '5104', '2028-01-14', {}],
      ['FERTILIZER', '5104', '2028-01-15', {}],
      ['OTHER', '5105', '2028-01-16', {}],
    ];

    for (const [kind, account, expenseDate, extra] of kinds) {
      const before = journalCalls.length;
      const recorded = (await call('cycles/expenses', {
        cycleNumber: number,
        kind,
        amount: '150',
        expenseDate,
        ...extra,
      })) as { item: Record<string, string> };
      expect(journalCalls).toHaveLength(before + 1);
      const entry = journalCalls[before];
      // The company's own day, not the server's clock.
      expect(entry.entryDate).toBe(expenseDate);
      expect(entry.lines).toEqual([
        { accountCode: account, debit: '150.0000', description: expect.any(String) },
        { accountCode: '01010101', credit: '150.0000', description: expect.any(String) },
      ]);
      expect(debits(entry)).toBe(credits(entry));
      expect(recorded.item.journalNumber).toBe(`JV-${before + 1}`);
    }

    // Six expenses of 150, each on the cycle's cost once and under its own kind.
    const report = (await call('reports/cycles', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    expect(report.items.find((row) => row.number === number)).toMatchObject({
      laborCost: '150.0000',
      waterCost: '150.0000',
      equipmentCost: '150.0000',
      inputsCost: '300.0000',
      otherCost: '150.0000',
      totalCost: '900.0000',
    });
  });

  it('refuses an expense when the account it needs was never picked, and names it', async () => {
    await call('lands', { nameAr: 'أرض الحساب الناقص', area: '3', areaUnit: 'فدان' });
    const cycle = (await call('cycles', {
      landName: 'أرض الحساب الناقص',
      cropItemId: WHEAT,
      plantedOn: '2028-02-01',
    })) as { item: { number: string } };

    await query.run(
      `UPDATE settings_all SET cash_account = NULL WHERE company_id = current_setting('kayan.company_id')::uuid`,
    );
    const before = journalCalls.length;
    await expect(
      call('cycles/expenses', { cycleNumber: cycle.item.number, kind: 'SEEDS', amount: '400' }),
    ).rejects.toThrow(/مفيش حساب «الدفع \(النقدية أو البنك\)»/);
    // Nothing was written and nothing was posted.
    expect(journalCalls).toHaveLength(before);
    const written = await query.rows(
      `SELECT count(*)::int AS n FROM cycle_expenses e JOIN cycles c ON c.id = e.cycle_id WHERE c.number = $1`,
      [cycle.item.number],
    );
    expect(written[0].n).toBe(0);

    // And the same for the account of the kind itself.
    await call('settings', { finishedWarehouse: 'WH-1', cashAccount: '01010101' });
    await query.run(
      `UPDATE settings_all SET seeds_account = NULL WHERE company_id = current_setting('kayan.company_id')::uuid`,
    );
    await expect(
      call('cycles/expenses', { cycleNumber: cycle.item.number, kind: 'SEEDS', amount: '400' }),
    ).rejects.toThrow(/مفيش حساب «التقاوي والأسمدة»/);
    expect(journalCalls).toHaveLength(before);
    await call('settings', { finishedWarehouse: 'WH-1', seedsAccount: '5104' });
  });

  it('posts the land rent once, on the day its period starts, and spreads the same money over the cycles', async () => {
    await call('lands', { nameAr: 'أرض إيجار اليومية', area: '4', areaUnit: 'فدان' });
    const cycle = (await call('cycles', {
      landName: 'أرض إيجار اليومية',
      cropItemId: WHEAT,
      plantedOn: '2028-03-01',
      expectedHarvestOn: '2028-06-30',
    })) as { item: { number: string } };

    const before = journalCalls.length;
    const rent = (await call('lands/rents', {
      landName: 'أرض إيجار اليومية',
      amount: '9000',
      periodFrom: '2028-03-01',
      periodTo: '2028-05-31',
    })) as { item: Record<string, unknown> };

    expect(journalCalls).toHaveLength(before + 1);
    const entry = journalCalls[before];
    expect(entry.entryDate).toBe('2028-03-01');
    expect(entry.lines).toEqual([
      { accountCode: '5105', debit: '9000.0000', description: expect.any(String) },
      { accountCode: '01010101', credit: '9000.0000', description: expect.any(String) },
    ]);
    expect(debits(entry)).toBe(credits(entry));
    expect(rent.item.journalNumber).toBe(`JV-${before + 1}`);

    // One payment, and the cost it leaves on the cycle that used the land.
    const spread = await query.rows(
      `SELECT count(*)::int AS n FROM cycle_expenses e JOIN cycles c ON c.id = e.cycle_id WHERE c.number = $1`,
      [cycle.item.number],
    );
    expect(spread[0].n).toBe(1);
  });

  it("keeps 1.4.1's defaults for a company that never opened the settings, and waits for its accounts", async () => {
    // Company B has no settings row at all: every setting is at its default.
    // The one thing it must choose before a harvest is the store the crop
    // lands in, so the test chooses it the way the screen would.
    await call('settings', { finishedWarehouse: 'WH-1' }, COMPANY_B);
    await call('lands', { nameAr: 'أرض الافتراضي', area: '8', areaUnit: 'فدان' }, COMPANY_B);
    const cycle = (await call(
      'cycles',
      { landName: 'أرض الافتراضي', cropItemId: WHEAT, plantedOn: '2026-01-01', plantedArea: '4', plantedAreaUnit: 'فدان' },
      COMPANY_B,
    )) as { item: { number: string } };
    // No account picked yet, so no expense is posted against a guess: it is
    // refused with the name of the box that is empty.
    await expect(
      call('cycles/expenses', { cycleNumber: cycle.item.number, kind: 'SEEDS', amount: '2000' }, COMPANY_B),
    ).rejects.toThrow(/مفيش حساب «التقاوي والأسمدة»/);
    await call(
      'settings',
      {
        laborAccount: '5101',
        waterAccount: '5102',
        equipmentAccount: '5103',
        seedsAccount: '5104',
        otherAccount: '5105',
        cashAccount: '01010101',
      },
      COMPANY_B,
    );
    await call('cycles/expenses', { cycleNumber: cycle.item.number, kind: 'SEEDS', amount: '2000' }, COMPANY_B);
    await call('cycles/harvests', { cycleNumber: cycle.item.number, quantity: '600' }, COMPANY_B);

    const settings = (await call('settings', { finishedWarehouse: 'WH-1',}, COMPANY_B, 'GET')) as { items: Record<string, unknown>[] };
    // A company that never opened the screen reads the values 1.4.1 behaved
    // with, under the keys the one settings form draws.
    expect(settings.items[0]).toMatchObject({
      areaUnit: 'فدان',
      defaultWarehouse: '',
      harvestAtCost: false,
      rentMethod: 'AREA_DAYS',
      overheadMonthly: '0.0000',
      overheadPercent: '0.0000',
      reportPeriod: 'ALL',
      harvestAlertDays: '0',
    });

    // The same figures 1.4.1 gave: 4 feddans, 600 harvested, 2,000 spent.
    const report = (await call('reports/cycles', {}, COMPANY_B, 'GET')) as { items: Record<string, string>[] };
    expect(report.items.find((row) => row.number === cycle.item.number)).toMatchObject({
      areaUnitLabel: 'فدان',
      yieldPerUnit: '150.0000',
      costPerUnit: '500.0000',
      totalCost: '2000.0000',
    });

    // Nothing was added behind the farm's back: no general expenses, no rent.
    const extra = await query.rows(
      `SELECT (SELECT count(*)::int FROM cycle_expenses WHERE overhead) AS overhead,
              (SELECT count(*)::int FROM land_rents) AS rents`,
    );
    expect(extra[0]).toEqual({ overhead: 0, rents: 0 });
  });

  it('puts every crop and season side by side: area, yield, cost, revenue and profit', async () => {
    await call('settings', { finishedWarehouse: 'WH-1', harvestAtCost: false });
    // A fresh land and two crops in two seasons, so the figures below are the
    // report's own and not the accumulation of every earlier case.
    await call('lands', { nameAr: 'أرض المواسم', area: '8', areaUnit: 'فدان' });
    const wheat = (await call('cycles', {
      landName: 'أرض المواسم',
      cropItemId: WHEAT,
      plantedOn: '2029-10-01',
      expectedHarvestOn: '2030-03-01',
      plantedArea: '4',
      plantedAreaUnit: 'فدان',
    })) as { item: { number: string } };
    await call('cycles/harvests', { cycleNumber: wheat.item.number, quantity: '800', harvestDate: '2030-03-01' });
    await call('cycles/expenses', {
      cycleNumber: wheat.item.number,
      kind: 'SEEDS',
      amount: '4000',
    });

    const cotton = (await call('cycles', {
      landName: 'أرض المواسم',
      cropItemId: COTTON,
      plantedOn: '2030-04-01',
      expectedHarvestOn: '2030-09-01',
      plantedArea: '4',
      plantedAreaUnit: 'فدان',
    })) as { item: { number: string } };
    await call('cycles/harvests', { cycleNumber: cotton.item.number, quantity: '600', harvestDate: '2030-09-01' });
    await call('cycles/expenses', { cycleNumber: cotton.item.number, kind: 'SEEDS', amount: '9000' });

    const report = (await call('reports/seasons', {}, COMPANY_A, 'GET')) as {
      items: Record<string, string | number>[];
    };
    // Only the two seasons this case planted; earlier cases left their own.
    const mine = report.items.filter((row) => Number(row.season) >= 2029);
    expect(mine).toEqual([
      // Cotton was planted in 2030, so it is the newer season and comes first.
      {
        cropName: 'قطن',
        season: 2030,
        cycles: 1,
        area: '4.0000',
        areaUnitLabel: 'فدان',
        harvestedQty: '600.0000',
        yieldPerUnit: '150.0000',
        totalCost: '9000.0000',
        costPerUnit: '2250.0000',
        salePrice: '30.0000',
        revenue: '18000.0000',
        profit: '9000.0000',
      },
      {
        cropName: 'قمح',
        season: 2029,
        cycles: 1,
        area: '4.0000',
        areaUnitLabel: 'فدان',
        harvestedQty: '800.0000',
        yieldPerUnit: '200.0000',
        totalCost: '4000.0000',
        costPerUnit: '1000.0000',
        salePrice: '18.0000',
        revenue: '14400.0000',
        profit: '10400.0000',
      },
    ]);
  });

  it('returns supplies against the issue the storekeeper is holding, not against a typed cycle', async () => {
    // An issue the farm made from a cycle, read back as the list the return
    // screen offers: one row, with what is still out.
    const cycles = (await call('cycles', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    const cycle = cycles.items.find((row) => row.number === 'AG-000001')!;
    await call('cycles/supplies', {
      cycleNumber: cycle.number,
      itemId: FERTILIZER,
      quantity: '30',
      movedOn: '2027-09-01',
    });
    const offered = (await call('choices/supply-issues', {}, COMPANY_A, 'GET')) as {
      items: { id: string; nameAr: string }[];
    };
    const issue = offered.items.find((row) => row.nameAr.startsWith(cycle.number));
    expect(issue).toBeDefined();

    // The return names only the issue and the quantity: the cycle, the item,
    // the store and the cost all come from the issue itself.
    const back = (await call('cycles/supplies/returns', {
      supplyId: issue!.id,
      quantity: '5',
      movedOn: '2027-09-02',
    })) as { item: Record<string, string> };
    expect(back.item.quantity).toBe('5.0000');
    expect(Number(back.item.cost)).toBeGreaterThan(0);
    // More than what is still out is refused, with the remaining figure named.
    await expect(
      call('cycles/supplies/returns', { supplyId: issue!.id, quantity: '99999' }),
    ).rejects.toThrow(/أكبر من المصروف/);
  });

  it('refuses a harvest until the farm names its finished-goods store, then lands the crop there', async () => {
    // The empty box: the harvest is refused by name, and nothing enters any
    // store.
    await db.exec('UPDATE plugin_agriculture.settings_all SET finished_warehouse = NULL');
    const before = stockCalls.length;
    await expect(
      call('cycles/harvests', { cycleNumber: 'AG-000001', quantity: '25', harvestDate: '2027-05-01' }),
    ).rejects.toThrow(/مخزن المنتج النهائي.*إعدادات الزراعة/);
    expect(stockCalls).toHaveLength(before);

    // The screen saves the store; the same harvest then lands in it.
    const saved = (await call('settings', { finishedWarehouse: 'WH-1' })) as {
      item: Record<string, string>;
    };
    expect(saved.item.finishedWarehouse).toBe('WH-1');
    await call('cycles/harvests', { cycleNumber: 'AG-000001', quantity: '25', harvestDate: '2027-05-01' });
    expect(stockCalls[stockCalls.length - 1].warehouseId).toBe('77777777-7777-4777-8777-777777777777');
  });
});
