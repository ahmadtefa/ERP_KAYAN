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

interface StubItem {
  code: string;
  nameAr: string;
  isStockTracked: boolean;
}

const ITEMS: Record<string, StubItem> = {
  [WHEAT]: { code: 'CR-001', nameAr: 'قمح', isStockTracked: true },
  [COTTON]: { code: 'CR-002', nameAr: 'قطن', isStockTracked: true },
  [SERVICE]: { code: 'SRV-1', nameAr: 'خدمة حرث', isStockTracked: false },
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
  let stockCalls: { reason: string; reclass?: string; lines: { itemId: string; quantity: string; unitCost?: string }[] }[];
  let journalCalls: { description?: string; lines: { accountRole?: string; accountCode?: string; debit?: string; credit?: string }[] }[];
  let refuseStock: boolean;
  let refuseJournal: boolean;

  const core = {
    findItem: async (id: string) => {
      const item = ITEMS[id];
      if (!item) throw new Error('الصنف المختار مش موجود في شركة الجلسة الحالية.');
      return {
        id,
        code: item.code,
        nameAr: item.nameAr,
        nameEn: item.code,
        unit: 'كجم',
        salePrice: '0.0000',
        isStockTracked: item.isStockTracked,
        requiresBatch: false,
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
        lines: request.lines.map((line) => ({ itemId: line.itemId, unitCost: '0.0000', totalCost: '0.0000' })),
        reclassJournalId: null,
        reclassJournalNumber: null,
        reclassStatus: 'none' as const,
      };
    },
  };

  const fail = (message: string): never => {
    throw new Error(message);
  };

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
  }, 120_000);

  afterAll(async () => {
    await db.close();
  });

  beforeEach(() => {
    stockCalls = [];
    journalCalls = [];
    refuseStock = false;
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
      'report-cycles',
      'report-labor',
      'settings',
      'settings-save',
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
    // With the switch off (the default) the add-on posts no accounting entry.
    expect(journalCalls).toHaveLength(0);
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
    const listed = (await call('settings', {}, COMPANY_A, 'GET')) as { items: Record<string, unknown>[] };
    expect(listed.items[0]).toMatchObject({ harvestAtCost: false, harvestAtCostLabel: 'مقفول' });

    await expect(call('settings', { harvestAtCost: true, laborAccount: 'عمالة' })).rejects.toThrow(
      /لازم يكون أرقام دليل الحسابات/,
    );
    const saved = (await call('settings', {
      harvestAtCost: true,
      laborAccount: '5101',
      waterAccount: '5102',
      equipmentAccount: '5103',
      seedsAccount: '5104',
      otherAccount: '5105',
    })) as { item: Record<string, unknown> };
    expect(saved.item).toMatchObject({ harvestAtCost: true, harvestAtCostLabel: 'مفعّل', laborAccount: '5101' });
  });

  it('carries the cycle cost into stock when the switch is on, once per expense', async () => {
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
    expect(journalCalls).toHaveLength(1);
    expect(journalCalls[0].lines).toEqual([
      { accountRole: 'inventoryDifference', debit: '4000.0000', description: expect.any(String) },
      { accountCode: '5101', credit: '3000.0000', description: expect.any(String) },
      { accountCode: '5102', credit: '1000.0000', description: expect.any(String) },
    ]);
    const debits = journalCalls[0].lines.reduce((total, line) => total + Number(line.debit ?? 0), 0);
    const credits = journalCalls[0].lines.reduce((total, line) => total + Number(line.credit ?? 0), 0);
    expect(debits).toBe(credits);

    // The crop enters the store at that cost, with no reclassification.
    expect(stockCalls).toHaveLength(1);
    expect(stockCalls[0].reclass).toBe('none');
    expect(stockCalls[0].lines).toEqual([{ itemId: COTTON, quantity: '500.0000', unitCost: '8.0000' }]);
    expect(harvested.item.capitalizedCost).toBe('4000.0000');
    expect(harvested.item.costJournal).toBe('JV-1');

    // Those expenses are carried now, so a second harvest takes only what came
    // after them - here, nothing at all.
    await call('cycles/expenses', { cycleNumber: number, kind: 'EQUIPMENT', amount: '600' });
    const second = (await call('cycles/harvests', { cycleNumber: number, quantity: '100' })) as {
      item: Record<string, string>;
    };
    expect(journalCalls).toHaveLength(2);
    expect(journalCalls[1].lines).toEqual([
      { accountRole: 'inventoryDifference', debit: '600.0000', description: expect.any(String) },
      { accountCode: '5103', credit: '600.0000', description: expect.any(String) },
    ]);
    expect(second.item.capitalizedCost).toBe('600.0000');
  });

  it('refuses the harvest before it moves anything when an account is missing', async () => {
    await call('settings', { harvestAtCost: true, laborAccount: '5101' });
    const cycle = (await call('cycles', {
      landName: 'أرض الغربي',
      cropItemId: WHEAT,
      plantedOn: '2026-12-06',
    })) as { item: { number: string } };
    await call('cycles/expenses', { cycleNumber: cycle.item.number, kind: 'WATER', amount: '700' });

    await expect(
      call('cycles/harvests', { cycleNumber: cycle.item.number, quantity: '50' }),
    ).rejects.toThrow(/اكتب كود حساب المياه/);
    // Nothing moved and nothing was marked as carried.
    expect(stockCalls).toHaveLength(0);
    expect(journalCalls).toHaveLength(0);
    const pending = await query.rows(
      'SELECT capitalized, amount::text AS amount FROM cycle_expenses WHERE capitalized = false',
    );
    expect(pending.map((row) => row.amount)).toContain('700.0000');
  });

  it('says the program refused the entry, and does not mark the expenses as carried', async () => {
    await call('settings', { harvestAtCost: true, laborAccount: '5101', waterAccount: '5102' });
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
    expect(partRow).toMatchObject({ plantedArea: '3.5000', plantedAreaUnit: 'هكتار', yieldPerFeddan: '0.0000', costPerFeddan: '0.0000' });
  });

  it('starts a company with five labour types and lets the farm add its own', async () => {
    const seeded = (await call('labor-kinds', {}, COMPANY_A, 'GET')) as {
      items: { nameAr: string; sortOrder: number; isActiveLabel: string }[];
    };
    expect(seeded.items.map((kind) => kind.nameAr)).toEqual(['زراعة', 'حصاد', 'ري', 'نقل', 'أخرى']);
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
    await call('settings', { harvestAtCost: false });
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
});
