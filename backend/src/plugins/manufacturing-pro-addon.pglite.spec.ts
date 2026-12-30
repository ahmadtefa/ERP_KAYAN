import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';

import { parseManifest } from './plugin-manifest';

/**
 * The advanced manufacturing add-on as it actually ships, on a real PostgreSQL
 * engine with two companies in the same database.
 *
 * The package's own manifest and code are loaded from `addons/manufacturing-pro`
 * and its migration runs on PGlite, so the SQL a customer's installation will
 * run is the SQL exercised here. The program is stubbed at its three doors (item
 * lookup, stock movement, journal entry); the stubs record what they were asked
 * for, which is how these cases prove the add-on asked the program for the right
 * movement rather than that it computed a number twice.
 */
const addonDir = join(__dirname, '..', '..', '..', 'addons', 'manufacturing-pro');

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
    schema: 'plugin_manufacturing_pro',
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

const BREAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOUGH = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FLOUR = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SALT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const GHEE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const BUTTER = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const LOT_ITEM = '99999999-9999-4999-8999-999999999998';

const ITEMS: Record<string, { code: string; nameAr: string }> = {
  [BREAD]: { code: 'FG-001', nameAr: 'خبز مشرح' },
  [DOUGH]: { code: 'SF-001', nameAr: 'عجين' },
  [FLOUR]: { code: 'RM-001', nameAr: 'دقيق' },
  [SALT]: { code: 'RM-002', nameAr: 'ملح' },
  [GHEE]: { code: 'RM-003', nameAr: 'سمن' },
  [BUTTER]: { code: 'RM-004', nameAr: 'زبدة' },
  [LOT_ITEM]: { code: 'FG-LOT', nameAr: 'جبن معتّق' },
};

