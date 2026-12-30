import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';

import { parseManifest } from './plugin-manifest';

/**
 * The dairy add-on («مزرعة الحلاب») as it actually ships, on a real PostgreSQL
 * engine with two companies in the same database.
 *
 * The package's own manifest, migration and code are loaded from
 * `addons/dairy`, so the SQL the add-on will run on a farm's installation is
 * the SQL exercised here. The program is stubbed at its stock and invoice
 * doors; the stub keeps a shelf so the value that comes back is a valuation and
 * not a constant, which is what makes the cost-per-litre and the per-outlet
 * profit assertions mean something.
 *
 * The cases follow a farm's own order: the herd, the milking, the ration off
 * the shelf, the treatment that keeps milk out of the tank, the service and the
 * calf, the milk that reaches the plant, the cheese made from it, and the shop
 * that sells it - then the two things that must never happen: another company
 * seeing any of it, and a refused stock movement leaving half a document
 * behind.
 */
const addonDir = join(__dirname, '..', '..', '..', 'addons', 'dairy');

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
    schema: 'plugin_dairy',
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

/** The two store ids the program's stub answers with. */
const PLANT_STORE = '00000000-0000-4000-8002-000000000001';
const FINISHED_STORE = '00000000-0000-4000-8002-000000000002';

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';

/** A company of its own for every case, so one case's milk never lands in another's report. */
let companies = 0;
function freshCompany(): string {
  companies += 1;
  return `33333333-3333-4333-8333-${String(companies).padStart(12, '0')}`;
}

const MILK = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CORN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CLOVER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MEDICINE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const CHEESE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const SALT = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const BATCH_PRODUCT = '99999999-9999-4999-8999-999999999999';
const CUSTOMER = '77777777-7777-4777-8777-777777777777';

interface StubItem {
  code: string;
  nameAr: string;
  unit: string;
  isStockTracked: boolean;
  requiresBatch: boolean;
  /** What the program already values the item at, per unit. */
  cost: number;
}

