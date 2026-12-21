import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';

import { parseManifest } from './plugin-manifest';

/**
 * The maintenance add-on as it actually ships, against a real PostgreSQL engine.
 *
 * The package's own manifest and its own code are loaded from `addons/maintenance`
 * - not a copy of them - and its migration runs on PGlite, so the SQL the
 * add-on will run on a customer's installation is the SQL exercised here.
 *
 * What is stubbed is the program: the two doors the add-on cannot own (a stock
 * movement at the program's valuation, and the customer's invoice). The stub
 * answers with the shape the real doors answer with, and records what it was
 * asked for, so the cases below can prove the add-on asked for the right thing
 * rather than that it computed the right number twice.
 */
const addonDir = join(__dirname, '..', '..', '..', 'addons', 'maintenance');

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
    schema: 'plugin_maintenance',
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
const CUSTOMER = '11111111-1111-4111-8111-111111111111';
const ITEM_COMPRESSOR = '22222222-2222-4222-8222-222222222222';
const ITEM_GAS = '33333333-3333-4333-8333-333333333333';
const TAX = 14;

/** The program's own valuation, as the stock door reports it back. */
const ITEM_THERMOSTAT = '44444444-4444-4444-8444-444444444444';

const COSTS: Record<string, string> = {
  [ITEM_COMPRESSOR]: '250.0000',
  [ITEM_GAS]: '60.0000',
  [ITEM_THERMOSTAT]: '95.0000',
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

function round4(value: number): string {
  return value.toFixed(4);
}

describe('the maintenance add-on on a real database', () => {
  let db: PGlite;
  let query: ReturnType<typeof adapter>;
  let stockCalls: { reason: string; lines: { itemId: string; quantity: string }[]; idempotencyKey?: string }[];
  let invoiceCalls: {
    lines: { description: string; amount: string; taxRate?: string }[];
    discountAmount?: string;
    partsCost?: string;
  }[];
  /** How many of the next invoices the fake program refuses to post. */
  let draftInvoices: number;
  /** How many of the next stock movements the fake program refuses. */
  let refuseStock: number;

  /** The frame's two doors, answering the way the real ones do. */
  const core = {
    findCustomer: async (id: string) => {
      if (id !== CUSTOMER) throw new Error('unknown customer');
      return { id, code: 'C-001', nameAr: 'شركة النور للتجارة', nameEn: 'Al Nour Trading' };
    },
    findItem: async (id: string) => {
      const names: Record<string, { code: string; nameAr: string; salePrice: string }> = {
        [ITEM_COMPRESSOR]: { code: 'SP-100', nameAr: 'كباس ثلاجة', salePrice: '300.0000' },
        [ITEM_GAS]: { code: 'SP-200', nameAr: 'شحنة فريون', salePrice: '160.0000' },
        [ITEM_THERMOSTAT]: { code: 'SP-300', nameAr: 'ترموستات', salePrice: '150.0000' },
      };
      const item = names[id];
      if (!item) throw new Error('unknown item');
      return { id, code: item.code, nameAr: item.nameAr, nameEn: item.code, unit: 'قطعة', salePrice: item.salePrice };
    },
    adjustStock: async (request: { reason: string; lines: { itemId: string; quantity: string }[] }) => {
      stockCalls.push(request);
      if (refuseStock > 0) {
        refuseStock -= 1;
        throw new Error('the store refused the movement');
      }
      const lines = request.lines.map((line) => {
        const quantity = Math.abs(Number(line.quantity));
        const unitCost = COSTS[line.itemId];
        return { itemId: line.itemId, unitCost, totalCost: round4(quantity * Number(unitCost)) };
      });
      const value = lines.reduce((total, line) => total + Number(line.totalCost), 0);
      return {
        documentId: '99999999-9999-4999-8999-999999999999',
        documentNumber: `ADJ-${stockCalls.length}`,
        value: round4(value),
        lines,
        reclassJournalId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        reclassJournalNumber: `JV-${stockCalls.length}`,
        reclassStatus: 'posted' as const,
      };
    },
    createInvoice: async (request: {
      lines: { description: string; amount: string; taxRate?: string }[];
      discountAmount?: string;
      partsCost?: string;
    }) => {
      invoiceCalls.push(request);
      const gross = request.lines.reduce((total, line) => total + Number(line.amount), 0);
      const discount = Number(request.discountAmount ?? '0');
      const subTotal = gross - discount;
      const taxAmount = Math.round(subTotal * (TAX / 100) * 10000) / 10000;
      const draft = draftInvoices > 0;
      if (draft) draftInvoices -= 1;
      return {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        invoiceNumber: `INV-${invoiceCalls.length}`,
        subTotal: round4(subTotal),
        taxAmount: round4(taxAmount),
        totalAmount: round4(subTotal + taxAmount),
        status: (draft ? 'draft' : 'posted') as 'draft' | 'posted',
        message: draft ? 'العميل تعدى حد الائتمان' : '',
        costJournalStatus: (draft ? 'none' : 'posted') as 'posted' | 'draft' | 'none',
      };
    },
    postInvoice: async () => ({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      invoiceNumber: 'INV-1',
      subTotal: '550.0000',
      taxAmount: '77.0000',
      totalAmount: '627.0000',
      status: 'posted' as const,
      message: '',
      costJournalStatus: 'posted' as const,
    }),
  };

  const fail = (message: string): never => {
    throw new Error(message);
  };

  const call = async (
    path: string,
    body: Record<string, unknown> = {},
    method = 'POST',
    companyId = COMPANY_A,
  ): Promise<Record<string, unknown>> => {
    // The frame sets the company for each request from the signed-in session;
    // the add-on's views answer for that company and nothing else.
    await db.exec(`SET kayan.company_id = '${companyId}'`);
    const handler = route(path, method);
    const result = (await handler.handler({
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
    return result;
  };

  beforeAll(async () => {
    db = new PGlite();
    await db.exec('CREATE SCHEMA plugin_maintenance');
    // The frame's own tables, only as far as this add-on's migrations read them:
    // a document created before the company column existed is attributed by its
    // creator, and a one-company installation owns what is left.
    await db.exec('CREATE TABLE IF NOT EXISTS public.companies (id uuid PRIMARY KEY, code text)');
    await db.exec('CREATE TABLE IF NOT EXISTS public.users (id uuid PRIMARY KEY, "companyId" uuid)');
    await db.exec(`INSERT INTO public.companies (id, code) VALUES ('${COMPANY_A}', 'A')`);
    await db.exec('SET search_path TO plugin_maintenance, public');
    await db.exec(`SET kayan.company_id = '${COMPANY_A}'`);
    // Every migration the package declares, in the order the frame applies them:
    // the spec runs the shipped files, not a hand-written schema.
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
    invoiceCalls = [];
    draftInvoices = 0;
    refuseStock = 0;
  });

  it('declares the capabilities and screens it needs, and routes only to its own permissions', () => {
    expect(addon.manifest.id).toBe('maintenance');
    expect(addon.manifest.coreCapabilities).toEqual([
      'journal.post',
      'masterdata.read',
      'stock.adjust',
      'sales.invoice.create',
    ]);
    const declared = new Set((addon.manifest.permissions ?? []).map((permission) => permission.code));
    for (const entry of addon.routes) {
      expect(declared.has(entry.permission)).toBe(true);
    }
    for (const screen of addon.manifest.screens) {
      if (!screen.permission) continue;
      expect(declared.has(screen.permission)).toBe(true);
      const method = screen.type === 'form' ? 'POST' : 'GET';
      expect(addon.routes.some((entry) => entry.path === screen.endpoint && entry.method === method)).toBe(true);
    }
    expect(addon.manifest.screens.map((screen) => screen.id)).toContain('report-orders');
  });

  it('runs a repair end to end: parts leave the store at cost, the invoice posts, the profit matches', async () => {
    const created = (await call('orders', {
      customerId: CUSTOMER,
      deviceName: 'ثلاجة عرض',
      serial: 'SN-77',
      fault: 'مش بتبرد',
      technicianName: 'أسمر',
      orderDate: '2026-12-12',
    })) as { item: { number: string; status: string } };
    const number = created.item.number;
    expect(number).toMatch(/^SP-2026-\d{5}$/);
    expect(created.item.status).toBe('DRAFT');

    // The customer's name is kept on the order as it was when it was written.
    const stored = await query.rows('SELECT customer_name FROM orders WHERE number = $1', [number]);
    expect(stored[0].customer_name).toBe('شركة النور للتجارة');

    // 1 compressor at 300 and one gas charge at 160 = 460 of parts.
    await call('orders/parts', { number, itemId: ITEM_COMPRESSOR, quantity: '1', unitPrice: '300' });
    await call('orders/parts', { number, itemId: ITEM_GAS, quantity: '1', unitPrice: '160' });
    // Inspection 150, labour 150, and a discount of 50 the customer sees.
    await call('orders/service-lines', { number, kind: 'INSPECTION', amount: '150' });
    await call('orders/service-lines', { number, kind: 'LABOR', amount: '150' });
    await call('orders/service-lines', { number, kind: 'DISCOUNT', amount: '50' });

    const issued = (await call('orders/issue-parts', { number })) as {
      item: { stockDocumentNumber: string; partsCost: string };
    };
    expect(stockCalls).toHaveLength(1);
    // Parts leave the shelf as a negative movement, at the program's own cost.
    expect(stockCalls[0].lines).toEqual([
      { itemId: ITEM_COMPRESSOR, quantity: '-1.0000' },
      { itemId: ITEM_GAS, quantity: '-1.0000' },
    ]);
    // 250 + 60: the real cost, not the selling price.
    expect(issued.item.partsCost).toBe('310.0000');
    expect(issued.item.stockDocumentNumber).toBe('ADJ-1');

    const afterIssue = await query.rows('SELECT status FROM orders WHERE number = $1', [number]);
    expect(afterIssue[0].status).toBe('IN_PROGRESS');

    const invoiced = (await call('orders/invoice', { number })) as {
      item: { invoiceNumber: string; subTotal: string; taxAmount: string; totalAmount: string };
    };
    expect(invoiceCalls).toHaveLength(1);
    const lines = invoiceCalls[0].lines;
    // 460 of parts + 150 inspection + 150 labour = 760, less the 50 discount,
    // which the add-on takes off the lines because the program spreads a
    // document discount over goods lines only.
    expect(lines).toHaveLength(4);
    const invoicedGross = lines.reduce((total, line) => total + Number(line.amount), 0);
    expect(round4(invoicedGross)).toBe('710.0000');
    expect(invoiceCalls[0].discountAmount).toBeUndefined();
    expect(invoiceCalls[0].partsCost).toBe('310.0000');
    // 460 + 300 − 50 = 710, tax 14% = 99.4, total 809.4.
    expect(invoiced.item.subTotal).toBe('710.0000');
    expect(invoiced.item.taxAmount).toBe('99.4000');
    expect(invoiced.item.totalAmount).toBe('809.4000');

    // What the program said is what the order keeps.
    const stored2 = await query.rows(
      'SELECT invoice_number, invoice_subtotal, invoice_tax, invoice_total, parts_cost FROM orders WHERE number = $1',
      [number],
    );
    expect(stored2[0].invoice_number).toBe('INV-1');
    expect(stored2[0].invoice_subtotal).toBe('710.0000');
    expect(stored2[0].invoice_total).toBe('809.4000');

    // 710 − 310 = 400 of profit, split the way the mock-up shows it: the
    // reports read the same rows the documents wrote.
    const report = (await call('reports/order-profit', {}, 'GET')) as { items: Record<string, unknown>[] };
    const row = report.items.find((entry) => entry.number === number);
    expect(row).toBeDefined();
    expect(row!.partsRevenue).toBe('460.0000');
    expect(row!.laborRevenue).toBe('150.0000');
    expect(row!.inspectionRevenue).toBe('150.0000');
    expect(row!.discount).toBe('50.0000');
    expect(row!.netRevenue).toBe('710.0000');
    expect(row!.partsCost).toBe('310.0000');
    expect(row!.profit).toBe('400.0000');
    const period = (await call('reports/period-profit', {}, 'GET')) as { items: Record<string, unknown>[] };
    expect(period.items[0].period).toBe('2026-12');
    expect(period.items[0].profit).toBe('400.0000');
    const technicians = (await call('reports/technicians', {}, 'GET')) as { items: Record<string, unknown>[] };
    expect(technicians.items[0].technicianName).toBe('أسمر');

    // Only now may the device go back to its owner.
    const delivered = (await call('orders/status', { number, status: 'DELIVERED' })) as {
      item: { status: string };
    };
    expect(delivered.item.status).toBe('DELIVERED');
  });

  it('hides the parts detail on the invoice when asked, without changing a single figure', async () => {
    const created = (await call('orders', {
      customerId: CUSTOMER,
      deviceName: 'غسالة',
      fault: 'تسريب',
      orderDate: '2026-12-12',
    })) as { item: { number: string } };
    const number = created.item.number;
    await call('orders/parts', { number, itemId: ITEM_COMPRESSOR, quantity: '1', unitPrice: '300' });
    await call('orders/service-lines', { number, kind: 'LABOR', amount: '100' });
    await call('orders/issue-parts', { number });

    const invoiced = (await call('orders/invoice', { number, hideParts: true })) as {
      item: { subTotal: string };
    };
    const lines = invoiceCalls[0].lines;
    expect(lines.map((line) => line.description)).toEqual(['قطع غيار (بدون تفاصيل)', 'أجرة صيانة']);
    expect(lines.map((line) => line.amount)).toEqual(['300.0000', '100.0000']);
    expect(invoiced.item.subTotal).toBe('400.0000');
  });

  it('bills a visit with no parts at all: one line, no stock movement', async () => {
    const created = (await call('orders', {
      customerId: CUSTOMER,
      deviceName: 'مكيف',
      fault: 'كشف فقط',
      noParts: true,
      orderDate: '2026-12-12',
    })) as { item: { number: string } };
    const number = created.item.number;

    await expect(call('orders/parts', { number, itemId: ITEM_GAS, quantity: '1' })).rejects.toThrow(
      /صيانة بدون قطع/,
    );
    await call('orders/service-lines', { number, kind: 'INSPECTION', amount: '150' });
    await expect(call('orders/issue-parts', { number })).rejects.toThrow(/بدون قطع/);

    const invoiced = (await call('orders/invoice', { number })) as {
      item: { subTotal: string; taxAmount: string; totalAmount: string };
    };
    expect(invoiceCalls[0].lines).toHaveLength(1);
    expect(stockCalls).toHaveLength(0);
    expect(invoiced.item.subTotal).toBe('150.0000');
    expect(invoiced.item.taxAmount).toBe('21.0000');
    expect(invoiced.item.totalAmount).toBe('171.0000');
  });

  it('refuses to invoice parts that never left the store, and refuses to cancel while they are out', async () => {
    const created = (await call('orders', {
      customerId: CUSTOMER,
      deviceName: 'ديب فريزر',
      fault: 'مش بيسقع',
      orderDate: '2026-12-12',
    })) as { item: { number: string } };
    const number = created.item.number;
    await call('orders/parts', { number, itemId: ITEM_GAS, quantity: '2', unitPrice: '160' });

    await expect(call('orders/invoice', { number })).rejects.toThrow(/ما اتصرفتش/);

    await call('orders/issue-parts', { number });
    expect(stockCalls[0].lines).toEqual([{ itemId: ITEM_GAS, quantity: '-2.0000' }]);

    // Goods are out of the store: cancelling would leave them nowhere.
    await expect(call('orders/cancel', { number, reason: 'العميل رجع الجهاز' })).rejects.toThrow(/ما رجعتش/);

    // Returning them is its own step, on its own document.
    await call('orders/return-parts', { number, itemId: ITEM_GAS, quantity: '2' });
    expect(stockCalls[1].lines).toEqual([{ itemId: ITEM_GAS, quantity: '2.0000' }]);
    const afterReturn = await query.rows('SELECT parts_cost FROM orders WHERE number = $1', [number]);
    expect(afterReturn[0].parts_cost).toBe('0.0000');

    const cancelled = (await call('orders/cancel', { number, reason: 'العميل رجع الجهاز' })) as {
      item: { status: string };
    };
    expect(cancelled.item.status).toBe('CANCELLED');
  });

  it('keeps the five states honest: no delivery before an invoice, no jump from draft to delivered', async () => {
    const created = (await call('orders', {
      customerId: CUSTOMER,
      deviceName: 'بوتاجاز',
      fault: 'شعلة مش بتولع',
      orderDate: '2026-12-12',
    })) as { item: { number: string } };
    const number = created.item.number;

    await expect(call('orders/status', { number, status: 'DELIVERED' })).rejects.toThrow(/مش ممكن/);
    await call('orders/service-lines', { number, kind: 'LABOR', amount: '200' });
    await call('orders/invoice', { number });
    const delivered = (await call('orders/status', { number, status: 'DELIVERED' })) as {
      item: { status: string };
    };
    expect(delivered.item.status).toBe('DELIVERED');
    await expect(call('orders/cancel', { number, reason: 'تراجع' })).rejects.toThrow(/اتعملت له فاتورة/);

    const open = (await call('reports/open-orders', {}, 'GET')) as { items: Record<string, unknown>[] };
    expect(open.items.some((row) => row.number === number)).toBe(false);
  });

  it('keeps a refused invoice as a draft, and a retry posts it instead of raising a second one', async () => {
    const created = (await call('orders', {
      customerId: CUSTOMER,
      deviceName: 'مكنسة',
      fault: 'مش بتشفط',
      orderDate: '2026-12-12',
    })) as { item: { number: string } };
    const number = created.item.number;
    await call('orders/parts', { number, itemId: ITEM_GAS, quantity: '1', unitPrice: '160' });
    await call('orders/service-lines', { number, kind: 'LABOR', amount: '100' });
    await call('orders/issue-parts', { number });

    // The program refuses this one: the customer is over their limit.
    draftInvoices = 1;
    const refused = (await call('orders/invoice', { number })) as {
      item: { status: string; note: string; invoiceNumber: string };
    };
    expect(refused.item.status).toBe('draft');
    expect(refused.item.note).toMatch(/مسودة/);

    const stored = await query.rows(
      'SELECT invoice_id, invoice_status FROM orders WHERE number = $1',
      [number],
    );
    expect(stored[0].invoice_id).not.toBeNull();
    expect(stored[0].invoice_status).toBe('draft');

    // Asking for an invoice again must not raise a second document.
    await expect(call('orders/invoice', { number })).rejects.toThrow(/مسودة مش مرحّلة/);
    expect(invoiceCalls).toHaveLength(1);

    // Posting the draft is its own step, and it moves the cost exactly once.
    const posted = (await call('orders/post-invoice', { number })) as {
      item: { status: string; invoiceNumber: string };
    };
    expect(posted.item.status).toBe('posted');
    const afterPost = await query.rows('SELECT invoice_status FROM orders WHERE number = $1', [number]);
    expect(afterPost[0].invoice_status).toBe('posted');
    await expect(call('orders/post-invoice', { number })).rejects.toThrow(/مرحّلة بالفعل/);
  });

  it('gives a repeated parts issue the same key, so the shelf cannot lose a second part', async () => {
    const created = (await call('orders', {
      customerId: CUSTOMER,
      deviceName: 'سخان',
      fault: 'مش بيسخن',
      orderDate: '2026-12-12',
    })) as { item: { number: string } };
    const number = created.item.number;
    await call('orders/parts', { number, itemId: ITEM_COMPRESSOR, quantity: '1', unitPrice: '300' });
    await call('orders/issue-parts', { number });
    await expect(call('orders/issue-parts', { number })).rejects.toThrow(/مستنية الصرف/);
    // One document, one key: a retry of the same batch could never move goods twice.
    expect(stockCalls).toHaveLength(1);
    expect(stockCalls[0].idempotencyKey).toContain('maintenance-issue-');
    const partsCost = await query.rows('SELECT parts_cost FROM orders WHERE number = $1', [number]);
    expect(partsCost[0].parts_cost).toBe('250.0000');
  });

  it('keeps the parts key inside the program\'s 128 characters with one, two and three parts', async () => {
    // The program refuses a stock key outside 16-128 safe characters. Spelled out, two
    // parts came to 132 and an ordinary two-part repair could not take its parts out.
    const keyOf = (movement: { idempotencyKey?: string }) => {
      const key = movement.idempotencyKey ?? '';
      expect(key).toMatch(/^[a-zA-Z0-9._:-]{16,128}$/);
      return key;
    };
    const batches: { key: string; parts: number }[] = [];

    for (const parts of [
      [{ itemId: ITEM_COMPRESSOR, quantity: '1' }],
      [{ itemId: ITEM_COMPRESSOR, quantity: '1' }, { itemId: ITEM_GAS, quantity: '2.5' }],
      [{ itemId: ITEM_COMPRESSOR, quantity: '1' }, { itemId: ITEM_GAS, quantity: '2.5' }, { itemId: ITEM_THERMOSTAT, quantity: '12.75' }],
    ]) {
      const created = (await call('orders', {
        customerId: CUSTOMER,
        deviceName: 'شفاط مطبخ',
        fault: 'صوت',
        orderDate: '2026-12-12',
      })) as { item: { number: string } };
      const number = created.item.number;
      for (const part of parts) {
        await call('orders/parts', { number, itemId: part.itemId, quantity: part.quantity, unitPrice: '300' });
      }
      const before = stockCalls.length;
      await call('orders/issue-parts', { number });
      const key = keyOf(stockCalls[before]);
      batches.push({ key, parts: parts.length });
      // The number of parts cannot change the key's length any more.
      expect(key.length).toBeLessThanOrEqual(128);
    }
    // One, two and three parts: three different batches, three different keys.
    expect(new Set(batches.map((batch) => batch.key)).size).toBe(3);
    expect(new Set(batches.map((batch) => batch.key.length)).size).toBe(1);
  });

  it('gives the same batch the same key when it is sent again, and a changed quantity a different one', async () => {
    const created = (await call('orders', {
      customerId: CUSTOMER,
      deviceName: 'غسالة',
      fault: 'مش بتعصر',
      orderDate: '2026-12-12',
    })) as { item: { number: string } };
    const number = created.item.number;
    await call('orders/parts', { number, itemId: ITEM_COMPRESSOR, quantity: '1', unitPrice: '300' });
    await call('orders/parts', { number, itemId: ITEM_GAS, quantity: '2.5', unitPrice: '100' });

    // The store refuses the first attempt, so the parts are still waiting: the retry is
    // the same batch and has to land on the same key, or the goods could move twice.
    refuseStock = 1;
    await expect(call('orders/issue-parts', { number })).rejects.toThrow(/the store refused/);
    const first = stockCalls[0].idempotencyKey ?? '';
    await call('orders/issue-parts', { number });
    const retry = stockCalls[1].idempotencyKey ?? '';
    expect(retry).toBe(first);
    expect(retry).toMatch(/^[a-zA-Z0-9._:-]{16,128}$/);

    // A different quantity is a different batch, so it gets a key of its own.
    const other = (await call('orders', {
      customerId: CUSTOMER,
      deviceName: 'غسالة',
      fault: 'مش بتعصر',
      orderDate: '2026-12-12',
    })) as { item: { number: string } };
    await call('orders/parts', { number: other.item.number, itemId: ITEM_COMPRESSOR, quantity: '1', unitPrice: '300' });
    await call('orders/parts', { number: other.item.number, itemId: ITEM_GAS, quantity: '3', unitPrice: '100' });
    await call('orders/issue-parts', { number: other.item.number });
    expect(stockCalls[2].idempotencyKey).not.toBe(first);
  });

  it('keeps two companies on one installation apart: own orders, own numbers, no way across', async () => {
    // A second company on the same installation, added after the upgrade.
    await db.exec(`INSERT INTO public.companies (id, code) VALUES ('${COMPANY_B}', 'B')`);

    const inA = (await call('orders', {
      customerId: CUSTOMER,
      deviceName: 'غسالة',
      fault: 'مش بتعصر',
      orderDate: '2026-12-13',
    })) as { item: { number: string } };
    const inB = (await call(
      'orders',
      { customerId: CUSTOMER, deviceName: 'تكييف', fault: 'مش بيبرد', orderDate: '2026-12-13' },
      'POST',
      COMPANY_B,
    )) as { item: { number: string } };

    // Each company's series starts at one: the number means the same thing in
    // both, and neither company's counter is advanced by the other's work.
    expect(inA.item.number).toMatch(/^SP-2026-\d{5}$/);
    expect(inB.item.number).toBe('SP-2026-00001');

    const listA = (await call('orders', {}, 'GET', COMPANY_A)) as { items: Record<string, unknown>[] };
    const listB = (await call('orders', {}, 'GET', COMPANY_B)) as { items: Record<string, unknown>[] };
    // Company A's list is everything this spec created before, and never the
    // air-conditioner that company B wrote; company B's list is only its own.
    expect(listA.items.map((row) => row.deviceName)).toContain('غسالة');
    expect(listA.items.map((row) => row.deviceName)).not.toContain('تكييف');
    expect(listB.items.map((row) => row.deviceName)).toEqual(['تكييف']);

    // A second order in company A is invisible to company B, by its number too.
    const secondInA = (await call('orders', {
      customerId: CUSTOMER,
      deviceName: 'بوتاجاز',
      fault: 'الشعلة مش بتولع',
      orderDate: '2026-12-13',
    })) as { item: { number: string } };
    const nextInA = `SP-2026-${String(Number(inA.item.number.split('-')[2]) + 1).padStart(5, '0')}`;
    expect(secondInA.item.number).toBe(nextInA);
    await expect(
      call('orders/parts', { number: secondInA.item.number, itemId: ITEM_COMPRESSOR, quantity: '1', unitPrice: '300' }, 'POST', COMPANY_B),
    ).rejects.toThrow(/مفيش أمر صيانة/);

    // The reports are per company as well: company B's profit report lists its
    // own order only.
    const profitB = (await call('reports/order-profit', {}, 'GET', COMPANY_B)) as { items: Record<string, unknown>[] };
    expect(profitB.items).toHaveLength(0);
    const openB = (await call('reports/open-orders', {}, 'GET', COMPANY_B)) as { items: Record<string, unknown>[] };
    expect(openB.items.map((row) => row.deviceName)).toEqual(['تكييف']);
  });
});