/** The program's own valuation, as the stock door reports it back. */
const COSTS: Record<string, string> = {
  [FLOUR]: '10.0000',
  [SALT]: '2.0000',
  [GHEE]: '40.0000',
  [BUTTER]: '45.0000',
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

describe('the advanced manufacturing add-on on a real database', () => {
  let db: PGlite;
  let query: ReturnType<typeof adapter>;
  let stockCalls: {
    reason: string;
    warehouseId?: string;
    lines: { itemId: string; quantity: string; unitCost?: string; batchId?: string }[];
  }[];
  let journalCalls: { description?: string; lines: { accountRole?: string; accountCode?: string; debit?: string; credit?: string }[] }[];
  let lotCalls: {
    itemId: string;
    quantity: string;
    batchNumber?: string;
    expiryDate?: string;
    sourceType?: string;
    sourceId?: string;
    sourceNumber?: string;
  }[];
  let refuseJournal: boolean;

  const WAREHOUSE = '12345678-1234-4234-8234-123456789012';
  /** The finished-goods store the workshop names once in its settings. */
  const FINISHED_STORE = '87654321-4321-4321-8321-210987654321';

  const core = {
    findWarehouse: async (nameOrCode: string) => {
      if (['WH-MAIN', 'المخزن الرئيسي'].includes(nameOrCode)) {
        return { id: WAREHOUSE, code: 'WH-MAIN', nameAr: 'المخزن الرئيسي' };
      }
      if (['WH-FG', 'مخزن المنتج النهائي'].includes(nameOrCode)) {
        return { id: FINISHED_STORE, code: 'WH-FG', nameAr: 'مخزن المنتج النهائي' };
      }
      throw new Error(`مفيش مخزن بالاسم أو الكود «${nameOrCode}» في فرعك.`);
    },
    itemAvailability: async (itemId: string) => ({
      itemId,
      quantity: itemId === FLOUR ? '40' : '0',
      value: '0',
    }),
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
        isStockTracked: true,
        requiresBatch: id === LOT_ITEM,
      };
    },
    recordLot: async (request: {
      itemId: string;
      quantity: string;
      batchNumber?: string;
      expiryDate?: string;
      sourceType?: string;
      sourceId?: string;
      sourceNumber?: string;
    }) => {
      lotCalls.push(request);
      return { batchId: '55555555-5555-4555-8555-555555555555', batchNumber: request.batchNumber ?? 'LOT-AUTO' };
    },
    adjustStock: async (request: {
      reason: string;
      warehouseId?: string;
      lines: { itemId: string; quantity: string; unitCost?: string; batchId?: string }[];
    }) => {
      stockCalls.push(request);
      const lines = request.lines.map((line) => {
        const quantity = Math.abs(Number(line.quantity));
        const unitCost = line.unitCost ?? COSTS[line.itemId] ?? '0.0000';
        return { itemId: line.itemId, unitCost, totalCost: (quantity * Number(unitCost)).toFixed(4) };
      });
      const value = lines.reduce((total, line) => total + Number(line.totalCost), 0).toFixed(4);
      return {
        documentId: '99999999-9999-4999-8999-999999999999',
        documentNumber: `ADJ-${stockCalls.length}`,
        value,
        lines,
        reclassJournalId: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
        reclassJournalNumber: `JV-${stockCalls.length}`,
        reclassStatus: 'posted' as const,
      };
    },
    postJournal: async (request: {
      description?: string;
      lines: { accountRole?: string; accountCode?: string; debit?: string; credit?: string }[];
    }) => {
      journalCalls.push(request);
      if (refuseJournal) {
        refuseJournal = false;
        throw new Error('الحساب المطلوب مش موجود في دليل حسابات الشركة.');
      }
      return {
        id: '77777777-7777-4777-8777-777777777777',
        number: `JV-C-${journalCalls.length}`,
        status: 'posted' as const,
        needsApproval: false,
        totalDebit: '0.0000',
        totalCredit: '0.0000',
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
    await db.exec('CREATE SCHEMA plugin_manufacturing_pro');
    // The frame's own tables, as far as this add-on's guard reads them.
    await db.exec('CREATE TABLE IF NOT EXISTS public.companies (id uuid PRIMARY KEY, code text)');
    await db.exec('CREATE TABLE IF NOT EXISTS public.plugins (id text PRIMARY KEY)');
    await db.exec(
      `CREATE TABLE IF NOT EXISTS public.plugin_companies (
         "pluginId" text NOT NULL,
         "companyId" uuid NOT NULL,
         enabled boolean NOT NULL DEFAULT true,
         PRIMARY KEY ("pluginId", "companyId"))`,
    );
    // The chart the settings screen picks its accounts from.
    await db.exec(`
      CREATE TABLE IF NOT EXISTS public.accounts (
        id uuid PRIMARY KEY,
        "companyId" uuid NOT NULL,
        code text NOT NULL,
        "nameAr" text NOT NULL,
        type text NOT NULL,
        "isPostable" boolean NOT NULL DEFAULT true,
        "isActive" boolean NOT NULL DEFAULT true,
        "deletedAt" timestamptz
      );
    `);
    await db.exec(`
      INSERT INTO public.accounts (id, "companyId", code, "nameAr", type, "isPostable", "isActive")
      VALUES
        ('00000000-0000-4000-8000-0000000000a1', '${COMPANY_A}', '05020101', 'الرواتب والأجور', 'EXPENSE', true, true),
        ('00000000-0000-4000-8000-0000000000a2', '${COMPANY_A}', '05020114', 'مصروفات متنوعة', 'EXPENSE', true, true),
        ('00000000-0000-4000-8000-0000000000a3', '${COMPANY_A}', '0502', 'مصروفات تشغيل', 'EXPENSE', false, true)
    `);
    await db.exec(`INSERT INTO public.companies (id, code) VALUES ('${COMPANY_A}', 'A'), ('${COMPANY_B}', 'B')`);
    await db.exec(`INSERT INTO public.plugins (id) VALUES ('manufacturing'), ('manufacturing-pro')`);
    await db.exec('SET search_path TO plugin_manufacturing_pro, public');
    await db.exec(`SET kayan.company_id = '${COMPANY_A}'`);
    for (const migration of [...addon.manifest.migrations].sort()) {
      await db.exec(readFileSync(join(addonDir, 'migrations', migration), 'utf8'));
    }
    query = adapter(db);
  }, 120_000);

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    stockCalls = [];
    journalCalls = [];
    lotCalls = [];
    refuseJournal = false;
    // Both workshops named their finished-goods store once, the way the
    // settings screen does. A case about the empty box clears it itself.
    await db.exec(
      `INSERT INTO plugin_manufacturing_pro.settings_all (company_id, finished_warehouse)
         VALUES ('${COMPANY_A}', 'WH-FG'), ('${COMPANY_B}', 'WH-FG')
       ON CONFLICT (company_id) DO UPDATE SET finished_warehouse = EXCLUDED.finished_warehouse`,
    );
  });

  it('declares the whole shape: orders, recipes, standard cost, settings and five reports', () => {
    expect(addon.manifest.id).toBe('manufacturing-pro');
    expect(addon.manifest.coreCapabilities).toEqual([
      'masterdata.read',
      'stock.adjust',
      'journal.post',
      'stock.balance.read',
      'stock.lot.record',
    ]);
    const declared = new Set((addon.manifest.permissions ?? []).map((permission) => permission.code));
    for (const entry of addon.routes) expect(declared.has(entry.permission)).toBe(true);
    for (const screen of addon.manifest.screens) {
      if (!screen.permission) continue;
      expect(declared.has(screen.permission)).toBe(true);
      const method = screen.type === 'form' ? 'POST' : 'GET';
      expect(addon.routes.some((entry) => entry.path === screen.endpoint && entry.method === method)).toBe(true);
    }
    const ids = addon.manifest.screens.map((screen) => screen.id);
    for (const expected of [
      'orders',
      'order-issue',
      'order-receipt',
      'order-cost',
      'bom-levels',
      'standards',
      'settings',
      'report-period',
      'report-item-cost',
      'report-scrap',
      'report-consumption',
      'report-variance',
    ]) {
      expect(ids).toContain(expected);
    }
  });

  it('builds a multi-level recipe and explodes it down to what is actually bought', async () => {
    // Dough is made from flour and salt; bread is made from dough and ghee.
    await call('boms', { code: 'SF-DOUGH', itemId: DOUGH, outputQty: '10' });
    await call('boms/lines', { bomCode: 'SF-DOUGH', componentItemId: FLOUR, qtyPerUnit: '10' });
    await call('boms/lines', { bomCode: 'SF-DOUGH', componentItemId: SALT, qtyPerUnit: '0.2' });
    await call('boms', { code: 'FG-BREAD', itemId: BREAD, outputQty: '1' });
    await call('boms/lines', { bomCode: 'FG-BREAD', componentItemId: DOUGH, qtyPerUnit: '0.5' });
    await call('boms/lines', { bomCode: 'FG-BREAD', componentItemId: GHEE, qtyPerUnit: '0.05', scrapPercent: '10' });

    await expect(call('boms', { code: 'FG-BREAD', itemId: BREAD })).rejects.toThrow(/وصفة بالفعل/);

    const levels = (await call('boms/explosion', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    const bread = levels.items.filter((row) => row.bomCode === 'FG-BREAD');
    // The dough is made, so the order needs the flour and salt inside it.
    expect(bread.map((row) => row.itemName).sort()).toEqual(['دقيق', 'سمن', 'ملح'].sort());
    expect(bread.find((row) => row.itemName === 'دقيق')?.qtyPerUnit).toBe('0.500000');
    expect(bread.find((row) => row.itemName === 'ملح')?.qtyPerUnit).toBe('0.010000');
    // The standard scrap allowance asks for more ghee than the drawing says.
    expect(bread.find((row) => row.itemName === 'سمن')?.qtyPerUnit).toBe('0.055000');
  });

  it('refuses a recipe that loops back on itself', async () => {
    await call('boms', { code: 'SF-LOOP', itemId: SALT, outputQty: '1' });
    await call('boms/lines', { bomCode: 'SF-LOOP', componentItemId: FLOUR, qtyPerUnit: '1' });
    await call('boms', { code: 'RM-LOOP', itemId: FLOUR, outputQty: '1' });
    await call('boms/lines', { bomCode: 'RM-LOOP', componentItemId: SALT, qtyPerUnit: '1' });
    await expect(call('boms/explosion', {}, COMPANY_A, 'GET')).rejects.toThrow(/دورة في الوصفات/);
    await db.exec(`DELETE FROM bom_lines WHERE bom_id IN (SELECT id FROM boms WHERE code IN ('SF-LOOP','RM-LOOP'))`);
    await db.exec(`DELETE FROM boms WHERE code IN ('SF-LOOP','RM-LOOP')`);
  });

  it('runs an order end to end: plan, start, partial issue, partial receipt, labour and close', async () => {
    await call('standards', { itemId: BREAD, materialCost: '3', laborCost: '1', overheadCost: '0.5' });

    const created = (await call('orders', { bomCode: 'FG-BREAD', plannedQty: '100', plannedStart: '2026-12-17' })) as {
      item: Record<string, string>;
    };
    expect(created.item.number).toBe('MP-000001');
    expect(created.item.status).toBe('PLANNED');
    // 100 units at (3 + 1 + 0.5) standard.
    expect(created.item.standardCost).toBe('450.0000');

    // Nothing moves before the order starts.
    await expect(call('orders/issue', { number: 'MP-000001' })).rejects.toThrow(/مش شغال/);
    await call('orders/start', { number: 'MP-000001' });

    const components = (await call('orders/components', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    const flour = components.items.find((row) => row.itemName === 'دقيق');
    expect(flour?.required).toBe('50.0000');

    // A part of one component only, then the rest of everything.
    await call('orders/issue', { number: 'MP-000001', itemId: FLOUR, quantity: '20' });
    expect(stockCalls[0].lines).toEqual([{ itemId: FLOUR, quantity: '-20.0000' }]);
    await call('orders/issue', { number: 'MP-000001' });
    const second = stockCalls[1].lines.map((line) => line.itemId).sort();
    expect(second).toEqual([FLOUR, GHEE, SALT].sort());

    // 20 + 30 flour at 10, salt 1 at 2, ghee 5.5 at 40 = 722 of material.
    const afterIssues = await query.rows(
      'SELECT material_cost::text AS cost FROM production_orders WHERE number = $1',
      ['MP-000001'],
    );
    expect(afterIssues[0].cost).toBe('722.0000');

    // 4 hours: labour 40 and overhead 20, carried by one balanced entry.
    await call('settings', { laborAccount: '5101', overheadAccount: '5102' });
    const cost = (await call('orders/cost', { number: 'MP-000001', hours: '4', laborRate: '10', overheadRate: '5' })) as {
      item: Record<string, string>;
    };
    expect(cost.item.labor).toBe('40.0000');
    expect(cost.item.overhead).toBe('20.0000');
    expect(journalCalls[0].lines).toEqual([
      { accountRole: 'workInProgress', debit: '60.0000', description: expect.any(String) },
      { accountCode: '5101', credit: '40.0000', description: expect.any(String) },
      { accountCode: '5102', credit: '20.0000', description: expect.any(String) },
    ]);

    // Half the order comes out now, the rest later: each receipt carries what
    // has been spent since the last one.
    const first = (await call('orders/receipt', { number: 'MP-000001', goodQty: '50', scrapQty: '2' })) as {
      item: Record<string, string>;
    };
    // (722 + 60) / 50 = 15.64 per good unit.
    expect(first.item.unitCost).toBe('15.6400');
    expect(stockCalls[2].lines).toEqual([{ itemId: BREAD, quantity: '52.0000', unitCost: '15.6400' }]);
    expect(stockCalls[3].lines).toEqual([{ itemId: BREAD, quantity: '-2.0000' }]);

    const second2 = (await call('orders/receipt', { number: 'MP-000001', goodQty: '48' })) as {
      item: Record<string, string>;
    };
    // Nothing new was spent, so the second half carries no further cost.
    expect(second2.item.unitCost).toBe('0.0000');

    const closed = (await call('orders/close', { number: 'MP-000001' })) as { item: Record<string, string> };
    expect(closed.item.status).toBe('CLOSED');
    expect(closed.item.actualCost).toBe('782.0000');
    expect(closed.item.variance).toBe('332.0000');

    const scrap = (await call('reports/scrap', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    expect(scrap.items[0]).toMatchObject({ number: 'MP-000001', scrapQty: '2.0000', scrapPercent: '2.00' });
  });

  it('offers the company\'s own chart, and only what a transfer may post to', async () => {
    const answer = (await call('choices/accounts', {}, COMPANY_A, 'GET')) as {
      items: Record<string, string>[];
    };
    // The heading account («0502») is in the chart but nothing posts to it, so
    // it is not offered.
    expect(answer.items.map((row) => row.value)).toEqual(['05020101', '05020114']);
    expect(answer.items[0].nameAr).toBe('الرواتب والأجور (05020101)');
  });

  it('keeps an account the settings screen was not given, instead of wiping it', async () => {
    await call('settings', { laborAccount: '5101', overheadAccount: '5102' });
    const after = (await call('settings', { laborAccount: '', overheadAccount: '' })) as {
      item: Record<string, string>;
    };
    expect(after.item).toMatchObject({ laborAccount: '5101', overheadAccount: '5102' });
  });

  it('needs an account before it posts labour, and says which one is missing', async () => {
    await call('orders', { bomCode: 'FG-BREAD', plannedQty: '10' });
    await call('orders/start', { number: 'MP-000002' });
    // An empty box keeps its account now, so the missing account is emptied on
    // purpose - that is the state a company is in when its chart has no account
    // for labour at all.
    await query.run(
      `UPDATE settings SET labor_account = NULL, overhead_account = NULL WHERE company_id = current_setting('kayan.company_id')::uuid`,
    );
    await expect(
      call('orders/cost', { number: 'MP-000002', hours: '2', laborRate: '10', overheadRate: '0' }),
    ).rejects.toThrow(/حساب للأجرة/);
    expect(journalCalls).toHaveLength(0);
  });

  it('refuses every route when the company runs the simple add-on instead', async () => {
    await db.exec(
      `INSERT INTO public.plugin_companies ("pluginId", "companyId", enabled) VALUES ('manufacturing', '${COMPANY_A}', true)`,
    );
    await expect(call('orders', {}, COMPANY_A, 'GET')).rejects.toThrow(/التصنيع المتقدم/);
    await expect(call('boms', {}, COMPANY_A, 'GET')).rejects.toThrow(/التصنيع المتقدم/);
    // Company B is untouched by company A's activation.
    const b = (await call('orders', {}, COMPANY_B, 'GET')) as { items: unknown[] };
    expect(b.items).toEqual([]);
    await db.exec(`DELETE FROM public.plugin_companies WHERE "companyId" = '${COMPANY_A}'`);
  });

  it('keeps two companies apart: their own orders, their own numbers, their own lists', async () => {
    // Company B has no recipe of its own, so it cannot plan against company A's.
    await expect(call('orders', { bomCode: 'FG-BREAD', plannedQty: '5' }, COMPANY_B)).rejects.toThrow(/مفيش وصفة/);
    expect((await call('boms', {}, COMPANY_B, 'GET')) as { items: unknown[] }).toEqual({ items: [] });

    await call('boms', { code: 'FG-BREAD', itemId: BREAD, outputQty: '1' }, COMPANY_B);
    await call('boms/lines', { bomCode: 'FG-BREAD', componentItemId: FLOUR, qtyPerUnit: '1' }, COMPANY_B);
    const inB = (await call('orders', { bomCode: 'FG-BREAD', plannedQty: '5' }, COMPANY_B)) as {
      item: Record<string, string>;
    };
    // Company B's first order is number one, not the next number of company A's.
    expect(inB.item.number).toBe('MP-000001');
    const listA = (await call('orders', {}, COMPANY_A, 'GET')) as { items: Record<string, unknown>[] };
    const listB = (await call('orders', {}, COMPANY_B, 'GET')) as { items: Record<string, unknown>[] };
    expect(listA.items.map((row) => row.number)).toContain('MP-000001');
    expect(listB.items).toHaveLength(1);
    // The same number in the two companies is two different orders.
    expect(listB.items[0].itemName).toBe('خبز مشرح');
    await db.exec(`SET kayan.company_id = '${COMPANY_B}'`);
    const bOnly = await query.rows('SELECT count(*)::int AS n FROM production_orders WHERE planned_qty = 100');
    expect(bOnly[0].n).toBe(0);
  });

  it('books time at a work centre and carries it into the order through one entry', async () => {
    await call('work-centers', { code: 'WC-OVEN', nameAr: 'فرن', costPerHour: '60', costAccount: '5105' });
    await call('routings', { bomCode: 'FG-BREAD', stepNo: '10', workCenterCode: 'WC-OVEN', minutesPerUnit: '2' });
    const routings = (await call('routings', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    expect(routings.items[0]).toMatchObject({ bomCode: 'FG-BREAD', stepNo: 10, workCenterName: 'فرن' });

    // 90 minutes at 60 an hour is 90, carried to the centre's own account.
    const booked = (await call('orders/time', {
      number: 'MP-000002',
      workCenterCode: 'WC-OVEN',
      minutes: '90',
      bookedOn: '2026-12-17',
    })) as { item: Record<string, string> };
    expect(booked.item.amount).toBe('90.0000');
    expect(journalCalls[0].lines).toEqual([
      { accountRole: 'workInProgress', debit: '90.0000', description: expect.any(String) },
      { accountCode: '5105', credit: '90.0000', description: expect.any(String) },
    ]);
    const order = await query.rows('SELECT labor_cost::text AS cost FROM production_orders WHERE number = $1', [
      'MP-000002',
    ]);
    expect(order[0].cost).toBe('90.0000');

    // A centre with no account is refused before anything is posted.
    await call('work-centers', { code: 'WC-PACK', nameAr: 'تغليف', costPerHour: '20' });
    await expect(
      call('orders/time', { number: 'MP-000002', workCenterCode: 'WC-PACK', minutes: '30' }),
    ).rejects.toThrow(/من غير حساب تكلفة/);
    expect(journalCalls).toHaveLength(1);
  });

  it('refuses a receipt until the workshop names its finished-goods store, then lands it there', async () => {
    await call('boms', { code: 'FG-NOSTORE', itemId: SALT, outputQty: '1' });
    await call('boms/lines', { bomCode: 'FG-NOSTORE', componentItemId: FLOUR, qtyPerUnit: '1' });
    const order = (await call('orders', { bomCode: 'FG-NOSTORE', plannedQty: '5' })) as {
      item: Record<string, string>;
    };
    await call('orders/start', { number: order.item.number });
    await call('orders/issue', { number: order.item.number });

    // The empty box: the receipt is refused by name, before anything arrives.
    await db.exec(
      `UPDATE plugin_manufacturing_pro.settings_all SET finished_warehouse = NULL WHERE company_id = '${COMPANY_A}'`,
    );
    const before = stockCalls.length;
    await expect(call('orders/receipt', { number: order.item.number, goodQty: '5' })).rejects.toThrow(
      /مخزن المنتج النهائي.*إعدادات التصنيع المتقدم/,
    );
    expect(stockCalls).toHaveLength(before);

    // The screen saves the store; the same receipt then lands in it.
    const saved = (await call('settings', { finishedWarehouse: 'WH-FG' })) as { item: Record<string, string> };
    expect(saved.item.finishedWarehouse).toBe('WH-FG');
    await call('orders/receipt', { number: order.item.number, goodQty: '5' });
    expect(stockCalls[stockCalls.length - 1].warehouseId).toBe(FINISHED_STORE);
  });

  it('receives a by-product at its share of the order cost, and the main item at the rest', async () => {
    await call('boms', { code: 'BY-GHEE', itemId: GHEE, outputQty: '1' });
    await call('boms/lines', { bomCode: 'BY-GHEE', componentItemId: FLOUR, qtyPerUnit: '1' });
    await call('boms/by-products', { bomCode: 'BY-GHEE', itemId: BUTTER, qtyPerUnit: '0.1', costSharePercent: '20' });

    const order = (await call('orders', { bomCode: 'BY-GHEE', plannedQty: '10' })) as { item: Record<string, string> };
    await call('orders/start', { number: order.item.number });
    await call('orders/issue', { number: order.item.number });
    // 10 flour at 10 = 100 of material.
    const receipt = (await call('orders/receipt', { number: order.item.number, goodQty: '10' })) as {
      item: Record<string, string>;
    };
    // The main item carries 80 of it (8 a unit); the butter carries 20 over 1 unit.
    expect(receipt.item.unitCost).toBe('8.0000');
    const lines = stockCalls[stockCalls.length - 1].lines;
    expect(lines).toEqual([
      { itemId: GHEE, quantity: '10.0000', unitCost: '8.0000' },
      { itemId: BUTTER, quantity: '1.0000', unitCost: '20.0000' },
    ]);
  });

  it('records a quality check, and turns the scrap of a closed order into a rework order', async () => {
    await call('orders/quality', {
      number: 'MP-000001',
      checkName: 'الوزن',
      result: 'FAIL',
      checkedQty: '50',
      rejectedQty: '2',
      notes: 'أقل من الوزن',
    });
    const checks = (await call('orders/quality', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    expect(checks.items[0]).toMatchObject({ number: 'MP-000001', result: 'FAIL', rejectedQty: '2.0000' });

    const rework = (await call('orders/rework', { number: 'MP-000001' })) as { item: Record<string, string> };
    expect(rework.item).toMatchObject({ plannedQty: '2.0000', status: 'PLANNED', reworkOf: 'MP-000001' });
    // A rework order of an order that is still running is refused.
    await expect(call('orders/rework', { number: 'MP-000002' })).rejects.toThrow(/مش منتهي/);
  });

  it('works in a named warehouse, names the sales order, and plans against the shelf', async () => {
    const order = (await call('orders', {
      bomCode: 'FG-BREAD',
      plannedQty: '20',
      warehouseCode: 'WH-MAIN',
      salesOrderRef: 'SO-2026-14',
    })) as { item: Record<string, string> };
    expect(order.item.warehouseName).toBe('المخزن الرئيسي');
    expect(order.item.salesOrderRef).toBe('SO-2026-14');

    await call('orders/start', { number: order.item.number });
    await call('orders/issue', { number: order.item.number });
    // The materials left the order's own warehouse, not the branch default.
    expect(stockCalls[stockCalls.length - 1].warehouseId).toBe(WAREHOUSE);
    // The goods went into the workshop's finished-goods store: issuing and
    // receiving in the same store leaves the workshop with no finished store.
    await call('orders/receipt', { number: order.item.number, goodQty: '20' });
    expect(stockCalls[stockCalls.length - 1].warehouseId).toBe(FINISHED_STORE);

    // A warehouse nobody has is refused before an order exists.
    await expect(
      call('orders', { bomCode: 'FG-BREAD', plannedQty: '1', warehouseCode: 'WH-NOPE' }),
    ).rejects.toThrow(/مفيش مخزن/);

    // MRP: what the open orders still need against what the shelf holds. The
    // stub says the shelf has 40 of the flour.
    const mrp = (await call('reports/mrp', {}, COMPANY_A, 'GET')) as { items: Record<string, string>[] };
    const flour = mrp.items.find((row) => row.itemName === 'دقيق');
    expect(flour).toBeDefined();
    // the row names the item it is about, so the screen can open the item from it
    expect(flour!.itemId).toBe(FLOUR);
    expect(Number(flour!.required)).toBeGreaterThan(0);
    expect(flour!.available).toBe('40.0000');
    expect(flour!.shortage).toBe(Math.max(Number(flour!.required) - 40, 0).toFixed(4));
  });

  it('produces a lot-controlled item: the lot is recorded first and the movement names it', async () => {
    await call('boms', { code: 'FG-LOT', itemId: LOT_ITEM, outputQty: '1' });
    await call('boms/lines', { bomCode: 'FG-LOT', componentItemId: FLOUR, qtyPerUnit: '2' });
    const order = (await call('orders', { bomCode: 'FG-LOT', plannedQty: '5' })) as { item: Record<string, string> };
    await call('orders/start', { number: order.item.number });
    await call('orders/issue', { number: order.item.number });
    await call('orders/receipt', {
      number: order.item.number,
      goodQty: '5',
      lotNumber: 'LOT-17',
      expiryDate: '2027-06-30',
    });

    // The lot carries what was made, at the cost it was made at.
    expect(lotCalls).toHaveLength(1);
    expect(lotCalls[0]).toMatchObject({
      itemId: LOT_ITEM,
      quantity: '5.0000',
      batchNumber: 'LOT-17',
      expiryDate: '2027-06-30',
      // The lot names the production order that made it, so the program's lot
      // card leads back to this order.
      sourceType: 'PRODUCTION_ORDER',
      sourceNumber: order.item.number,
    });
    expect(lotCalls[0].sourceId).toMatch(/^[0-9a-f-]{36}$/);
    // And the add-on keeps the lot on the receipt it came from.
    await db.exec(`SET kayan.company_id = '${COMPANY_A}'`);
    const stored = await query.rows(
      'SELECT lot_number, lot_id FROM order_receipts WHERE lot_number IS NOT NULL ORDER BY created_at DESC LIMIT 1',
    );
    expect(stored[0]).toMatchObject({ lot_number: 'LOT-17' });
    // And the stock movement names that lot.
    const receiptLine = stockCalls[stockCalls.length - 1].lines[0];
    expect(receiptLine).toMatchObject({
      itemId: LOT_ITEM,
      quantity: '5.0000',
      batchId: '55555555-5555-4555-8555-555555555555',
    });
  });
});