const ITEMS: Record<string, StubItem> = {
  [MILK]: { code: 'MILK', nameAr: 'لبن خام', unit: 'لتر', isStockTracked: true, requiresBatch: false, cost: 0 },
  [CORN]: { code: 'FEED-1', nameAr: 'ذرة صفراء', unit: 'كجم', isStockTracked: true, requiresBatch: false, cost: 9 },
  [CLOVER]: { code: 'FEED-2', nameAr: 'برسيم', unit: 'كجم', isStockTracked: true, requiresBatch: false, cost: 4 },
  [MEDICINE]: { code: 'MED-1', nameAr: 'مضاد حيوي', unit: 'علبة', isStockTracked: true, requiresBatch: false, cost: 150 },
  [CHEESE]: { code: 'CHZ-1', nameAr: 'جبنة بيضاء', unit: 'كجم', isStockTracked: true, requiresBatch: false, cost: 0 },
  [SALT]: { code: 'SALT', nameAr: 'ملح', unit: 'كجم', isStockTracked: true, requiresBatch: false, cost: 6 },
  [BATCH_PRODUCT]: { code: 'YOG', nameAr: 'زبادي', unit: 'علبة', isStockTracked: true, requiresBatch: true, cost: 0 },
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

interface StockCall {
  reason: string;
  reclass?: string;
  warehouseId?: string;
  lines: { itemId: string; quantity: string; unitCost?: string }[];
}

interface JournalCall {
  entryDate: string;
  description: string;
  lines: { accountCode?: string; accountRole?: string; debit?: string; credit?: string; description?: string }[];
}

interface InvoiceCall {
  customerId: string;
  invoiceDate: string;
  partsCost?: string;
  lines: { description: string; amount: string }[];
}

/** The company's chart, as activation fills the farm's accounts from. */
const CHART: [string, string, string][] = [
  ['01010301', 'المخزون', 'ASSET'],
  ['05010101', 'تكلفة المبيعات', 'EXPENSE'],
  ['05020101', 'الرواتب والأجور', 'EXPENSE'],
  ['05020107', 'المياه', 'EXPENSE'],
  ['05020121', 'أعلاف المزرعة', 'EXPENSE'],
  ['05020122', 'أدوية ولقاحات', 'EXPENSE'],
  ['05020111', 'الصيانة والإصلاحات', 'EXPENSE'],
  ['05020114', 'مصروفات متنوعة', 'EXPENSE'],
  ['04010101', 'المبيعات', 'REVENUE'],
  ['01010303', 'مخزون الإنتاج التام', 'ASSET'],
  ['01010101', 'النقدية بالصندوق', 'ASSET'],
  ['2101', 'مصروفات مستحقة', 'LIABILITY'],
];

describe('the dairy farm add-on on a real database', () => {
  let db: PGlite;
  let query: ReturnType<typeof adapter>;
  let stockCalls: StockCall[];
  /** The entries the add-on posted, in the order it posted them. */
  let journalCalls: JournalCall[];
  let invoiceCalls: InvoiceCall[];
  let shelf: Record<string, { qty: number; value: number }>;
  let refuseStock: boolean;
  let refuseCashBox: boolean;
  let documentNumber: number;
  /** The company this case works in. */
  let company: string;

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
        unit: item.unit,
        salePrice: '0.0000',
        isStockTracked: item.isStockTracked,
        requiresBatch: item.requiresBatch,
      };
    },
    itemAvailability: async (id: string) => ({
      itemId: id,
      quantity: String(shelf[id]?.qty ?? 100000),
      value: String(shelf[id]?.value ?? 0),
    }),
    findCustomer: async (id: string) => ({ id, code: 'C-1', nameAr: 'منفذ وسط البلد', nameEn: 'Downtown' }),
    // One id per store, so a case can tell the plant store from the
    // finished-goods store instead of seeing the same id twice.
    findWarehouse: async (name: string) => ({
      id:
        name === 'مخزن المنتج النهائي'
          ? '00000000-0000-4000-8002-000000000002'
          : '00000000-0000-4000-8002-000000000001',
      code: name,
      nameAr: name,
    }),
    adjustStock: async (request: StockCall) => {
      stockCalls.push(request);
      if (refuseStock) {
        refuseStock = false;
        throw new Error('البرنامج رفض ترحيل حركة المخزون: المخزن مقفول في الفترة.');
      }
      const lines = request.lines.map((line) => {
        const qty = Number(line.quantity);
        const held = shelf[line.itemId] ?? { qty: 0, value: 0 };
        const average = held.qty > 0 ? held.value / held.qty : (ITEMS[line.itemId]?.cost ?? 0);
        const unitCost = line.unitCost === undefined ? average : Number(line.unitCost);
        const next = { qty: held.qty + qty, value: held.value + qty * unitCost };
        shelf[line.itemId] = next.qty <= 0 ? { qty: 0, value: 0 } : next;
        return { itemId: line.itemId, unitCost: unitCost.toFixed(4), totalCost: (qty * unitCost).toFixed(4) };
      });
      documentNumber += 1;
      const value = lines.reduce((total, line) => total + Math.abs(Number(line.totalCost)), 0);
      return {
        documentId: `00000000-0000-4000-8000-${String(documentNumber).padStart(12, '0')}`,
        documentNumber: `SD-${String(documentNumber).padStart(4, '0')}`,
        value: value.toFixed(4),
        lines,
        reclassJournalId: null,
        reclassJournalNumber: null,
        reclassStatus: 'none' as const,
      };
    },
    createInvoice: async (request: InvoiceCall) => {
      invoiceCalls.push(request);
      const total = request.lines.reduce((sum, line) => sum + Number(line.amount), 0);
      return {
        id: `00000000-0000-4000-8001-${String(invoiceCalls.length).padStart(12, '0')}`,
        invoiceNumber: `SI-${invoiceCalls.length}`,
        subTotal: total.toFixed(4),
        taxAmount: '0.0000',
        totalAmount: total.toFixed(4),
        status: 'posted' as const,
        message: '',
        costJournalStatus: 'none' as const,
      };
    },
    postInvoice: async () => {
      throw new Error('not used by the dairy add-on');
    },
    postJournal: async (entry: JournalCall) => {
      journalCalls.push(entry);
      return {
        id: `00000000-0000-4000-8003-${String(journalCalls.length).padStart(12, '0')}`,
        journalNumber: `JV-${journalCalls.length}`,
        status: 'posted' as const,
        message: '',
      };
    },
    recordLot: async () => {
      throw new Error('not used by the dairy add-on');
    },
  };

  const fail = (message: string): never => {
    throw new Error(message);
  };

  const call = async (
    path: string,
    body: Record<string, unknown> | null = {},
    companyId = company,
    method = 'POST',
    extraQuery: Record<string, string> = {},
  ): Promise<Record<string, unknown>> => {
    await db.exec(`SET kayan.company_id = '${companyId}'`);
    const handler = route(path, method);
    return (await handler.handler({
      db: query,
      core,
      body,
      query: extraQuery,
      params: {},
      companyId,
      user: { userId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', companyId, branchId: 'branch-1' },
      fail,
      logger: { log: () => undefined },
    })) as Record<string, unknown>;
  };

  const items = (result: Record<string, unknown>) => result.items as Record<string, unknown>[];
  const item = (result: Record<string, unknown>) => result.item as Record<string, unknown>;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec('CREATE SCHEMA plugin_dairy');
    await db.exec('SET search_path TO plugin_dairy, public');
    await db.exec(`SET kayan.company_id = '${COMPANY_A}'`);
    // The chart of accounts the settings screen picks from lives in the
    // program's own schema, not the add-on's.
    await db.exec(`
      CREATE TABLE public.accounts (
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
    invoiceCalls = [];
    shelf = {};
    refuseStock = false;
    refuseCashBox = false;
    documentNumber = 0;
    company = freshCompany();
    // The accounts a farm posts through, as activation fills them from the
    // company's chart. Each case starts with all of them set, so a case about a
    // missing account empties the one it is about.
    for (const [code, nameAr, type] of CHART) {
      await query.run(
        `INSERT INTO public.accounts (id, "companyId", code, "nameAr", type)
         VALUES (gen_random_uuid(), $1::uuid, $2, $3, $4)`,
        [company, code, nameAr, type],
      );
    }
    await call('settings', {
      inventoryAccount: '01010301',
      cogsAccount: '05010101',
      laborAccount: '05020101',
      utilitiesAccount: '05020107',
      feedAccount: '05020121',
      healthAccount: '05020122',
      maintenanceAccount: '05020111',
      otherExpenseAccount: '05020114',
      revenueAccount: '04010101',
      productionAccount: '01010303',
      cashAccount: '01010101',
      accrualAccount: '2101',
      // The store a production lands in: named once, the way the farm's
      // settings screen does. A case about the empty box clears it itself.
      finishedWarehouse: 'مخزن المنتج النهائي',
    });
  });

  const ensureAnimal = async (tag: string, status = 'MILKING') => {
    await call('animals', { tag, sex: 'F', status, entryDate: '2023-01-01' });
  };

  const ensureRation = async (name: string, lines: [string, number][]) => {
    await call('rations', { nameAr: name });
    for (const [itemId, qty] of lines) {
      await call('rations/lines', { rationName: name, itemId, qtyPerHead: qty });
    }
  };

  it('declares the screens, the capabilities and the routes the frame needs', () => {
    expect(addon.manifest.id).toBe('dairy');
    expect(addon.manifest.coreCapabilities).toEqual([
      'masterdata.read',
      'stock.adjust',
      'stock.balance.read',
      'sales.invoice.create',
      // Every movement the farm records posts its own balanced entry, so the
      // journal door is declared - the frame refuses a call to an undeclared
      // capability, and a farm that never declared it could not post at all.
      'journal.post',
    ]);
    const declared = new Set((addon.manifest.permissions ?? []).map((permission) => permission.code));
    for (const entry of addon.routes) {
      expect(declared.has(entry.permission)).toBe(true);
    }
    for (const screen of addon.manifest.screens) {
      const method = screen.type === 'form' ? 'POST' : 'GET';
      expect(addon.routes.some((entry) => entry.path === screen.endpoint && entry.method === method)).toBe(true);
      // The picker's route is read by the shell but is not part of the frame's
      // `PluginField` type, so it is read here through a local shape instead of
      // widening the core's type for a test's sake.
      const pickers = (screen.fields ?? []) as unknown as { route?: string }[];
      for (const picker of pickers) {
        if (!picker.route) continue;
        expect(addon.routes.some((entry) => entry.path === picker.route && entry.method === 'GET')).toBe(true);
      }
    }
    expect(addon.manifest.screens.map((screen) => screen.id)).toContain('animals');
    expect(addon.manifest.screens.map((screen) => screen.id)).toContain('report-animal');
    expect((addon.manifest.roles ?? []).map((role) => role.code)).toEqual([
      'DAIRY_MANAGER',
      'DAIRY_PARLOUR',
      'DAIRY_ACCOUNTANT',
    ]);
  });

  it('registers an animal once, refuses a repeated tag, and moves it between statuses', async () => {
    const created = await call('animals', {
      tag: '101',
      nameAr: 'نجمة',
      breed: 'فريزيان',
      sex: 'F',
      status: 'MILKING',
      birthDate: '2022-03-01',
      entryDate: '2023-01-01',
      weightKg: 550,
    });
    expect(item(created)).toMatchObject({ tag: '101', status: 'MILKING' });

    await expect(call('animals', { tag: '101', sex: 'F' })).rejects.toThrow(/مسجل بالفعل/);
    await expect(call('animals', { tag: '102', sex: 'X' })).rejects.toThrow(/أنثى أو ذكر/);

    const moved = await call('animals/status', { animalTag: '101', status: 'DRY', eventDate: '2026-12-20' });
    expect(item(moved)).toMatchObject({ tag: '101', status: 'DRY', statusLabel: 'جافة' });
    await expect(call('animals/status', { animalTag: '101', status: 'DRY' })).rejects.toThrow(/بالفعل في حالة/);
    await expect(call('animals/status', { animalTag: '999', status: 'DRY' })).rejects.toThrow(/مفيش رأس بالرقم/);
  });

  it('refuses a date that would make the herd numbers impossible', async () => {
    // A birth date after today makes the age negative in the herd screen.
    await expect(
      call('animals', { tag: '901', sex: 'F', birthDate: '2099-01-01', entryDate: '2023-01-01' }),
    ).rejects.toThrow(/بعد النهاردة/);
    // Joining the herd in the future is the same mistake from the other side.
    await expect(call('animals', { tag: '902', sex: 'F', entryDate: '2099-01-01' })).rejects.toThrow(
      /بعد النهاردة/,
    );
    // Born after it joined the herd.
    await expect(
      call('animals', { tag: '903', sex: 'F', birthDate: '2024-06-01', entryDate: '2023-01-01' }),
    ).rejects.toThrow(/بعد تاريخ الدخول/);
  });

  it('refuses a calving that precedes its own service date', async () => {
    await ensureAnimal('101');
    // The report counted down to a date that had already passed because the
    // form took the date as it came.
    await expect(
      call('breedings', {
        animalTag: '101',
        serviceDate: '2026-12-25',
        method: 'AI',
        expectedCalving: '2026-03-24',
      }),
    ).rejects.toThrow(/قبل تاريخ التلقيح/);
    // A gestation outside a cow's range is the same defect with a bigger number.
    await expect(
      call('breedings', {
        animalTag: '101',
        serviceDate: '2026-01-01',
        method: 'AI',
        expectedCalving: '2026-02-01',
      }),
    ).rejects.toThrow(/خارج مدة الحمل/);
    // Left empty, the add-on works it out from the service date and the setting.
    const computed = await call('breedings', {
      animalTag: '101',
      serviceDate: '2026-01-01',
      method: 'AI',
    });
    const row = item(computed) as { expectedCalving: string };
    expect(row.expectedCalving > '2026-01-01').toBe(true);
  });

  it('takes its posting accounts from the chart, and refuses a code the chart does not have', async () => {
    const choices = items(await call('choices/accounts', null, company, 'GET')) as Array<{
      value: string;
      nameAr: string;
    }>;
    expect(choices.map((choice) => choice.value)).toContain('05010101');
    // the label carries the name and the code, so a person can tell two similar accounts apart
    expect(choices.find((choice) => choice.value === '05010101')?.nameAr).toContain('05010101');

    const saved = await call(
      'settings',
      { cogsAccount: '05010101', laborAccount: '05020101', inventoryAccount: '01010301' },
      company,
    );
    expect(item(saved)).toBeTruthy();

    const screen = items(await call('settings', null, company, 'GET')) as Array<Record<string, string>>;
    expect(screen[0].cogs_accountLabel).toContain('05010101');
    expect(screen[0].labor_accountLabel).toContain('05020101');
    // The read answers with the editable values too, under the names the form
    // posts back: a settings screen filled from labels alone would open empty
    // and a save would write that emptiness over what is stored.
    expect(screen[0].cogsAccount).toBe('05010101');
    expect(screen[0].laborAccount).toBe('05020101');
    expect(screen[0].inventoryAccount).toBe('01010301');

    // One field changed, saved, read back: the new value is there and nothing
    // else was wiped by the save.
    await call('settings', { gestationDays: '285' }, company);
    const after = items(await call('settings', null, company, 'GET')) as Array<Record<string, string>>;
    expect(String(after[0].gestationDays)).toBe('285');
    expect(after[0].cogsAccount).toBe('05010101');
    expect(after[0].laborAccount).toBe('05020101');
    expect(after[0].inventoryAccount).toBe('01010301');

    await expect(call('settings', { cogsAccount: '99999999' }, company)).rejects.toThrow(/99999999/);
  });

  it('records a milking once per animal, day and shift, and corrects it when saved again', async () => {
    await ensureAnimal('101');
    const first = await call('milkings', {
      animalTag: '101',
      milkDate: '2026-12-05',
      shift: 'AM',
      quantityL: 18,
      fatPct: 3.8,
      proteinPct: 3.2,
    });
    expect(item(first)).toMatchObject({ quantityL: '18.000', antibiotic: 'لا' });

    const corrected = await call('milkings', { animalTag: '101', milkDate: '2026-12-05', shift: 'AM', quantityL: 20 });
    expect(item(corrected)).toMatchObject({ quantityL: '20.000' });
    const rows = await query.rows(
      "SELECT count(*)::int AS n FROM milkings WHERE animal_tag = '101' AND milk_date = '2026-12-05'",
    );
    expect(rows[0].n).toBe(1);

    await expect(
      call('milkings', { animalTag: '101', milkDate: '2026-12-05', shift: 'AM', quantityL: 5, rejectedL: 8 }),
    ).rejects.toThrow(/أكبر من الكمية المحلوبة/);
    await expect(call('milkings', { animalTag: '101', milkDate: '2026-12-05', shift: 'NOON', quantityL: 5 })).rejects.toThrow(
      /صباح/,
    );
  });

  it('keeps milk of a treated animal out of the tank until the withdrawal date passes', async () => {
    await ensureAnimal('101');
    const treated = await call('health', {
      animalTag: '101',
      kind: 'TREATMENT',
      eventDate: '2026-12-07',
      product: 'أوكسي تتراسيكلين',
      withdrawalDays: 5,
      itemId: MEDICINE,
      otherCost: 50,
    });
    expect(item(treated)).toMatchObject({ withdrawalUntil: '2026-12-12', stockCost: '150.0000', otherCost: '50.0000' });
    // The medicine left the shelf at the program's own value, through the
    // program's own stock door.
    expect(stockCalls).toHaveLength(1);
    expect(stockCalls[0].lines[0]).toMatchObject({ itemId: MEDICINE, quantity: '-1' });

    const during = await call('milkings', { animalTag: '101', milkDate: '2026-12-08', shift: 'AM', quantityL: 19 });
    expect(item(during).antibiotic).toBe('نعم');
    const after = await call('milkings', { animalTag: '101', milkDate: '2026-12-14', shift: 'AM', quantityL: 19 });
    expect(item(after).antibiotic).toBe('لا');

    const list = await call('health', null, company, 'GET');
    expect(items(list)).toHaveLength(1);
    expect(items(list)[0]).toMatchObject({ kindLabel: 'علاج', withdrawalUntil: '2026-12-12', totalCost: '200.0000' });
  });

  it('issues a ration off the shelf for the heads that ate it, at the program\'s valuation', async () => {
    await ensureAnimal('101');
    await ensureAnimal('102');
    await ensureRation('عليقة الحلّابات', [[CORN, 6], [CLOVER, 4]]);

    const issued = await call('feed-issues', { rationName: 'عليقة الحلّابات', issueDate: '2026-12-05', heads: 2 });
    expect(item(issued)).toMatchObject({ heads: 2, totalCost: '140.0000', stockDocument: 'SD-0001' });
    expect(stockCalls).toHaveLength(1);
    // The ration's components leave the shelf in the ration's own order.
    expect([...stockCalls[0].lines].sort((a, b) => a.itemId.localeCompare(b.itemId))).toEqual([
      { itemId: CORN, quantity: '-12.0000' },
      { itemId: CLOVER, quantity: '-8.0000' },
    ]);
    // The value that comes back from the program is the cost the reports use.
    const lines = await query.rows('SELECT item_name, total_cost::text AS cost FROM feed_issue_lines ORDER BY item_name');
    expect(lines.map((row) => row.cost)).toEqual(['32.0000', '108.0000']);

    // Nothing is half-written when the store refuses the movement.
    refuseStock = true;
    await expect(call('feed-issues', { rationName: 'عليقة الحلّابات', issueDate: '2026-12-06', heads: 2 })).rejects.toThrow(
      /المخزن مقفول/,
    );
    const remaining = await query.rows('SELECT count(*)::int AS n FROM feed_issues');
    expect(remaining[0].n).toBe(1);

    // A ration arrives with its feed in one body: one screen, one save.
    const withFeed = (await call('rations', {
      nameAr: 'عليقة المساء',
      components: [
        { itemId: CORN, qtyPerHead: 2.5, unit: 'كجم' },
        { itemId: CLOVER, qtyPerHead: 1 },
      ],
    })) as { item: { components: number } };
    expect(withFeed.item.components).toBe(2);
    const rationLines = (await query.rows(
      `SELECT item_name, qty_per_head::text AS qty FROM ration_lines
        WHERE ration_id = (SELECT id FROM rations WHERE name_ar = 'عليقة المساء') ORDER BY item_name`,
    )) as { item_name: string; qty: string }[];
    expect(rationLines).toHaveLength(2);
    expect(rationLines.map((row) => row.qty).sort()).toEqual(['1.0000', '2.5000']);
    // A line without an item is refused before the ration is written.
    await expect(
      call('rations', { nameAr: 'عليقة ناقصة', components: [{ qtyPerHead: 1 }] }),
    ).rejects.toThrow(/لازم يكون فيه صنف/);

    await expect(call('rations', { nameAr: 'عليقة الحلّابات' })).rejects.toThrow(/بالفعل/);
    await expect(call('rations/lines', { rationName: 'عليقة مش موجودة', itemId: CORN, qtyPerHead: 1 })).rejects.toThrow(
      /مفيش عليقة/,
    );
  });

  it('turns a service into an expected calving, and a calving into a calf in the herd', async () => {
    await ensureAnimal('201', 'HEIFER');
    const service = await call('breedings', { animalTag: '201', serviceDate: '2026-03-01', method: 'AI', bull: 'SEM-77' });
    expect(item(service)).toMatchObject({ expectedCalving: '2026-12-09' });

    const checked = await call('breedings/check', { animalTag: '201', checkDate: '2026-04-01', result: 'PREGNANT' });
    expect(item(checked)).toMatchObject({ result: 'عشار' });
    const status = await query.rows("SELECT status FROM animals WHERE tag = '201'");
    expect(status[0].status).toBe('PREGNANT');

    await call('breedings/calving', { animalTag: '201', calvingDate: '2026-12-09', calfTag: '301', calfSex: 'F', calfWeight: 32 });
    const calf = await query.rows("SELECT status, dam_tag, birth_date::text AS birth FROM animals WHERE tag = '301'");
    expect(calf[0]).toMatchObject({ status: 'CALF', dam_tag: '201', birth: '2026-12-09' });
    const mother = await query.rows("SELECT status FROM animals WHERE tag = '201'");
    expect(mother[0].status).toBe('MILKING');
    await expect(
      call('breedings/calving', { animalTag: '201', calvingDate: '2026-12-09', calfTag: '301', calfSex: 'F' }),
    ).rejects.toThrow(/بالفعل/);
  });

  it('records an operating expense as accrued against what the farm owes, once a month per kind', async () => {
    const balanced = (entry: JournalCall) => {
      const debit = entry.lines.reduce((sum, line) => sum + Number(line.debit ?? 0), 0);
      const credit = entry.lines.reduce((sum, line) => sum + Number(line.credit ?? 0), 0);
      expect(debit).toBeGreaterThan(0);
      expect(debit.toFixed(4)).toBe(credit.toFixed(4));
      return entry;
    };

    // Accrued: the cost of December's labour is December's, whether or not the
    // wages have been paid by the 31st.
    const accrued = await call('overheads', {
      kind: 'LABOR',
      amount: '1200',
      periodFrom: '2026-12-01',
      periodTo: '2026-12-31',
      settlement: 'ACCRUED',
    });
    const entry = balanced(journalCalls[journalCalls.length - 1]);
    expect(entry.entryDate).toBe('2026-12-31');
    expect(entry.lines).toEqual([
      expect.objectContaining({ accountCode: '05020101', debit: '1200.0000' }),
      expect.objectContaining({ accountCode: '2101', credit: '1200.0000' }),
    ]);
    expect(item(accrued)).toMatchObject({ settlement: 'ACCRUED', month: '2026-12' });

    // The same month's labour again would double it, so it is refused.
    await expect(
      call('overheads', {
        kind: 'LABOR',
        amount: '1200',
        periodFrom: '2026-12-01',
        periodTo: '2026-12-31',
        settlement: 'ACCRUED',
      }),
    ).rejects.toThrow(/اتعمل قيده بالفعل/);

    // A different kind in the same month is its own cost, and posts its own entry.
    const before = journalCalls.length;
    await call('overheads', {
      kind: 'UTILITIES',
      amount: '400',
      periodFrom: '2026-12-01',
      periodTo: '2026-12-31',
      settlement: 'ACCRUED',
    });
    expect(journalCalls).toHaveLength(before + 1);
    expect(journalCalls[before].lines).toEqual([
      expect.objectContaining({ accountCode: '05020107', debit: '400.0000' }),
      expect.objectContaining({ accountCode: '2101', credit: '400.0000' }),
    ]);

    // Paid expenses are untouched: they still leave the cash box.
    await call('overheads', {
      kind: 'TRANSPORT',
      amount: '150',
      periodFrom: '2026-12-01',
      periodTo: '2026-12-31',
    });
    expect(journalCalls[journalCalls.length - 1].lines).toEqual([
      expect.objectContaining({ accountCode: '05020114', debit: '150.0000' }),
      expect.objectContaining({ accountCode: '01010101', credit: '150.0000' }),
    ]);
  });

  it('refuses an accrued expense with no accrual account, and writes nothing', async () => {
    await query.run(
      `UPDATE settings SET accrual_account = NULL WHERE company_id = current_setting('kayan.company_id')::uuid`,
    );
    const before = journalCalls.length;
    const rows = await query.rows('SELECT count(*)::int AS n FROM overhead_costs');
    await expect(
      call('overheads', {
        kind: 'LABOR',
        amount: '900',
        periodFrom: '2027-01-01',
        periodTo: '2027-01-31',
        settlement: 'ACCRUED',
      }),
    ).rejects.toThrow(/مفيش حساب «مصروفات مستحقة»/);
    expect(journalCalls).toHaveLength(before);
    const after = await query.rows('SELECT count(*)::int AS n FROM overhead_costs');
    expect(after[0].n).toBe(rows[0].n);
    await call('settings', { accrualAccount: '2101' });
  });

  it('posts the farm\'s four entries, each balanced and on the farm\'s own day', async () => {
    await call('settings', { rawMilkItemId: MILK, plantWarehouse: 'مخزن المصنع', costBasis: 'STOCK', reportMonth: '2026-12' });
    await ensureAnimal('101');
    await ensureRation('عليقة الحلّابات', [[CORN, 6]]);

    const balanced = (entry: JournalCall) => {
      const debit = entry.lines.reduce((sum, line) => sum + Number(line.debit ?? 0), 0);
      const credit = entry.lines.reduce((sum, line) => sum + Number(line.credit ?? 0), 0);
      expect(debit).toBeGreaterThan(0);
      expect(debit.toFixed(4)).toBe(credit.toFixed(4));
      return entry;
    };

    // 1. The ration leaves the shelf: feed expense against the store.
    await call('feed-issues', { rationName: 'عليقة الحلّابات', issueDate: '2026-12-05', heads: 1 });
    const feed = balanced(journalCalls[journalCalls.length - 1]);
    expect(feed.entryDate).toBe('2026-12-05');
    expect(feed.lines).toEqual([
      expect.objectContaining({ accountCode: '05020121', debit: '54.0000' }),
      expect.objectContaining({ accountCode: '01010301', credit: '54.0000' }),
    ]);

    // 2. The milk reaches the plant: stock against the herd's own production.
    await call('milkings', { animalTag: '101', milkDate: '2026-12-05', shift: 'AM', quantityL: 20 });
    await call('receptions', {
      receptionDate: '2026-12-05',
      quantitySentL: 20,
      quantityReceivedL: 20,
      differenceReason: 'FILTER',
    });
    const milk = balanced(journalCalls[journalCalls.length - 1]);
    expect(milk.entryDate).toBe('2026-12-05');
    expect(milk.lines).toEqual([
      expect.objectContaining({ accountCode: '01010301' }),
      expect.objectContaining({ accountCode: '01010303' }),
    ]);

    // 3. The medicine leaves the shelf: health expense against the store.
    await call('health', {
      animalTag: '101',
      kind: 'TREATMENT',
      eventDate: '2026-12-06',
      itemId: CORN,
      withdrawalDays: 3,
    });
    const health = balanced(journalCalls[journalCalls.length - 1]);
    expect(health.entryDate).toBe('2026-12-06');
    expect(health.lines).toEqual([
      expect.objectContaining({ accountCode: '05020122' }),
      expect.objectContaining({ accountCode: '01010301' }),
    ]);

    // 4. An operating expense: its own account against what paid it.
    await call('overheads', {
      kind: 'LABOR',
      amount: '900',
      periodFrom: '2026-12-01',
      periodTo: '2026-12-31',
    });
    const overhead = balanced(journalCalls[journalCalls.length - 1]);
    expect(overhead.entryDate).toBe('2026-12-31');
    expect(overhead.lines).toEqual([
      expect.objectContaining({ accountCode: '05020101', debit: '900.0000' }),
      expect.objectContaining({ accountCode: '01010101', credit: '900.0000' }),
    ]);
  });

  it('refuses a posting when the account it needs was never picked, and names it', async () => {
    await query.run(
      `UPDATE settings SET feed_account = NULL WHERE company_id = current_setting('kayan.company_id')::uuid`,
    );
    await ensureRation('عليقة الحلّابات', [[CORN, 6]]);
    await expect(
      call('feed-issues', { rationName: 'عليقة الحلّابات', issueDate: '2026-12-05', heads: 1 }),
    ).rejects.toThrow(/حساب «الأعلاف»/);
    // Nothing left the shelf and nothing was posted.
    expect(stockCalls).toHaveLength(0);
    expect(journalCalls).toHaveLength(0);
  });

  it('takes the milk into the plant at the farm\'s cost, and refuses a loss nobody explained', async () => {
    await call('settings', { rawMilkItemId: MILK, plantWarehouse: 'مخزن المصنع', costBasis: 'STOCK', reportMonth: '2026-12' });
    await ensureAnimal('101');
    await ensureAnimal('102');
    await ensureRation('عليقة الحلّابات', [[CORN, 6]]);
    await call('feed-issues', { rationName: 'عليقة الحلّابات', issueDate: '2026-12-05', heads: 2 });
    await call('milkings', { animalTag: '101', milkDate: '2026-12-05', shift: 'AM', quantityL: 20 });
    await call('milkings', { animalTag: '102', milkDate: '2026-12-05', shift: 'AM', quantityL: 15 });
    await call('milkings', { animalTag: '102', milkDate: '2026-12-05', shift: 'PM', quantityL: 12 });

    await expect(
      call('receptions', { receptionDate: '2026-12-05', quantitySentL: 80, quantityReceivedL: 78 }),
    ).rejects.toThrow(/سبب الفرق/);
    await expect(
      call('receptions', { receptionDate: '2026-12-05', quantitySentL: 500, quantityReceivedL: 500, differenceReason: 'OTHER' }),
    ).rejects.toThrow(/أكبر من اللبن المتاح/);

    const reception = await call('receptions', {
      receptionDate: '2026-12-05',
      shift: 'DAY',
      quantitySentL: 47,
      quantityReceivedL: 45,
      differenceReason: 'FILTER',
    });
    expect(item(reception)).toMatchObject({
      quantityReceivedL: '45.000',
      differenceL: '2.000',
      // 108 of feed over 47 litres produced so far this month.
      unitCostStock: '2.2979',
      totalCost: '103.4055',
    });
    const movement = stockCalls[stockCalls.length - 1];
    expect(movement.lines[0]).toMatchObject({ itemId: MILK, quantity: '45.0000', unitCost: '2.2979' });
  });

  it('refuses a run until the farm names its finished-goods store, then lands it there', async () => {
    await call('settings', { rawMilkItemId: MILK, plantWarehouse: 'مخزن المصنع' });
    await ensureAnimal('909');
    await call('milkings', { animalTag: '909', milkDate: '2026-12-07', shift: 'AM', quantityL: 20 });
    await call('receptions', {
      receptionDate: '2026-12-07',
      quantitySentL: 20,
      quantityReceivedL: 20,
      differenceReason: 'TEST',
      unitCostStock: 3,
      unitCostFull: 5,
    });

    // The empty box: the run is refused by name, and nothing left the shelf.
    await db.exec(
      `UPDATE plugin_dairy.settings_all SET finished_warehouse = NULL WHERE company_id = '${company}'`,
    );
    const before = stockCalls.length;
    await expect(
      call('productions', { productItemId: CHEESE, productionDate: '2026-12-07', quantity: 10, milkL: 20 }),
    ).rejects.toThrow(/مخزن المنتج النهائي.*إعدادات المزرعة/);
    expect(stockCalls).toHaveLength(before);

    // The screen saves the store; the same run then lands in it.
    const saved = (await call('settings', { finishedWarehouse: 'مخزن المنتج النهائي' })) as {
      item: Record<string, string>;
    };
    expect(saved.item.finishedWarehouse).toBe('مخزن المنتج النهائي');
    await call('productions', { productItemId: CHEESE, productionDate: '2026-12-07', quantity: 10, milkL: 20 });
    expect(stockCalls[stockCalls.length - 1].warehouseId).toBe(FINISHED_STORE);
  });

  it('makes cheese at the cost of what went into it, over the good quantity only', async () => {
    await call('settings', { rawMilkItemId: MILK, plantWarehouse: 'مخزن المصنع', costBasis: 'STOCK' });
    await ensureAnimal('101');
    await ensureRation('عليقة الحلّابات', [[CORN, 6]]);
    await call('feed-issues', { rationName: 'عليقة الحلّابات', issueDate: '2026-12-05', heads: 1 });
    await call('milkings', { animalTag: '101', milkDate: '2026-12-05', shift: 'AM', quantityL: 54 });
    await call('receptions', {
      receptionDate: '2026-12-05',
      quantitySentL: 54,
      quantityReceivedL: 54,
      differenceReason: 'TEST',
      unitCostStock: 3,
      unitCostFull: 5,
    });

    const beforeProduction = stockCalls.length;
    const production = await call('productions', {
      productItemId: CHEESE,
      productionDate: '2026-12-06',
      quantity: 30,
      wasteQty: 2,
      milkL: 54,
      otherCost: 100,
      ingredient1ItemId: SALT,
      ingredient1Qty: 5,
    });
    // 54 L at 3 + 5 kg salt at 6 = 192 material; + 100 running = 292 over 30 good kg.
    expect(item(production)).toMatchObject({
      materialCost: '192.0000',
      totalCost: '292.0000',
      unitCost: '9.7333',
    });
    expect(stockCalls.slice(beforeProduction).flatMap((entry) => entry.lines.map((line) => line.quantity))).toEqual([
      '-54.0000', // milk off the plant's shelf
      '-5.0000', // salt
      '32.0000', // good + waste come in at the cost of the good
      '-2.0000', // the waste leaves on its own document
    ]);
    // The inputs leave the plant store the milk was received into, and the run's
    // output lands in the finished-goods store the farm named once: receiving a
    // run into the store its milk left is how cheese ends up on the milk shelf.
    const produced = stockCalls.slice(beforeProduction);
    // One issue for both inputs out of the plant store, then the output and the
    // waste into the finished-goods store.
    expect(produced[0].warehouseId).toBe(PLANT_STORE);
    expect(produced[1].warehouseId).toBe(FINISHED_STORE);
    expect(produced[2].warehouseId).toBe(FINISHED_STORE);

    await expect(
      call('productions', { productItemId: BATCH_PRODUCT, productionDate: '2026-12-06', quantity: 10, milkL: 10 }),
    ).rejects.toThrow(/تشغيلة/);
    await expect(
      call('productions', { productItemId: CHEESE, productionDate: '2026-12-06', quantity: 10, milkL: 10000 }),
    ).rejects.toThrow(/رصيد/);
  });

  it('refuses to pay an expense out of an account no box is bound to', async () => {
    // A box is what the program's balance guard reads. Paying from an account
    // with no box bound to it is spending money nothing guards, so the add-on
    // asks for the box before it posts anything.
    await call('settings', {
      inventoryAccount: '01010301',
      cogsAccount: '05010101',
      laborAccount: '05020101',
      utilitiesAccount: '05020107',
      feedAccount: '05020121',
      healthAccount: '05020122',
      maintenanceAccount: '05020111',
      otherExpenseAccount: '05020114',
      revenueAccount: '04010101',
      productionAccount: '01010303',
      cashAccount: '01010101',
      accrualAccount: '2101',
    });
    refuseCashBox = true;
    const before = journalCalls.length;
    await expect(
      call('overheads', {
        kind: 'LABOR',
        amount: '300',
        periodFrom: '2027-02-01',
        periodTo: '2027-02-28',
        settlement: 'PAID',
      }),
    ).rejects.toThrow(/مش مربوط بأي خزنة/);
    expect(journalCalls).toHaveLength(before);
  });

  it('moves the product to an outlet and sells it through a real sales invoice', async () => {
    await call('settings', { rawMilkItemId: MILK, plantWarehouse: 'مخزن المصنع', costBasis: 'STOCK' });
    await ensureAnimal('101');
    await ensureRation('عليقة الحلّابات', [[CORN, 6]]);
    await call('feed-issues', { rationName: 'عليقة الحلّابات', issueDate: '2026-12-05', heads: 1 });
    await call('milkings', { animalTag: '101', milkDate: '2026-12-05', shift: 'AM', quantityL: 54 });
    await call('receptions', {
      receptionDate: '2026-12-05',
      quantitySentL: 54,
      quantityReceivedL: 54,
      differenceReason: 'TEST',
      unitCostStock: 3,
    });
    await call('productions', { productItemId: CHEESE, productionDate: '2026-12-06', quantity: 30, milkL: 54, otherCost: 0 });
    await call('outlets', { nameAr: 'منفذ وسط البلد', customerId: CUSTOMER, warehouse: 'مخزن المنفذ' });

    const transfer = await call('outlet-transfers', {
      outletName: 'منفذ وسط البلد',
      itemId: CHEESE,
      quantity: 20,
      transferDate: '2026-12-07',
    });
    // The production cost was 162 / 30 = 5.4, and the outlet holds the goods at it.
    expect(item(transfer)).toMatchObject({ unitCost: '5.4000', totalCost: '108.0000' });
    expect(stockCalls.slice(-2).map((entry) => entry.lines[0].quantity)).toEqual(['-20.0000', '20.0000']);

    const sale = await call('outlet-sales', {
      outletName: 'منفذ وسط البلد',
      itemId: CHEESE,
      quantity: 5,
      unitPrice: 120,
      saleDate: '2026-12-08',
    });
    expect(item(sale)).toMatchObject({ totalAmount: '600.0000', costAmount: '27.0000', profit: '573.0000', invoiceStatus: 'posted' });
    expect(invoiceCalls).toHaveLength(1);
    expect(invoiceCalls[0]).toMatchObject({ customerId: CUSTOMER });
    expect(invoiceCalls[0].lines[0].amount).toBe('600.0000');
    // The shelf's value has to move to work in progress, so that the invoice's
    // own cost entry carries it to cost of goods sold. A movement left
    // un-reclassed lands the value in the stock-difference account instead, and
    // the sale then shows no cost in the program's profit and loss account while
    // this report shows one.
    const saleMovement = stockCalls.find((entry) => entry.reason.includes('بيع منفذ'));
    expect(saleMovement).toBeDefined();
    expect(saleMovement?.reclass).toBeUndefined();

    await expect(
      call('outlet-sales', { outletName: 'منفذ وسط البلد', itemId: CHEESE, quantity: 50, unitPrice: 120 }),
    ).rejects.toThrow(/رصيد/);
  });

  it('reports the cost of a litre, the profit of a cow and the profit of an outlet', async () => {
    await call('settings', { rawMilkItemId: MILK, plantWarehouse: 'مخزن المصنع', costBasis: 'STOCK', reportMonth: '2026-12' });
    await call('animals', { tag: '101', sex: 'F', status: 'MILKING', entryDate: '2023-01-01' });
    await call('animals', { tag: '102', sex: 'F', status: 'MILKING', entryDate: '2023-01-01' });
    await call('rations', { nameAr: 'عليقة الحلّابات' });
    await call('rations/lines', { rationName: 'عليقة الحلّابات', itemId: CORN, qtyPerHead: 6, unit: 'كجم' });
    await call('rations/lines', { rationName: 'عليقة الحلّابات', itemId: CLOVER, qtyPerHead: 4, unit: 'كجم' });
    await call('feed-issues', { rationName: 'عليقة الحلّابات', issueDate: '2026-12-05', heads: 2 });
    await call('health', {
      animalTag: '101',
      kind: 'TREATMENT',
      eventDate: '2026-12-04',
      product: 'مضاد حيوي',
      withdrawalDays: 0,
      itemId: MEDICINE,
      otherCost: 50,
    });
    await call('milkings', { animalTag: '101', milkDate: '2026-12-05', shift: 'AM', quantityL: 20 });
    await call('milkings', { animalTag: '102', milkDate: '2026-12-05', shift: 'AM', quantityL: 15 });
    await call('overheads', { kind: 'LABOR', description: 'أجور', amount: 300, periodFrom: '2026-12-01', periodTo: '2026-12-31' });

    const cost = items(await call('reports/cost', null, company, 'GET', { month: '2026-12' }))[0];
    expect(cost).toMatchObject({
      liters: '35.0000',
      feedCost: '140.0000',
      healthCost: '200.0000',
      overheadCost: '300.0000',
      // What the books carry per litre (feed + medicine), and what the farm
      // really pays per litre once the vet and the labour are counted.
      costPerLiterStock: '8.2857',
      costPerLiterFull: '18.2857',
    });

    const perAnimal = items(await call('reports/animals', null, company, 'GET', { month: '2026-12' }));
    expect(perAnimal).toHaveLength(2);
    const cow = perAnimal.find((row) => row.tag === '101');
    expect(cow).toMatchObject({ liters: '20.0000', healthCost: '200.0000' });
    const feedTotal = perAnimal.reduce((sum, row) => sum + Number(row.feedCost), 0);
    expect(feedTotal).toBeCloseTo(140, 2);
    const overheadTotal = perAnimal.reduce((sum, row) => sum + Number(row.overheadShare), 0);
    expect(overheadTotal).toBeCloseTo(300, 2);

    const milkReport = items(await call('reports/milk', null, company, 'GET', { month: '2026-12' }));
    expect(milkReport).toHaveLength(1);
    expect(milkReport[0]).toMatchObject({ day: '2026-12-05', liters: '35.0000', heads: 2 });

    const herd = items(await call('reports/herd', null, company, 'GET', { month: '2026-12' }));
    expect(herd[0]).toMatchObject({ statusLabel: 'حلّابة', count: 2 });
  });


  it('takes a dead animal out of the herd, and an empty check leaves a milking cow alone', async () => {
    await ensureAnimal('401', 'CALF');
    await ensureAnimal('402');
    const death = await call('health', { animalTag: '401', kind: 'DEATH', eventDate: '2026-12-15', notes: 'نفوق مفاجئ' });
    expect(item(death)).toMatchObject({ kind: 'نفوق' });
    const dead = await query.rows("SELECT status, exit_date::text AS exit FROM animals WHERE tag = '401'");
    expect(dead[0]).toMatchObject({ status: 'DEAD', exit: '2026-12-15' });
    await expect(
      call('milkings', { animalTag: '401', milkDate: '2026-12-16', shift: 'AM', quantityL: 5 }),
    ).rejects.toThrow(/نافق/);

    await call('breedings', { animalTag: '402', serviceDate: '2026-12-01' });
    const check = await call('breedings/check', { animalTag: '402', checkDate: '2026-12-20', result: 'EMPTY' });
    expect(item(check)).toMatchObject({ result: 'فارغة' });
    const cow = await query.rows("SELECT status FROM animals WHERE tag = '402'");
    expect(cow[0].status).toBe('MILKING');

    const saved = await call('settings', { rawMilkItemId: MILK, costBasis: 'FULL', milkPrice: 25, reportMonth: '2026-12' });
    expect(item(saved)).toMatchObject({ costBasis: 'الكاملة (بالمصاريف العامة)', reportMonth: '2026-12' });
  });

  it('keeps two companies apart, down to the animal tag and the document number', async () => {
    const first = freshCompany();
    const second = freshCompany();
    // Each company keeps its own chart and its own accounts: the second one is
    // set up the same way so the case is about separation, not about a missing
    // account.
    for (const companyId of [first, second]) {
      for (const [code, nameAr, type] of CHART) {
        await query.run(
          `INSERT INTO public.accounts (id, "companyId", code, "nameAr", type)
           VALUES (gen_random_uuid(), $1::uuid, $2, $3, $4)`,
          [companyId, code, nameAr, type],
        );
      }
      await call(
        'settings',
        {
          inventoryAccount: '01010301',
          cogsAccount: '05010101',
          laborAccount: '05020101',
          utilitiesAccount: '05020107',
          feedAccount: '05020121',
          healthAccount: '05020122',
          maintenanceAccount: '05020111',
          otherExpenseAccount: '05020114',
          revenueAccount: '04010101',
          productionAccount: '01010303',
          cashAccount: '01010101',
        },
        companyId,
      );
    }
    await call('animals', { tag: '101', sex: 'F', status: 'MILKING', entryDate: '2023-01-01' }, first);
    expect(items(await call('animals', null, second, 'GET'))).toHaveLength(0);

    await call('animals', { tag: '101', sex: 'F', status: 'MILKING', entryDate: '2023-01-01' }, second);
    expect(items(await call('animals', null, first, 'GET'))).toHaveLength(1);
    expect(items(await call('animals', null, second, 'GET'))).toHaveLength(1);

    await call('rations', { nameAr: 'عليقة الحلّابات' }, second);
    await call('rations/lines', { rationName: 'عليقة الحلّابات', itemId: CORN, qtyPerHead: 6 }, second);
    const issued = await call('feed-issues', { rationName: 'عليقة الحلّابات', issueDate: '2026-12-05', heads: 1 }, second);
    expect(item(issued).number).toBe('FD-000001');

    expect(items(await call('feed-issues', null, first, 'GET'))).toHaveLength(0);
    expect(items(await call('milkings', null, first, 'GET'))).toHaveLength(0);
    expect(items(await call('outlets', null, first, 'GET'))).toHaveLength(0);
    expect(items(await call('receptions', null, first, 'GET'))).toHaveLength(0);
    expect(items(await call('feed-issues', null, second, 'GET'))).toHaveLength(1);
  });
});
