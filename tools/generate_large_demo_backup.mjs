/**
 * Builds a LARGE, fully synthetic company backup (format "kayan-backup", version 1)
 * for load and screen testing. The company name shown everywhere is «المروه».
 *
 * It starts from demo-data/kayan-company-backup-demo.json for the structure that
 * does not grow (chart of accounts, roles, users, branches, fiscal periods,
 * settings, warehouses), drops that file's small transactional data and writes its
 * own, so the books and the stock stay consistent with each other:
 *   - every journal entry balances;
 *   - every stock balance (branch level and warehouse level) equals the sum of
 *     its movements, and a lot's remaining quantity equals the sum of its movements;
 *   - no stock goes below zero;
 *   - the inventory account equals the stock value.
 * No real company data. Deterministic: the same arguments give the same file.
 *
 *   node tools/generate_large_demo_backup.mjs [--items 3000] [--days 330] [--out FILE]
 *
 * Login: admin, accountant, sales. Password: Admin@12345
 */
import { deflateSync } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildAgriculture } from './generate_agriculture_data.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(new URL('../backend/package.json', import.meta.url));
// argon2 hashes the demo passwords. A machine that builds the file without the
// backend's own packages (a proof runner that only has Node) still gets a file
// whose admin can sign in: the fallback is a real argon2id hash of the same
// password, made once and carried here.
let argon2 = null;
try { argon2 = require('argon2'); } catch { argon2 = null; }
const PASSWORD_HASH_FALLBACK = '$argon2id$v=19$m=65536,t=3,p=4$1ErsiSWr90Di+3APuAGHbw$Vc7eIMG2AGlHlKDdrg+9AIUCuBTwlpzvmazvsQMsV90';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const ITEM_COUNT = Number(arg('items', 3000));
const DAYS = Number(arg('days', 330));
// A file for one particular installation: every company id in it is that installation's company id,
// so even a build that does not re-stamp company ids on restore accepts it.
const TARGET_COMPANY_ID = arg('company-id', '');
const OUT = arg('out', join(root, 'backend', 'dist-demo', 'almarwa-large-data-kayan.json'));
const PASSWORD = 'Admin@12345';

// ---------------------------------------------------------------- helpers
let seed = 20261130;
const rnd = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};
const pick = (list) => list[Math.floor(rnd() * list.length)];
const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
let idCounter = 0;
const uuid = (tag) => {
  idCounter += 1;
  const hex = ((idCounter * 2654435761) % 281474976710656).toString(16).padStart(12, '0');
  const n = idCounter.toString(16).padStart(8, '0');
  return `${n}-${String(tag).padStart(4, '0')}-4000-8000-${hex}`;
};
const money = (cents) => (cents / 100).toFixed(2);
const qty = (n) => String(n);
const iso = (d) => d.toISOString();
const dayOf = (date) => `${date.toISOString().slice(0, 10)}T00:00:00.000Z`;
const pad = (n, w) => String(n).padStart(w, '0');

const base = JSON.parse(readFileSync(join(root, 'demo-data', 'kayan-company-backup-demo.json'), 'utf8'));
const T = base.tables;
const companyId = base.companyId;
const admin = T.user.find((u) => u.username === 'admin');
// The chart is the program's own eight digit starter chart (2/4/6/8 digits, entries only on
// the 8-digit accounts), plus one more bank account for the second bank. `--chart legacy`
// keeps the old four digit chart of the base file for tests of the legacy paths.
const CHART = arg('chart', 'eight');
const EIGHT = CHART !== 'legacy';
if (EIGHT) {
  const starterSource = readFileSync(join(root, 'backend', 'prisma', 'starter-chart.ts'), 'utf8');
  const TYPES = { A: 'ASSET', L: 'LIABILITY', E: 'EQUITY', R: 'REVENUE', X: 'EXPENSE' };
  const defs = [...starterSource.matchAll(/^\s*([gp])\('(\d+)', '([^']*)', '([^']*)', ([ALERX])\),/gm)]
    .map(([, kind, code, en, ar, type]) => ({ code, en, ar, type: TYPES[type], postable: kind === 'p' }));
  defs.push({ code: '01010103', en: 'Bank — second current account', ar: 'البنك - الحساب الجاري الثاني', type: 'ASSET', postable: true });
  // Accounts a company adds for payroll, end of service, employee loans and commissions.
  defs.push({ code: '010105', en: 'Other receivables', ar: 'مدينون آخرون', type: 'ASSET', postable: false },
    { code: '01010501', en: 'Employee loans', ar: 'سلف العاملين', type: 'ASSET', postable: true },
    { code: '02010203', en: 'Social insurance payable', ar: 'تأمينات اجتماعية مستحقة', type: 'LIABILITY', postable: true },
    { code: '02010204', en: 'Payroll tax payable', ar: 'ضريبة كسب العمل مستحقة', type: 'LIABILITY', postable: true },
    { code: '02010205', en: 'Other payroll deductions payable', ar: 'استقطاعات رواتب أخرى مستحقة', type: 'LIABILITY', postable: true },
    { code: '02010206', en: 'End-of-service provision', ar: 'مخصص مكافأة نهاية الخدمة', type: 'LIABILITY', postable: true },
    { code: '05020115', en: 'Employer social insurance', ar: 'حصة صاحب العمل في التأمينات', type: 'EXPENSE', postable: true },
    { code: '05020116', en: 'End-of-service expense', ar: 'مصروف مكافأة نهاية الخدمة', type: 'EXPENSE', postable: true },
    { code: '05020117', en: 'Sales commissions', ar: 'عمولات المبيعات', type: 'EXPENSE', postable: true });
  const ids = new Map(defs.map((d) => [d.code, `00000000-0000-4000-8000-${pad(0xa000 + defs.indexOf(d), 12)}`]));
  T.account = defs.map((d) => ({
    id: ids.get(d.code), companyId, code: d.code, nameEn: d.en, nameAr: d.ar, type: d.type,
    parentId: d.code.length > 2 ? ids.get(d.code.slice(0, -2)) ?? null : null, isPostable: d.postable, isActive: true,
    currency: 'EGP', createdAt: '2026-10-12T19:22:54.781Z', updatedAt: '2026-10-12T19:22:54.781Z', createdBy: null, updatedBy: null, deletedAt: null,
  }));
  for (const a of T.account) if (a.code.length > 2 && !a.parentId) throw new Error(`chart: parent of ${a.code} is missing`);
}
const acct = (code) => {
  const found = T.account.find((a) => a.code === code);
  if (!found) throw new Error(`account ${code} is not in the chart`);
  return found.id;
};
const AC = EIGHT
  ? { cash: '01010101', bank1: '01010102', bank2: '01010103', ar: '01010201', inventory: '01010301', vatIn: '01010401', ap: '02010101', vatOut: '02010301', capital: '03010101', sales: '04010101', cogs: '05010101', variance: '05010102' }
  : { cash: '1101', bank1: '1102', bank2: '1103', ar: '1104', inventory: '1105', vatIn: '1106', ap: '2101', vatOut: '2102', capital: '3101', sales: '4101', cogs: '5101', variance: '5301' };
const ACC = {
  ar: acct(AC.ar), inventory: acct(AC.inventory), vatIn: acct(AC.vatIn), ap: acct(AC.ap), vatOut: acct(AC.vatOut),
  capital: acct(AC.capital), salesWholesale: acct(AC.sales), cogs: acct(AC.cogs),
};
const NOW = new Date('2026-11-28T10:00:00.000Z');
const now = iso(NOW);

// ------------------------------------------------------------ master data
const branches = T.branch;
const branchByCode = Object.fromEntries(branches.map((b) => [b.code, b]));
const warehouses = [...T.warehouse];
const extraWarehouses = [
  { code: 'WH-MNS', nameEn: 'Minya Warehouse', nameAr: 'مخزن المنيا', branch: 'MNS', address: 'Minya, Egypt' },
  { code: 'WH-COLD', nameEn: 'Cold Store', nameAr: 'مخزن التبريد', branch: 'MAIN', address: 'Cairo, Egypt' },
  { code: 'WH-BULK', nameEn: 'Bulk Store', nameAr: 'مخزن الجملة', branch: 'MAIN', address: 'Cairo, Egypt' },
];
extraWarehouses.forEach((w, i) => {
  warehouses.push({
    id: `00000000-0000-4000-8000-0000000090${30 + i}`, companyId, branchId: branchByCode[w.branch].id, code: w.code,
    nameEn: w.nameEn, nameAr: w.nameAr, address: w.address, isDefault: false, isActive: true,
    createdAt: now, updatedAt: now, createdBy: admin.id, updatedBy: admin.id, deletedAt: null,
  });
});
// Stock lives in these warehouses; the returns warehouse stays empty on purpose.
const stockWarehouses = warehouses.filter((w) => w.code !== 'WH-RET');

const categoryDefs = [
  ['GROC', 'Groceries', 'بقالة'], ['BEV', 'Beverages', 'مشروبات'], ['DAIRY', 'Dairy', 'ألبان'],
  ['CLEAN', 'Cleaning', 'منظفات'], ['PAPER', 'Paper goods', 'ورقيات'], ['CARE', 'Personal care', 'عناية شخصية'],
  ['STAT', 'Stationery', 'أدوات مكتبية'], ['HOME', 'Household', 'مستلزمات منزلية'],
];
const categories = categoryDefs.map(([code, en, ar]) => ({
  id: uuid(11), companyId, code, nameEn: en, nameAr: ar, isActive: true,
  createdAt: now, updatedAt: now, createdBy: admin.id, updatedBy: admin.id, deletedAt: null,
}));

// family: [category, English, Arabic, unit, carton factor, base cost cents, lot controlled]
const families = [
  ['GROC', 'Rice', 'أرز', 'kg', 10, 3200, false], ['GROC', 'Sugar', 'سكر', 'kg', 10, 2800, false],
  ['GROC', 'Pasta', 'مكرونة', 'pack', 20, 900, false], ['GROC', 'Lentils', 'عدس', 'kg', 10, 4200, false],
  ['GROC', 'Cooking oil', 'زيت طعام', 'bottle', 12, 6500, true], ['GROC', 'Tomato paste', 'صلصة طماطم', 'can', 24, 1100, true],
  ['GROC', 'Tea', 'شاي', 'box', 24, 3500, true], ['GROC', 'Salt', 'ملح', 'pack', 30, 300, false],
  ['BEV', 'Orange juice', 'عصير برتقال', 'bottle', 12, 1800, true], ['BEV', 'Mineral water', 'مياه معدنية', 'bottle', 12, 500, true],
  ['BEV', 'Soft drink', 'مشروب غازي', 'can', 24, 700, true], ['BEV', 'Instant coffee', 'قهوة سريعة', 'jar', 12, 5200, true],
  ['DAIRY', 'Milk', 'لبن', 'box', 12, 2600, true], ['DAIRY', 'Yogurt', 'زبادي', 'cup', 24, 600, true],
  ['DAIRY', 'White cheese', 'جبنة بيضاء', 'tin', 12, 4800, true], ['DAIRY', 'Butter', 'زبدة', 'pack', 20, 3900, true],
  ['CLEAN', 'Laundry powder', 'مسحوق غسيل', 'bag', 8, 7800, false], ['CLEAN', 'Dish soap', 'سائل جلي', 'bottle', 12, 2400, false],
  ['CLEAN', 'Floor cleaner', 'منظف أرضيات', 'bottle', 12, 3100, false], ['CLEAN', 'Bleach', 'مبيض', 'bottle', 12, 1500, false],
  ['PAPER', 'Tissues', 'مناديل', 'box', 40, 900, false], ['PAPER', 'Toilet paper', 'ورق تواليت', 'pack', 12, 3600, false],
  ['PAPER', 'Kitchen roll', 'ورق مطبخ', 'pack', 12, 2900, false], ['PAPER', 'Paper cups', 'أكواب ورقية', 'pack', 20, 1700, false],
  ['CARE', 'Shampoo', 'شامبو', 'bottle', 12, 5400, true], ['CARE', 'Soap bar', 'صابون', 'piece', 48, 600, false],
  ['CARE', 'Toothpaste', 'معجون أسنان', 'tube', 24, 2200, true], ['CARE', 'Hand cream', 'كريم يدين', 'tube', 24, 3300, true],
  ['STAT', 'Notebook', 'كراسة', 'piece', 50, 800, false], ['STAT', 'Ballpoint pen', 'قلم حبر', 'box', 20, 2000, false],
  ['STAT', 'Copy paper', 'ورق تصوير', 'ream', 5, 17500, false], ['STAT', 'Stapler', 'دباسة', 'piece', 24, 2700, false],
  ['HOME', 'Plastic bowl', 'وعاء بلاستيك', 'piece', 24, 1900, false], ['HOME', 'Cooking pot', 'حلة طبخ', 'piece', 6, 14500, false],
  ['HOME', 'Light bulb', 'لمبة', 'piece', 50, 1200, false], ['HOME', 'Extension cord', 'وصلة كهرباء', 'piece', 20, 6900, false],
  ['HOME', 'Storage box', 'صندوق تخزين', 'piece', 12, 8800, false], ['HOME', 'Cleaning cloth', 'قطعة تنظيف', 'pack', 30, 1400, false],
  ['GROC', 'Chickpeas', 'حمص', 'kg', 10, 5100, false], ['GROC', 'Flour', 'دقيق', 'kg', 10, 1800, false],
];
const sizes = [['250 g', '٢٥٠ جم', 0.6], ['500 g', '٥٠٠ جم', 1], ['1 kg', '١ كجم', 1.7], ['2 kg', '٢ كجم', 3.1], ['5 kg', '٥ كجم', 7]];
const brands = [
  ['Al Nakheel', 'النخيل'], ['Delta', 'دلتا'], ['Nile', 'النيل'], ['Sphinx', 'أبو الهول'], ['Pharaoh', 'الفرعون'],
  ['Oasis', 'الواحة'], ['Cairo', 'القاهرة'], ['Sunrise', 'الشروق'], ['Golden', 'الذهبية'], ['Fayoum', 'الفيوم'],
  ['Minya', 'المنيا'], ['Luxor', 'الأقصر'], ['Aswan', 'أسوان'], ['Alex', 'الإسكندرية'], ['Sinai', 'سيناء'],
];

const catId = Object.fromEntries(categories.map((c) => [c.code, c.id]));
const items = [];
const itemUnits = [];
outer: for (let b = 0; ; b += 1) {
  for (const family of families) {
    for (const size of sizes) {
      if (items.length >= ITEM_COUNT) break outer;
      const brand = brands[(items.length + b) % brands.length];
      const [cat, en, ar, unit, factor, baseCost, lot] = family;
      const costCents = Math.max(50, Math.round((baseCost * size[2] * (0.9 + (b % 7) * 0.03)) / 5) * 5);
      const priceCents = Math.round((costCents * (1.18 + rnd() * 0.3)) / 5) * 5;
      const n = items.length + 1;
      const code = `MRW-${pad(n, 5)}`;
      const ean12 = `6223${pad(n, 8)}`;
      const check = (10 - (ean12.split('').reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0) % 10)) % 10;
      const id = uuid(21);
      items.push({
        id, companyId, code, nameEn: `${en} ${brand[0]} ${size[0]}`, nameAr: `${ar} ${brand[1]} ${size[1]}`, unit,
        barcode: `${ean12}${check}`, salePrice: money(priceCents), taxRate: '14', isStockTracked: true, isActive: true,
        notes: null, createdAt: now, updatedAt: now, createdBy: admin.id, updatedBy: admin.id, deletedAt: null,
        categoryId: catId[cat],
        _cost: costCents, _lot: lot, _price: priceCents,
      });
      itemUnits.push({
        id: uuid(22), itemId: id, unit: 'carton', factor: String(factor), barcode: `UNIT-${pad(n, 8)}`,
        salePrice: money(priceCents * factor), purchasePrice: money(costCents * factor), createdAt: now,
      });
    }
  }
}

const firstNames = ['أحمد', 'محمد', 'محمود', 'علي', 'حسن', 'إبراهيم', 'مصطفى', 'عمر', 'خالد', 'طارق', 'سامي', 'ياسر'];
const tradeNames = ['للتجارة', 'للتوزيع', 'للمواد الغذائية', 'للمستلزمات', 'للتوريدات', 'وأولاده', 'للجملة', 'ماركت'];
const towns = ['القاهرة', 'الجيزة', 'الإسكندرية', 'المنيا', 'أسيوط', 'طنطا', 'المنصورة', 'الأقصر'];
const customers = [];
for (let i = 1; i <= 400; i += 1) {
  customers.push({
    id: uuid(31), companyId, code: `C-${pad(1000 + i, 4)}`, nameEn: `Customer ${i}`,
    nameAr: `${pick(firstNames)} ${pick(tradeNames)}`, phone: `+20 10${pad(int(0, 99999999), 8)}`,
    email: null, taxNumber: null, address: `${pick(towns)}`, creditLimit: String(int(5, 50) * 10000), isActive: true,
    notes: null, createdAt: now, updatedAt: now, createdBy: admin.id, updatedBy: admin.id, deletedAt: null,
  });
}
const suppliers = [];
for (let i = 1; i <= 120; i += 1) {
  suppliers.push({
    id: uuid(32), companyId, code: `S-${pad(2000 + i, 4)}`, nameEn: `Supplier ${i}`,
    nameAr: `${pick(brands)[1]} ${pick(tradeNames)}`, phone: `+20 2${pad(int(0, 9999999), 7)}`,
    email: null, taxNumber: null, address: `${pick(towns)}`, isActive: true,
    notes: null, createdAt: now, updatedAt: now, createdBy: admin.id, updatedBy: admin.id, deletedAt: null,
  });
}

// ------------------------------------------------------------ transactions
const movements = [];
const journalEntries = [];
const journalLines = [];
const salesInvoices = [];
const salesInvoiceLines = [];
const purchaseInvoices = [];
const purchaseInvoiceLines = [];
const batches = [];
const stock = new Map(); // `${warehouseId}|${itemId}` -> {qty, value in cents}
const batchByKey = new Map(); // warehouse|item -> [batch]
const key = (w, i) => `${w}|${i}`;
const warehouseById = Object.fromEntries(warehouses.map((w) => [w.id, w]));
let journalSeq = 0;
let salesSeq = 0;
let purchaseSeq = 0;

function movement({ warehouse, item, date, direction, quantity, unitCost, refType, refId, refNumber, batch, notes }) {
  const total = quantity * unitCost;
  movements.push({
    id: uuid(41), companyId, branchId: warehouse.branchId, warehouseId: warehouse.id, costCenterId: null,
    itemId: item.id, movementDate: dayOf(date), direction, quantity: qty(quantity), unitCost: money(unitCost),
    totalCost: money(total), enteredUnit: null, enteredQuantity: null, unitFactor: null,
    batchId: batch ? batch.id : null, storageLocationId: null, sourceLineId: null, lotUnitCost: null,
    referenceType: refType, referenceId: refId, referenceNumber: refNumber, notes: notes ?? null,
    createdAt: iso(date), createdBy: admin.id,
  });
  const k = key(warehouse.id, item.id);
  const s = stock.get(k) ?? { qty: 0, value: 0 };
  const sign = direction === 'IN' ? 1 : -1;
  s.qty += sign * quantity;
  s.value += sign * total;
  stock.set(k, s);
  if (batch) batch.remainingQuantity += sign * quantity;
}

function journal(date, description, lines) {
  journalSeq += 1;
  const id = uuid(51);
  const totalDebit = lines.reduce((s, l) => s + l.debit, 0);
  const totalCredit = lines.reduce((s, l) => s + l.credit, 0);
  if (totalDebit !== totalCredit) throw new Error(`unbalanced journal ${journalSeq}: ${totalDebit} vs ${totalCredit}`);
  const number = `JE-2026-${pad(journalSeq, 5)}`;
  journalEntries.push({
    id, companyId, branchId: branches[0].id, entryNumber: number, entryDate: dayOf(date), description,
    status: 'POSTED', currency: 'EGP', totalDebit: money(totalDebit), totalCredit: money(totalCredit),
    reversalOfId: null, postedAt: iso(date), postedBy: admin.id, createdAt: iso(date), updatedAt: iso(date), createdBy: admin.id,
  });
  lines.forEach((l, i) => journalLines.push({
    id: uuid(52), journalEntryId: id, lineNumber: i + 1, accountId: l.account, debit: money(l.debit), credit: money(l.credit),
    description: l.description ?? null, costCenterId: null,
  }));
  return { id, number };
}

// Opening stock at the end of FY2025: up to three warehouses per item, lots for lot-controlled items.
const openingDate = new Date('2025-12-31T00:00:00.000Z');
let openingValue = 0;
const openingByWh = new Map();
const addOpening = (w, v) => openingByWh.set(w.id, (openingByWh.get(w.id) ?? 0) + v);
items.forEach((item, index) => {
  const places = [stockWarehouses[0], stockWarehouses[int(1, stockWarehouses.length - 1)], stockWarehouses[int(1, stockWarehouses.length - 1)]];
  for (const warehouse of [...new Set(places)]) {
    const total = int(40, 400);
    if (item._lot) {
      const lots = int(1, 2);
      for (let l = 0; l < lots; l += 1) {
        const q = Math.max(1, Math.round(total / lots));
        const expiry = new Date(NOW.getTime() + int(120, 540) * 86400000);
        const batch = {
          id: uuid(61), companyId, branchId: warehouse.branchId, warehouseId: warehouse.id, itemId: item.id,
          batchNumber: `L${pad(index + 1, 5)}-${l + 1}`, productionDate: null,
          expiryDate: expiry.toISOString().slice(0, 10), receivedQuantity: qty(q), remainingQuantity: 0,
          reservedQuantity: '0', unitCost: money(item._cost), status: 'OPEN', sourceType: 'OPENING', sourceId: null,
          sourceNumber: null, storageLocationId: null, notes: null, createdAt: iso(openingDate), updatedAt: iso(openingDate),
          createdBy: admin.id, updatedBy: admin.id, deletedAt: null,
        };
        batches.push(batch);
        const k = key(warehouse.id, item.id);
        if (!batchByKey.has(k)) batchByKey.set(k, []);
        batchByKey.get(k).push(batch);
        movement({ warehouse, item, date: openingDate, direction: 'IN', quantity: q, unitCost: item._cost, refType: 'OPENING', refId: null, refNumber: null, batch, notes: 'Opening stock' });
        openingValue += q * item._cost;
        addOpening(warehouse, q * item._cost);
      }
    } else {
      movement({ warehouse, item, date: openingDate, direction: 'IN', quantity: total, unitCost: item._cost, refType: 'OPENING', refId: null, refNumber: null, notes: 'Opening stock' });
      openingValue += total * item._cost;
      addOpening(warehouse, total * item._cost);
    }
  }
});
const openingJournals = new Map();
for (const w of stockWarehouses) {
  const v = openingByWh.get(w.id) ?? 0;
  if (v === 0) continue;
  openingJournals.set(w.id, journal(openingDate, `Opening stock brought forward from FY2025, ${w.code}`, [
    { account: ACC.inventory, debit: v, credit: 0, description: 'Opening stock' },
    { account: ACC.capital, debit: 0, credit: v, description: 'Opening stock against capital' },
  ]));
}

const start = new Date('2026-01-02T00:00:00.000Z');
for (let d = 0; d < DAYS; d += 1) {
  const date = new Date(start.getTime() + d * 86400000);
  if (date.getUTCDay() === 5) continue; // Friday: closed
  // purchases
  const purchaseCount = d % 3 === 0 ? int(1, 3) : int(0, 1);
  for (let p = 0; p < purchaseCount; p += 1) {
    purchaseSeq += 1;
    const supplier = pick(suppliers);
    const warehouse = pick(stockWarehouses);
    const invId = uuid(71);
    const number = `PINV-2026-${pad(purchaseSeq, 4)}`;
    const lines = int(3, 8);
    let sub = 0;
    let tax = 0;
    const prepared = [];
    for (let l = 0; l < lines; l += 1) {
      const item = pick(items);
      const q = int(24, 240);
      const lineTotal = q * item._cost;
      const lineTax = Math.round(lineTotal * 0.14);
      sub += lineTotal;
      tax += lineTax;
      prepared.push({ item, q, lineTotal, lineTax });
    }
    const entry = journal(date, `Purchase invoice ${number}`, [
      { account: ACC.inventory, debit: sub, credit: 0 },
      { account: ACC.vatIn, debit: tax, credit: 0 },
      { account: ACC.ap, debit: 0, credit: sub + tax },
    ]);
    purchaseInvoices.push({
      id: invId, companyId, branchId: warehouse.branchId, invoiceNumber: number, supplierReference: `SUP-${int(10000, 99999)}`,
      invoiceDate: dayOf(date), dueDate: dayOf(new Date(date.getTime() + 30 * 86400000)), supplierId: supplier.id,
      status: 'POSTED', currency: 'EGP', subTotal: money(sub), taxAmount: money(tax), totalAmount: money(sub + tax), paidAmount: '0',
      notes: null, journalEntryId: entry.id, postedAt: iso(date), postedBy: admin.id, createdAt: iso(date), updatedAt: iso(date),
      createdBy: admin.id, deletedAt: null,
    });
    prepared.forEach((line, i) => {
      purchaseInvoiceLines.push({
        id: uuid(72), invoiceId: invId, lineNumber: i + 1, itemId: line.item.id, description: line.item.nameAr,
        quantity: qty(line.q), unitPrice: money(line.item._cost), taxRate: '14', taxAmount: money(line.lineTax), lineTotal: money(line.lineTotal),
      });
      let batch = null;
      if (line.item._lot) {
        batch = {
          id: uuid(61), companyId, branchId: warehouse.branchId, warehouseId: warehouse.id, itemId: line.item.id,
          batchNumber: `P${pad(purchaseSeq, 4)}-${i + 1}`, productionDate: null,
          expiryDate: new Date(date.getTime() + int(150, 500) * 86400000).toISOString().slice(0, 10),
          receivedQuantity: qty(line.q), remainingQuantity: 0, reservedQuantity: '0', unitCost: money(line.item._cost),
          status: 'OPEN', sourceType: 'PURCHASE_INVOICE', sourceId: invId, sourceNumber: number, storageLocationId: null, notes: null,
          createdAt: iso(date), updatedAt: iso(date), createdBy: admin.id, updatedBy: admin.id, deletedAt: null,
        };
        batches.push(batch);
        const k = key(warehouse.id, line.item.id);
        if (!batchByKey.has(k)) batchByKey.set(k, []);
        batchByKey.get(k).push(batch);
      }
      movement({ warehouse, item: line.item, date, direction: 'IN', quantity: line.q, unitCost: line.item._cost, refType: 'PURCHASE_INVOICE', refId: invId, refNumber: number, batch });
    });
  }
  // sales
  const salesCount = int(14, 36);
  for (let s = 0; s < salesCount; s += 1) {
    const warehouse = pick(stockWarehouses);
    const wanted = int(1, 5);
    const lines = [];
    for (let attempt = 0; attempt < 30 && lines.length < wanted; attempt += 1) {
      const item = pick(items);
      if (lines.some((l) => l.item === item)) continue;
      const have = stock.get(key(warehouse.id, item.id));
      if (!have || have.qty < 2) continue;
      const q = Math.min(have.qty, int(1, 12));
      lines.push({ item, q });
    }
    if (lines.length === 0) continue;
    salesSeq += 1;
    const customer = pick(customers);
    const invId = uuid(81);
    const number = `SINV-2026-${pad(salesSeq, 4)}`;
    let sub = 0;
    let tax = 0;
    let cost = 0;
    const prepared = lines.map((line) => {
      const lineTotal = line.q * line.item._price;
      const lineTax = Math.round(lineTotal * 0.14);
      const lineCost = line.q * line.item._cost;
      sub += lineTotal;
      tax += lineTax;
      cost += lineCost;
      return { ...line, lineTotal, lineTax, lineCost };
    });
    const entry = journal(date, `Sales invoice ${number}`, [
      { account: ACC.ar, debit: sub + tax, credit: 0 },
      { account: ACC.salesWholesale, debit: 0, credit: sub },
      { account: ACC.vatOut, debit: 0, credit: tax },
      { account: ACC.cogs, debit: cost, credit: 0 },
      { account: ACC.inventory, debit: 0, credit: cost },
    ]);
    salesInvoices.push({
      id: invId, companyId, branchId: warehouse.branchId, invoiceNumber: number, invoiceDate: dayOf(date),
      dueDate: dayOf(new Date(date.getTime() + 14 * 86400000)), customerId: customer.id, status: 'POSTED', currency: 'EGP',
      subTotal: money(sub), taxAmount: money(tax), totalAmount: money(sub + tax), paidAmount: '0', costOfGoods: money(cost),
      notes: null, journalEntryId: entry.id, postedAt: iso(date), postedBy: admin.id, createdAt: iso(date), updatedAt: iso(date),
      createdBy: admin.id, deletedAt: null,
    });
    prepared.forEach((line, i) => {
      salesInvoiceLines.push({
        id: uuid(82), invoiceId: invId, lineNumber: i + 1, itemId: line.item.id, description: line.item.nameAr,
        quantity: qty(line.q), unitPrice: money(line.item._price), taxRate: '14', taxAmount: money(line.lineTax),
        lineTotal: money(line.lineTotal), unitCost: money(line.item._cost), costTotal: money(line.lineCost),
      });
      // A lot-controlled item leaves its lots first-expiry-first-out.
      let left = line.q;
      const lots = (batchByKey.get(key(warehouse.id, line.item.id)) ?? [])
        .filter((b) => b.remainingQuantity > 0)
        .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
      for (const lot of lots) {
        if (left === 0) break;
        const take = Math.min(left, lot.remainingQuantity);
        movement({ warehouse, item: line.item, date, direction: 'OUT', quantity: take, unitCost: line.item._cost, refType: 'SALES_INVOICE', refId: invId, refNumber: number, batch: lot });
        left -= take;
      }
      if (left > 0) {
        movement({ warehouse, item: line.item, date, direction: 'OUT', quantity: left, unitCost: line.item._cost, refType: 'SALES_INVOICE', refId: invId, refNumber: number });
      }
    });
  }
}

// ------------------------------------------------ every other module gets data
// Synthetic rows shaped like the ones the program itself writes, so no screen opens empty.
const std = (date) => ({ createdAt: iso(date), updatedAt: iso(date), createdBy: admin.id, updatedBy: admin.id, deletedAt: null });
const ext = {};
const rawExt = {};
const seqs = {};
const nextSeq = (k) => { seqs[k] = (seqs[k] ?? 0) + 1; return seqs[k]; };
const endDate = new Date(NOW.getTime() - 86400000);
const cap = (d) => (d > endDate ? endDate : d);
const mainWh = stockWarehouses[0];
const nonLot = items.filter((i) => !i._lot);

// storage locations: a zone and racks in each stock warehouse
ext.storageLocation = [];
const locations = [];
for (const w of stockWarehouses) {
  const zone = { id: uuid(91), companyId, branchId: w.branchId, warehouseId: w.id, parentId: null, kind: 'ZONE', code: `${w.code}-Z1`, nameEn: 'Zone A', nameAr: 'المنطقة أ', isActive: true, ...std(NOW) };
  ext.storageLocation.push(zone);
  for (let r = 1; r <= 4; r += 1) {
    const rack = { id: uuid(91), companyId, branchId: w.branchId, warehouseId: w.id, parentId: zone.id, kind: 'RACK', code: `${w.code}-R${r}`, nameEn: `Rack ${r}`, nameAr: `رف رقم ${r}`, isActive: true, ...std(NOW) };
    ext.storageLocation.push(rack);
    locations.push(rack);
  }
}

// reorder levels
ext.itemWarehouseSetting = [];
for (const item of items.slice(0, 400)) {
  for (const w of [stockWarehouses[0], stockWarehouses[1]]) {
    const min = int(10, 40);
    ext.itemWarehouseSetting.push({ id: uuid(92), companyId, warehouseId: w.id, itemId: item.id, minQuantity: qty(min), reorderQuantity: qty(min * 2), maxQuantity: qty(min * 6), createdAt: now, updatedAt: now });
  }
}

// cash and bank accounts, capital paid in, receipts and payments
const cashDefs = [
  ['BOX1', 'CASH', 'Main cash box', 'الخزينة الرئيسية', AC.cash, null],
  ['CIB', 'BANK', 'Commercial bank current account', 'البنك التجاري - حساب جار', AC.bank1, 'البنك التجاري'],
  ['QNB', 'BANK', 'Qatar National Bank current account', 'بنك قطر الوطني - حساب جار', AC.bank2, 'بنك قطر الوطني'],
];
const cashAccounts = cashDefs.map(([code, kind, en, ar, gl, bank], i) => ({
  id: uuid(93), companyId, branchId: null, code, nameEn: en, nameAr: ar, kind, currency: 'EGP', accountId: acct(gl),
  bankName: bank, bankAccountNumber: bank ? `0100${pad(i + 1, 8)}` : null, iban: null, swiftCode: null, notes: null, isActive: true, ...std(openingDate),
}));
ext.cashAccount = cashAccounts;
const glOf = (c) => c.accountId;
const paidIn = journal(openingDate, 'Capital paid in cash and bank', [
  { account: glOf(cashAccounts[0]), debit: 50000000, credit: 0 },
  { account: glOf(cashAccounts[1]), debit: 3000000000, credit: 0 },
  { account: glOf(cashAccounts[2]), debit: 3000000000, credit: 0 },
  { account: ACC.capital, debit: 0, credit: 6050000000 },
]);
ext.cashVoucher = [];
ext.cashVoucherAllocation = [];
const centsOf = (str) => Math.round(Number(str) * 100);
salesInvoices.forEach((inv, i) => {
  if (i % 3 !== 0) return;
  const date = cap(new Date(new Date(inv.invoiceDate).getTime() + int(1, 12) * 86400000));
  const cash = cashAccounts[i % 2 === 0 ? 0 : 1 + (i % 4 === 1 ? 0 : 1)];
  const amount = centsOf(inv.totalAmount);
  const n = nextSeq('RC');
  const voucherId = uuid(94);
  const entry = journal(date, `Receipt RC-${pad(n, 6)}`, [
    { account: glOf(cash), debit: amount, credit: 0 },
    { account: ACC.ar, debit: 0, credit: amount },
  ]);
  ext.cashVoucher.push({ id: voucherId, companyId, branchId: inv.branchId, voucherNumber: `RC-${pad(n, 6)}`, voucherDate: dayOf(date), kind: 'RECEIPT', cashAccountId: cash.id, amount: money(amount), currency: 'EGP', customerId: inv.customerId, supplierId: null, counterAccountId: null, costCenterId: null, description: `تحصيل فاتورة مبيعات ${inv.invoiceNumber}`, reference: null, status: 'POSTED', journalEntryId: entry.id, postedAt: iso(date), postedBy: admin.id, reconciledAt: null, reconciliationId: null, ...std(date) });
  ext.cashVoucherAllocation.push({ id: uuid(95), voucherId, salesInvoiceId: inv.id, purchaseInvoiceId: null, amount: money(amount) });
  inv.paidAmount = money(amount);
});
purchaseInvoices.forEach((inv, i) => {
  if (i % 3 !== 1) return;
  const date = cap(new Date(new Date(inv.invoiceDate).getTime() + int(2, 20) * 86400000));
  const cash = cashAccounts[1 + (i % 2)];
  const amount = centsOf(inv.totalAmount);
  const n = nextSeq('PV');
  const voucherId = uuid(94);
  const entry = journal(date, `Payment PV-${pad(n, 6)}`, [
    { account: ACC.ap, debit: amount, credit: 0 },
    { account: glOf(cash), debit: 0, credit: amount },
  ]);
  ext.cashVoucher.push({ id: voucherId, companyId, branchId: inv.branchId, voucherNumber: `PV-${pad(n, 6)}`, voucherDate: dayOf(date), kind: 'PAYMENT', cashAccountId: cash.id, amount: money(amount), currency: 'EGP', customerId: null, supplierId: inv.supplierId, counterAccountId: null, costCenterId: null, description: `سداد فاتورة مشتريات ${inv.invoiceNumber}`, reference: null, status: 'POSTED', journalEntryId: entry.id, postedAt: iso(date), postedBy: admin.id, reconciledAt: null, reconciliationId: null, ...std(date) });
  ext.cashVoucherAllocation.push({ id: uuid(95), voucherId, salesInvoiceId: null, purchaseInvoiceId: inv.id, amount: money(amount) });
  inv.paidAmount = money(amount);
});

// opening balance documents, one per warehouse, linked to that warehouse's opening journal
ext.openingBalance = [];
ext.openingBalanceLine = [];
for (const w of stockWarehouses) {
  const j = openingJournals.get(w.id);
  if (!j) continue;
  const n = nextSeq('OB');
  const obId = uuid(96);
  let line = 0;
  let total = 0;
  for (const m of movements.filter((x) => x.referenceType === 'OPENING' && x.warehouseId === w.id)) {
    line += 1;
    total += centsOf(m.totalCost);
    ext.openingBalanceLine.push({ id: uuid(97), openingBalanceId: obId, accountId: ACC.inventory, customerId: null, supplierId: null, itemId: m.itemId, storageLocationId: null, debit: m.totalCost, credit: '0', quantity: m.quantity, unitCost: m.unitCost, description: null, lineNumber: line });
  }
  line += 1;
  ext.openingBalanceLine.push({ id: uuid(97), openingBalanceId: obId, accountId: ACC.capital, customerId: null, supplierId: null, itemId: null, storageLocationId: null, debit: '0', credit: money(total), quantity: null, unitCost: null, description: 'Opening stock against capital', lineNumber: line });
  ext.openingBalance.push({ id: obId, companyId, branchId: w.branchId, warehouseId: w.id, documentNumber: `OB-${pad(n, 6)}`, importFingerprint: null, asOfDate: dayOf(openingDate), description: `أرصدة افتتاحية - ${w.nameAr}`, status: 'POSTED', totalDebit: money(total), totalCredit: money(total), journalEntryId: j.id, postedAt: iso(openingDate), postedBy: admin.id, ...std(openingDate) });
}

// stock transfers with their approval chain, actions, documents and movements
const wm = stockWarehouses.filter((w) => w.code !== 'WH-RET');
ext.stockTransfer = []; ext.stockTransferLine = []; ext.stockTransferAction = [];
ext.stockDocument = []; ext.stockDocumentLine = []; ext.stockDocumentCreationRequest = [];
ext.approvalDecision = [];
const policy = { id: uuid(98), companyId, operation: 'STOCK_TRANSFER', nameEn: 'All stock transfers', nameAr: 'كل التحويلات المخزنية', priority: 100, isActive: true, branchId: null, sourceWarehouseId: null, destinationWarehouseId: null, minimumAmount: null, minimumQuantity: null, alwaysRequire: true, createdAt: now, updatedAt: now, createdBy: admin.id, updatedBy: admin.id };
ext.approvalPolicy = [policy];
ext.approvalLevel = [
  { id: uuid(98), policyId: policy.id, level: 1, nameEn: 'Warehouse manager review', nameAr: 'مراجعة مدير المخازن', permission: 'inventory.transfer.review', roleCode: 'ADMIN', optional: false },
  { id: uuid(98), policyId: policy.id, level: 2, nameEn: 'Final approval', nameAr: 'الاعتماد النهائي', permission: 'inventory.transfer.approve', roleCode: 'ADMIN', optional: false },
];
const transferStatuses = ['CLOSED', 'CLOSED', 'RECEIVED', 'RECEIVED', 'DISPATCHED', 'APPROVED', 'PENDING_APPROVAL', 'DRAFT', 'REJECTED'];
for (let t = 0; t < 45; t += 1) {
  const status = transferStatuses[t % transferStatuses.length];
  const date = new Date(NOW.getTime() - (60 - t) * 86400000);
  const src = pick(wm);
  let dst = pick(wm);
  while (dst.id === src.id) dst = pick(wm);
  const transferId = uuid(99);
  const n = nextSeq('ST');
  const number = `TR-${dayOf(date).slice(0, 10).replace(/-/g, '')}-${pad(n, 4)}`;
  const moves = !['DRAFT', 'PENDING_APPROVAL', 'REJECTED', 'APPROVED'].includes(status);
  const chosen = [];
  for (let a = 0; a < 40 && chosen.length < int(1, 4); a += 1) {
    const item = pick(nonLot);
    const have = stock.get(key(src.id, item.id));
    if (!have || have.qty < 20 || chosen.some((c) => c.item === item)) continue;
    chosen.push({ item, q: int(3, Math.min(15, have.qty - 5)) });
  }
  if (chosen.length === 0) continue;
  const approvedAt = status === 'DRAFT' ? null : new Date(date.getTime() + 3600000);
  ext.stockTransfer.push({
    id: transferId, companyId, sourceBranchId: src.branchId, destinationBranchId: dst.branchId, sourceWarehouseId: src.id, destinationWarehouseId: dst.id,
    documentNumber: number, transferDate: dayOf(date), reason: 'موازنة المخزون بين المخازن', notes: null, status, version: 1, idempotencyKey: uuid(100), costCenterId: null,
    reviewedBy: null, reviewedAt: null, approvedBy: ['APPROVED', 'DISPATCHED', 'RECEIVED', 'CLOSED'].includes(status) ? admin.id : null, approvedAt: ['APPROVED', 'DISPATCHED', 'RECEIVED', 'CLOSED'].includes(status) ? iso(approvedAt) : null,
    rejectedBy: status === 'REJECTED' ? admin.id : null, rejectedAt: status === 'REJECTED' ? iso(approvedAt) : null, rejectionReason: status === 'REJECTED' ? 'الكمية المطلوبة غير مبررة' : null,
    submittedBy: status === 'DRAFT' ? null : admin.id, submittedAt: status === 'DRAFT' ? null : iso(date), returnedBy: null, returnedAt: null, returnReason: null,
    settlementDocumentId: null, settlementRequestedBy: null, settlementApprovedBy: null, settlementApprovedAt: null,
    dispatchedBy: moves ? admin.id : null, dispatchedAt: moves ? iso(approvedAt) : null, closedBy: status === 'CLOSED' ? admin.id : null, closedAt: status === 'CLOSED' ? iso(approvedAt) : null,
    cancelledBy: null, cancelledAt: null, createdAt: iso(date), updatedAt: iso(approvedAt ?? date), createdBy: admin.id, updatedBy: admin.id,
  });
  const action = (name, stockDocumentId = null) => ext.stockTransferAction.push({ id: uuid(101), companyId, transferId, requestKey: `${name}:${transferId}`, requestHash: transferId.replace(/-/g, '') + '00000000', action: name, stockDocumentId, resultVersion: 0, createdAt: iso(date) });
  action('CREATE');
  if (status !== 'DRAFT') action('PENDING_APPROVAL');
  if (['APPROVED', 'DISPATCHED', 'RECEIVED', 'CLOSED'].includes(status)) {
    action('APPROVED');
    for (const lv of [1, 2]) ext.approvalDecision.push({ id: uuid(102), companyId, policyId: policy.id, entityType: 'StockTransfer', entityId: transferId, level: lv, cycle: 1, decision: 'APPROVE', reason: null, actorId: admin.id, actorRoleCode: 'ADMIN', requestKey: null, requestHash: null, completesChain: lv === 2, createdAt: iso(approvedAt) });
  }
  if (status === 'REJECTED') {
    action('REJECTED');
    ext.approvalDecision.push({ id: uuid(102), companyId, policyId: policy.id, entityType: 'StockTransfer', entityId: transferId, level: 1, cycle: 1, decision: 'REJECT', reason: 'الكمية المطلوبة غير مبررة', actorId: admin.id, actorRoleCode: 'ADMIN', requestKey: null, requestHash: null, completesChain: null, createdAt: iso(approvedAt) });
  }
  let docId = null;
  if (moves) {
    docId = uuid(103);
    const dn = nextSeq('SD');
    const docNumber = `ST-${pad(dn, 6)}`;
    ext.stockDocument.push({ id: docId, companyId, branchId: src.branchId, kind: 'TRANSFER', documentNumber: docNumber, documentDate: dayOf(date), fromBranchId: src.branchId, toBranchId: dst.branchId, fromWarehouseId: src.id, toWarehouseId: dst.id, status: 'POSTED', editVersion: 0, voucherKind: null, counterpartyName: null, reviewedAt: null, reviewedBy: null, approvedAt: iso(approvedAt), approvedBy: admin.id, reason: `Transfer ${number} dispatch`, notes: 'موازنة المخزون بين المخازن', idempotencyKey: `transfer:${transferId}`, attachmentName: null, attachmentPath: null, stockTakeSessionId: null, costCenterId: null, stockTransferLineId: null, journalEntryId: null, postedAt: iso(approvedAt), postedBy: admin.id, ...std(approvedAt) });
    ext.stockDocumentCreationRequest.push({ companyId, branchId: src.branchId, requestKey: `transfer:${transferId}`, requestHash: transferId.replace(/-/g, '') + '11111111', documentId: docId, createdAt: iso(approvedAt) });
    action('DISPATCH', docId);
    if (['RECEIVED', 'CLOSED'].includes(status)) action('RECEIVE');
    if (status === 'CLOSED') action('CLOSED');
  }
  chosen.forEach((c, i) => {
    const unitCost = Math.round(stock.get(key(src.id, c.item.id)).value / stock.get(key(src.id, c.item.id)).qty);
    const done = ['RECEIVED', 'CLOSED'].includes(status);
    ext.stockTransferLine.push({ id: uuid(104), transferId, itemId: c.item.id, lineNumber: i + 1, requestedQuantity: qty(c.q), dispatchedQuantity: moves ? qty(c.q) : '0', receivedQuantity: done ? qty(c.q) : '0', returnedQuantity: '0', writtenOffQuantity: '0', reportedShortage: '0', reportedDamage: '0', unitCost: moves ? money(unitCost) : '0', unitName: 'قطعة', unitFactor: '1', unitQuantity: qty(c.q), sourceBatchId: null, transitBatchId: null, notes: null, differenceReason: null });
    if (moves) {
      ext.stockDocumentLine.push({ id: uuid(105), documentId: docId, itemId: c.item.id, quantity: qty(c.q), unitCost: money(unitCost), totalCost: money(unitCost * c.q), countedQuantity: null, notes: null, lineNumber: i + 1, unitName: null, unitFactor: null, unitQuantity: null, batchId: null, storageLocationId: null, toStorageLocationId: null });
      movement({ warehouse: src, item: c.item, date, direction: 'OUT', quantity: c.q, unitCost, refType: 'STOCK_TRANSFER', refId: transferId, refNumber: number, notes: 'Transfer out' });
      movement({ warehouse: dst, item: c.item, date, direction: 'IN', quantity: c.q, unitCost, refType: 'STOCK_TRANSFER', refId: transferId, refNumber: number, notes: 'Transfer in' });
    }
  });
}

// stock counts: one posted (with an adjustment document and journal), one under review, one cancelled
ext.stockTakeSession = []; ext.stockTakeLine = [];
const sessionDefs = [['POSTED', 'FULL'], ['REVIEW', 'PARTIAL'], ['CANCELLED', 'PARTIAL']];
sessionDefs.forEach(([status, scope], si) => {
  const w = stockWarehouses[si];
  const date = new Date(NOW.getTime() - (20 - si * 5) * 86400000);
  const n = nextSeq('STK');
  const sessionId = uuid(106);
  const picks = [];
  for (let a = 0; a < 200 && picks.length < 12; a += 1) {
    const item = pick(nonLot);
    const have = stock.get(key(w.id, item.id));
    if (!have || have.qty < 10 || picks.some((p) => p.item === item)) continue;
    picks.push({ item, have: { ...have } });
  }
  const lines = picks.map((p, i) => {
    const unitCost = Math.round(p.have.value / p.have.qty);
    const counted = status === 'CANCELLED' ? null : p.have.qty + (i % 3 === 0 ? -int(1, 3) : i % 3 === 1 ? int(1, 2) : 0);
    return { ...p, unitCost, counted, variance: counted === null ? 0 : counted - p.have.qty };
  });
  let docId = null;
  let entryId = null;
  if (status === 'POSTED') {
    docId = uuid(103);
    const dn = nextSeq('SD');
    let net = 0;
    ext.stockDocument.push({ id: docId, companyId, branchId: w.branchId, kind: 'COUNT', documentNumber: `ST-${pad(dn, 6)}`, documentDate: dayOf(date), fromBranchId: null, toBranchId: null, fromWarehouseId: w.id, toWarehouseId: null, status: 'POSTED', editVersion: 0, voucherKind: null, counterpartyName: null, reviewedAt: null, reviewedBy: null, approvedAt: iso(date), approvedBy: admin.id, reason: `Count adjustment STK-${pad(n, 6)}`, notes: null, idempotencyKey: `count:${sessionId}`, attachmentName: null, attachmentPath: null, stockTakeSessionId: sessionId, costCenterId: null, stockTransferLineId: null, journalEntryId: null, postedAt: iso(date), postedBy: admin.id, ...std(date) });
    ext.stockDocumentCreationRequest.push({ companyId, branchId: w.branchId, requestKey: `count:${sessionId}`, requestHash: sessionId.replace(/-/g, '') + '22222222', documentId: docId, createdAt: iso(date) });
    let ln = 0;
    for (const l of lines) {
      if (l.variance === 0) continue;
      ln += 1;
      const value = Math.abs(l.variance) * l.unitCost;
      net += (l.variance > 0 ? 1 : -1) * value;
      ext.stockDocumentLine.push({ id: uuid(105), documentId: docId, itemId: l.item.id, quantity: qty(Math.abs(l.variance)), unitCost: money(l.unitCost), totalCost: money(value), countedQuantity: qty(l.counted), notes: null, lineNumber: ln, unitName: null, unitFactor: null, unitQuantity: null, batchId: null, storageLocationId: null, toStorageLocationId: null });
      movement({ warehouse: w, item: l.item, date, direction: l.variance > 0 ? 'IN' : 'OUT', quantity: Math.abs(l.variance), unitCost: l.unitCost, refType: 'STOCK_COUNT', refId: docId, refNumber: `STK-${pad(n, 6)}`, notes: 'Count adjustment' });
    }
    if (net !== 0) {
      const e = journal(date, `Count adjustment STK-${pad(n, 6)}`, net > 0
        ? [{ account: ACC.inventory, debit: net, credit: 0 }, { account: acct(AC.variance), debit: 0, credit: net }]
        : [{ account: acct(AC.variance), debit: -net, credit: 0 }, { account: ACC.inventory, debit: 0, credit: -net }]);
      entryId = e.id;
      ext.stockDocument[ext.stockDocument.length - 1].journalEntryId = entryId;
    }
  }
  ext.stockTakeSession.push({ id: sessionId, companyId, branchId: w.branchId, warehouseId: w.id, code: `STK-${pad(n, 6)}`, scope, status, frozenAt: iso(date), notes: null, documentId: docId, journalEntryId: entryId, approvedAt: status === 'POSTED' ? iso(date) : null, approvedBy: status === 'POSTED' ? admin.id : null, postedAt: status === 'POSTED' ? iso(date) : null, postedBy: status === 'POSTED' ? admin.id : null, cancelledAt: status === 'CANCELLED' ? iso(date) : null, cancelledBy: status === 'CANCELLED' ? admin.id : null, createdAt: iso(date), updatedAt: iso(date), createRequestKey: `count-${sessionId}`, createRequestHash: sessionId.replace(/-/g, '') + '33333333' });
  lines.forEach((l, i) => ext.stockTakeLine.push({ id: uuid(107), sessionId, itemId: l.item.id, batchId: null, storageLocationId: locations.find((x) => x.warehouseId === w.id)?.id ?? null, systemQuantity: qty(l.have.qty), countedQuantity: l.counted === null ? null : qty(l.counted), unitCost: money(l.unitCost), varianceQuantity: qty(l.variance), varianceValue: money(l.variance * l.unitCost), countedAt: l.counted === null ? null : iso(date), countedBy: l.counted === null ? null : admin.id, notes: null }));
});

// purchase orders and their creation requests
ext.purchaseOrder = []; ext.purchaseOrderLine = []; ext.orderCreationRequest = [];
for (let o = 0; o < 8; o += 1) {
  const date = new Date(NOW.getTime() - (40 - o * 4) * 86400000);
  const supplier = pick(suppliers);
  const status = ['DRAFT', 'APPROVED', 'FULFILLED', 'FULFILLED'][o % 4];
  const orderId = uuid(108);
  const n = nextSeq('PO');
  let sub = 0;
  const count = int(2, 4);
  for (let l = 0; l < count; l += 1) {
    const item = pick(items);
    const q = int(12, 96);
    const total = q * item._cost;
    sub += total;
    ext.purchaseOrderLine.push({ id: uuid(109), orderId, lineNumber: l + 1, itemId: item.id, description: item.nameAr, quantity: qty(q), invoicedQuantity: status === 'FULFILLED' ? qty(q) : '0', unitPrice: money(item._cost), discountPercent: '0', taxRate: '14', lineTotal: money(total), notes: null, unitName: null, unitFactor: null, unitQuantity: null });
  }
  const tax = Math.round(sub * 0.14);
  ext.purchaseOrder.push({ id: orderId, companyId, branchId: branches[0].id, supplierId: supplier.id, orderNumber: `PO-${pad(n, 6)}`, orderDate: dayOf(date), expectedDate: dayOf(new Date(date.getTime() + 10 * 86400000)), status, currency: 'EGP', subTotal: money(sub), taxAmount: money(tax), totalAmount: money(sub + tax), notes: null, approvedAt: status === 'DRAFT' ? null : iso(date), approvedBy: status === 'DRAFT' ? null : admin.id, ...std(date) });
  ext.orderCreationRequest.push({ id: uuid(110), companyId, branchId: branches[0].id, kind: 'purchase', requestKey: uuid(111), requestHash: orderId.replace(/-/g, '') + '44444444', orderId, createdAt: iso(date) });
}

// quotations: terms, tables, lines and history
ext.quotationTermTemplate = [
  { id: uuid(112), companyId, title: 'الشروط العامة', body: '1- هذا العرض ساري لمدة سبعة أيام من تاريخه.\n2- الأسعار بالجنيه المصري وتشمل ضريبة القيمة المضافة.\n3- التسليم خلال عشرة أيام عمل من تاريخ التأكيد.', sortOrder: 0, isActive: true, createdAt: now, updatedAt: now, deletedAt: null },
  { id: uuid(112), companyId, title: 'شروط الدفع', body: 'دفعة مقدمة ٥٠٪ عند التأكيد والباقي عند التسليم.', sortOrder: 1, isActive: true, createdAt: now, updatedAt: now, deletedAt: null },
];
const quoteColumns = [
  { key: 'description', width: 4, labelAr: 'الوصف', labelEn: 'Description', numeric: false, visible: true },
  { key: 'unit', width: 1, labelAr: 'الوحدة', labelEn: 'Unit', numeric: false, visible: true },
  { key: 'quantity', width: 1, labelAr: 'الكمية', labelEn: 'Qty', numeric: true, visible: true },
  { key: 'unitPrice', width: 2, labelAr: 'سعر الوحدة', labelEn: 'Unit price', numeric: true, visible: true },
  { key: 'lineTotal', width: 2, labelAr: 'الإجمالي', labelEn: 'Total', numeric: true, visible: true },
];
ext.quotation = []; ext.quotationTable = []; ext.quotationLine = []; ext.quotationEvent = [];
const quoteStatuses = ['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CONVERTED'];
quoteStatuses.forEach((status, qi) => {
  const date = new Date(NOW.getTime() - (50 - qi * 7) * 86400000);
  const qid = uuid(113);
  const n = nextSeq('QT');
  const customer = pick(customers);
  let sub = 0;
  const tid = uuid(114);
  for (let l = 0; l < 3; l += 1) {
    const item = pick(items);
    const q = int(10, 80);
    const total = q * item._price;
    sub += total;
    ext.quotationLine.push({ id: uuid(115), tableId: tid, lineNumber: l + 1, itemId: item.id, description: item.nameAr, countryOfOrigin: 'مصر', unit: item.unit, quantity: qty(q), unitPrice: money(item._price), lineTotal: money(total), customValues: {} });
  }
  ext.quotationTable.push({ id: tid, quotationId: qid, title: 'الأصناف الأساسية', sortOrder: 1, columns: quoteColumns, discountType: null, discountPercent: '0', discountAmount: '0', subTotal: money(sub), discountTotal: '0', netTotal: money(sub) });
  const tax = Math.round(sub * 0.14);
  const at = (days) => iso(new Date(date.getTime() + days * 86400000));
  ext.quotation.push({ id: qid, companyId, branchId: branches[0].id, quotationNumber: `QT-${pad(n, 6)}`, quotationDate: dayOf(date), validUntil: dayOf(new Date(date.getTime() + 7 * 86400000)), customerId: customer.id, status, currency: 'EGP', version: 1, revisionOfId: null, notes: null, terms: ext.quotationTermTemplate[0].body, subject: 'عرض سعر مواد غذائية ومنظفات', columns: quoteColumns, discountType: null, discountPercent: '0', discountAmount: '0', taxRate: '14', taxAmount: money(tax), subTotal: money(sub), discountTotal: '0', totalAmount: money(sub + tax), design: {}, managerName: 'مدير المبيعات', responsibleName: 'مسؤول المبيعات', responsiblePhone: '01000000000', showTaxId: true, contentSnapshot: null, snapshotAt: null, convertedInvoiceId: null, convertedAt: null, issuedAt: status === 'DRAFT' ? null : at(0), sentAt: status === 'DRAFT' ? null : at(0), acceptedAt: ['ACCEPTED', 'CONVERTED'].includes(status) ? at(2) : null, rejectedAt: status === 'REJECTED' ? at(2) : null, expiredAt: status === 'EXPIRED' ? at(8) : null, ...std(date) });
  const ev = (type, from, to, d) => ext.quotationEvent.push({ id: uuid(116), quotationId: qid, type, fromStatus: from, toStatus: to, note: null, userId: admin.id, createdAt: at(d) });
  ev('CREATED', null, 'DRAFT', 0);
  if (status !== 'DRAFT') ev('SENT', 'DRAFT', 'SENT', 0);
  if (['ACCEPTED', 'CONVERTED'].includes(status)) ev('ACCEPTED', 'SENT', 'ACCEPTED', 2);
  if (status === 'REJECTED') ev('REJECTED', 'SENT', 'REJECTED', 2);
  if (status === 'EXPIRED') ev('EXPIRED', 'SENT', 'EXPIRED', 8);
});

// the raw tables that hold data in a real company
rawExt.quotation_design_templates = [
  { id: uuid(117), name: 'نموذج مختصر', design: { hideFooter: true, hideHeader: false }, isActive: true, companyId, createdAt: now, createdBy: admin.id, deletedAt: null, updatedAt: now, updatedBy: admin.id },
  { id: uuid(117), name: 'نموذج كامل', design: {}, isActive: true, companyId, createdAt: now, createdBy: admin.id, deletedAt: null, updatedAt: now, updatedBy: admin.id },
];
{
  const over = salesInvoices.filter((i) => centsOf(i.totalAmount) > 0).slice(0, 3);
  rawExt.sales_invoice_credit_approvals = over.map((inv) => ({ id: uuid(118), reason: 'عميل قديم وسداد منتظم', companyId, invoiceId: inv.id, approvedAt: inv.postedAt.replace('Z', ''), approvedBy: admin.id, customerId: inv.customerId, paidAmount: '0.0000', creditLimit: '30000.0000', totalAmount: `${inv.totalAmount}00`, invoiceUpdatedAt: inv.updatedAt.replace('Z', ''), projectedBalance: `${inv.totalAmount}00` }));
}

// notifications: raised from the data above, some read, some closed
ext.notification = [];
const notifDefs = [
  ['STOCK_BELOW_MINIMUM', 'WARNING', 2, 'Stock below minimum', 'مخزون أقل من الحد الأدنى', '/inventory/stock', 'inventory.stock.view'],
  ['STOCK_ABOVE_MAXIMUM', 'INFO', 1, 'Stock above maximum', 'مخزون أعلى من الحد الأقصى', '/inventory/stock', 'inventory.stock.view'],
  ['INVOICE_OVERDUE', 'WARNING', 2, 'Invoice overdue', 'فاتورة متأخرة السداد', '/sales/invoices', 'sales.invoice.view'],
  ['PAYABLE_DUE', 'INFO', 1, 'Supplier payment due', 'مستحق سداد لمورد', '/purchases/invoices', 'purchases.invoice.view'],
  ['STOCK_TRANSFER_REVIEW_REQUIRED', 'WARNING', 2, 'Transfer awaiting review', 'طلب تحويل بانتظار المراجعة', '/inventory/stock-transfers', 'inventory.transfer.review'],
  ['STOCK_TRANSFER_RECEIPT_REQUIRED', 'WARNING', 2, 'Transfer awaiting receipt', 'تحويل بانتظار الاستلام', '/inventory/stock-transfers', 'inventory.transfer.receive'],
  ['ADMIN_ALERT', 'CRITICAL', 3, 'Backup is older than expected', 'النسخة الاحتياطية أقدم من المتوقع', '/data', null],
];
for (let i = 0; i < 240; i += 1) {
  const d = notifDefs[i % notifDefs.length];
  const date = new Date(NOW.getTime() - int(0, 60) * 86400000 - int(0, 80000) * 1000);
  const ref = d[0].startsWith('STOCK_TRANSFER') && ext.stockTransfer.length ? pick(ext.stockTransfer) : null;
  const w = pick(stockWarehouses);
  const closed = i % 3 !== 0;
  ext.notification.push({ id: uuid(119), companyId, branchId: w.branchId, warehouseId: w.id, type: d[0], severity: d[1], severityRank: d[2], status: closed ? 'CLOSED' : 'OPEN', audienceRoles: [], lastRaisedAt: iso(date), raisedCount: 1, titleEn: d[3], titleAr: d[4], bodyEn: `${d[3]}: ${w.nameEn}.`, bodyAr: `${d[4]}: ${w.nameAr}.`, entityType: ref ? 'StockTransfer' : null, entityId: ref ? ref.id : null, entityRef: ref ? ref.documentNumber : null, actionPath: d[5], permission: d[6], recipientUserId: null, dedupeKey: `${d[0]}:${i}`, dueAt: null, createdAt: iso(date), readAt: i % 2 === 0 ? iso(new Date(date.getTime() + 600000)) : null, archivedAt: null });
}

// audit trail for what was created above
ext.auditLog = [];
const auditSources = [
  ...ext.stockTransfer.map((x) => ['stock_transfer.create', 'stock_transfers', x.id, x.createdAt]),
  ...ext.quotation.map((x) => ['quotation.create', 'quotations', x.id, x.createdAt]),
  ...ext.purchaseOrder.map((x) => ['purchase_order.create', 'purchase_orders', x.id, x.createdAt]),
  ...ext.stockTakeSession.map((x) => ['stock_take.create', 'stock_take_sessions', x.id, x.createdAt]),
  ...salesInvoices.slice(0, 120).map((x) => ['sales_invoice.post', 'sales_invoices', x.id, x.postedAt]),
  ...purchaseInvoices.slice(0, 60).map((x) => ['purchase_invoice.post', 'purchase_invoices', x.id, x.postedAt]),
];
for (const [action, entity, entityId, createdAt] of auditSources) {
  ext.auditLog.push({ id: uuid(120), companyId, userId: admin.id, action, entity, entityId, beforeJson: {}, afterJson: { status: 'POSTED' }, ipAddress: null, userAgent: null, createdAt });
}

// a profile picture (1x1 image) for the administrator
ext.userProfilePhoto = [{ userId: admin.id, companyId, data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', mime: 'image/png', updatedAt: now }];

// ------------------------------------------------- the program's full role catalogue
// tools/role-catalogue.snapshot.json is the list from backend/prisma/role-catalogue.ts (every
// seeded role with its permission codes), so the demo company offers the same roles a real
// company has. Users that held the three old demo roles move to the matching catalogue role.
{
  const snap = JSON.parse(readFileSync(join(root, 'tools', 'role-catalogue.snapshot.json'), 'utf8'));
  const permissionIds = new Map();
  for (const r of T.rolePermission) permissionIds.set(r.permissionCode, r.permissionId);
  let n = 0;
  for (const code of snap.codes) if (!permissionIds.has(code)) permissionIds.set(code, `00000000-0000-4000-8000-${pad(0xb000 + n++, 12)}`);
  const oldByCode = Object.fromEntries(T.role.map((r) => [r.code, r.id]));
  const moved = { ADMIN: 'ADMIN', ACCOUNTANT: 'ACCOUNTANT', SALES: 'SALES_MANAGER' };
  const roles = [];
  const rolePermissions = [];
  const idByCode = {};
  snap.roles.forEach((def, i) => {
    const id = `00000000-0000-4000-8000-${pad(0xc000 + i, 12)}`;
    idByCode[def.code] = id;
    roles.push({
      id, companyId, code: def.code, nameEn: def.nameEn, nameAr: def.nameAr, isSystem: true, descriptionEn: def.descriptionEn,
      descriptionAr: def.descriptionAr, category: def.category, isActive: true, createdAt: '2026-10-12T19:22:54.577Z',
      updatedAt: '2026-10-12T19:22:54.577Z', deletedAt: null,
    });
    for (const code of def.permissions) rolePermissions.push({ roleId: id, permissionId: permissionIds.get(code), permissionCode: code });
  });
  const remap = {};
  for (const [oldCode, newCode] of Object.entries(moved)) remap[oldByCode[oldCode]] = idByCode[newCode];
  T.userRole = T.userRole.map((ur) => ({ ...ur, roleId: remap[ur.roleId] ?? ur.roleId }));
  T.role = roles;
  T.rolePermission = rolePermissions;
}

// ------------------------------------------------- settings and small modules
ext.notificationSetting = ['LOW_STOCK', 'NEAR_EXPIRY', 'TRANSFER_PENDING', 'COUNT_DIFFERENCE'].map((type, i) => ({
  id: uuid(130), companyId, type, isEnabled: true, severity: i === 0 ? 'WARNING' : null, roles: null, warehouseIds: null,
  expiryDays: type === 'NEAR_EXPIRY' ? [30, 60, 90] : null, repeatAfterHours: 24, updatedAt: now, updatedBy: admin.id,
}));
ext.printPriceSetting = ['SALES_INVOICE', 'PURCHASE_INVOICE', 'STOCK_TRANSFER', 'QUOTATION'].map((documentType) => ({
  id: uuid(131), companyId, documentType, showSalePrice: true, showCost: documentType === 'STOCK_TRANSFER', showPurchasePrice: documentType !== 'QUOTATION',
  updatedAt: now, updatedBy: admin.id,
}));
ext.userWarehouseAccess = [];
for (const u of T.user) {
  for (const w of warehouses) {
    const full = u.username === 'admin';
    ext.userWarehouseAccess.push({
      id: uuid(132), companyId, userId: u.id, warehouseId: w.id, canView: true, canReceive: full, canIssue: full, canTransfer: full,
      canCount: full, canApprove: full, canSeeCost: full, createdAt: now, createdBy: admin.id, updatedAt: now, updatedBy: admin.id,
    });
  }
}
ext.priceListItem = [];
for (const pl of T.priceList) {
  items.slice(0, Math.min(items.length, 200)).forEach((it, i) => {
    const base = Number(it.salePrice ?? it.price ?? 0) || 100;
    ext.priceListItem.push({
      id: uuid(133), priceListId: pl.id, itemId: it.id, unit: '', minQuantity: '0.0000', price: (base * (1 + (i % 5) / 100)).toFixed(4),
      discountPercent: '0.0000', createdAt: now, updatedAt: now,
    });
  });
}
ext.budget = [];
for (const cc of T.costCenter) {
  ext.budget.push({
    id: uuid(134), companyId, costCenterId: cc.id, accountId: acct(EIGHT ? '05010101' : '5101'), periodStart: '2026-01-01T00:00:00.000Z', periodEnd: '2026-12-31T00:00:00.000Z',
    amount: '500000.0000', currency: 'EGP', notes: 'Synthetic yearly budget', isActive: true, createdAt: now, updatedAt: now, createdBy: admin.id, updatedBy: admin.id, deletedAt: null,
  });
}

// ---------------------------------------- cash transfers, sales orders, fixed assets
const SEQ = { TR: 0, SO: 0, FA: 0, DEP: 0 };
ext.cashTransfer = [];
for (let i = 0; i < 6; i++) {
  const date = new Date(openingDate.getTime() + (20 + i * 35) * 86400000);
  if (date > endDate) break;
  const from = cashAccounts[0], to = cashAccounts[1 + (i % 2)];
  const amount = 500000 + i * 150000; // cents
  const entry = journal(date, `Cash transfer TR-${pad(i + 1, 6)}`, [
    { account: glOf(to), debit: amount, credit: 0 },
    { account: glOf(from), debit: 0, credit: amount },
  ]);
  SEQ.TR += 1;
  ext.cashTransfer.push({
    id: uuid(135), companyId, branchId: branches[0].id, transferNumber: `TR-${pad(i + 1, 6)}`, transferDate: dayOf(date),
    fromCashAccountId: from.id, toCashAccountId: to.id, amount: money(amount), currency: 'EGP', description: 'تحويل من الخزينة إلى البنك',
    status: 'POSTED', journalEntryId: entry.id, postedAt: iso(date), postedBy: admin.id, createdAt: iso(date), updatedAt: iso(date), createdBy: admin.id, deletedAt: null,
  });
}
ext.salesOrder = []; ext.salesOrderLine = [];
for (let i = 0; i < 6; i++) {
  const date = new Date(openingDate.getTime() + (30 + i * 28) * 86400000);
  if (date > endDate) break;
  const customer = customers[i * 7 % customers.length];
  const status = ['DRAFT', 'APPROVED', 'APPROVED', 'APPROVED', 'DRAFT', 'APPROVED'][i];
  const orderId = uuid(136);
  let sub = 0, tax = 0;
  const lines = [0, 1, 2].map((k) => {
    const it = items[(i * 13 + k * 5) % items.length];
    const q = int(2, 12), price = centsOf(it.salePrice);
    const net = q * price, t = Math.round(net * 0.14);
    sub += net; tax += t;
    return { it, q, price, net };
  });
  SEQ.SO += 1;
  ext.salesOrder.push({
    id: orderId, companyId, branchId: branches[0].id, customerId: customer.id, orderNumber: `SO-${pad(i + 1, 6)}`, orderDate: dayOf(date),
    deliveryDate: dayOf(new Date(date.getTime() + 7 * 86400000)), status, currency: 'EGP', subTotal: money(sub), taxAmount: money(tax),
    totalAmount: money(sub + tax), notes: 'أمر بيع تجريبي', approvedAt: status === 'APPROVED' ? iso(date) : null, approvedBy: status === 'APPROVED' ? admin.id : null,
    createdAt: iso(date), updatedAt: iso(date), createdBy: admin.id, updatedBy: admin.id, deletedAt: null,
  });
  lines.forEach((l, k) => ext.salesOrderLine.push({
    id: uuid(137), orderId, lineNumber: k + 1, itemId: l.it.id, description: l.it.nameAr ?? l.it.nameEn, quantity: qty(l.q), invoicedQuantity: '0.0000',
    unitPrice: money(l.price), discountPercent: '0.0000', taxRate: '14.0000', lineTotal: money(l.net), notes: null, unitName: null, unitFactor: null, unitQuantity: null,
  }));
}
ext.fixedAsset = []; ext.depreciationRun = []; ext.assetDepreciation = [];
{
  const A_ASSET = acct(EIGHT ? '01020101' : '1201'), A_ACC = acct(EIGHT ? '01020201' : '1203'), A_EXP = acct(EIGHT ? '05020104' : '5105');
  const defs = [['FA-000001', 'Delivery van', 'سيارة توصيل', 'Vehicles', 48000000, 6000000, 60], ['FA-000002', 'Shelving units', 'أرفف تخزين', 'Furniture', 12000000, 0, 120],
    ['FA-000003', 'Barcode printer', 'طابعة باركود', 'Equipment', 3600000, 300000, 36]];
  const acquired = new Date(openingDate.getTime() + 15 * 86400000);
  const assets = defs.map(([code, en, ar, category, cost, salvage, life]) => {
    const entry = journal(acquired, `Acquisition ${code}`, [
      { account: A_ASSET, debit: cost, credit: 0 }, { account: ACC.capital, debit: 0, credit: cost },
    ]);
    SEQ.FA += 1;
    const row = {
      id: uuid(138), companyId, branchId: branches[0].id, code, nameEn: en, nameAr: ar, description: null, category, purchaseDate: dayOf(acquired), inServiceDate: dayOf(acquired),
      supplierId: null, purchaseInvoiceId: null, purchaseInvoiceLineId: null, purchaseQuantity: null, cost: money(cost), salvageValue: money(salvage), usefulLifeMonths: life,
      method: 'STRAIGHT_LINE', assetAccountId: A_ASSET, accumulatedAccountId: A_ACC, expenseAccountId: A_EXP, costCenterId: null, location: 'المخزن الرئيسي', status: 'ACTIVE',
      acquisitionJournalEntryId: entry.id, disposalDate: null, disposalProceeds: null, disposalJournalEntryId: null,
      createdAt: iso(acquired), updatedAt: iso(acquired), createdBy: admin.id, updatedBy: admin.id, deletedAt: null,
    };
    ext.fixedAsset.push(row);
    return { row, monthly: Math.floor((cost - salvage) / life), acc: 0 };
  });
  for (let m = 0; m < 3; m++) {
    const runDate = new Date(Date.UTC(2026, m + 1, 0));
    if (runDate > endDate) break;
    const periodKey = `${runDate.getUTCFullYear()}-${pad(runDate.getUTCMonth() + 1, 2)}`;
    const total = assets.reduce((t, a) => t + a.monthly, 0);
    const runEntry = journal(runDate, `Depreciation ${periodKey}`, [
      { account: A_EXP, debit: total, credit: 0 }, { account: A_ACC, debit: 0, credit: total },
    ]);
    SEQ.DEP += 1;
    const runId = uuid(139);
    ext.depreciationRun.push({
      id: runId, companyId, branchId: branches[0].id, runNumber: `DEP-${pad(m + 1, 6)}`, periodKey, runDate: dayOf(runDate), totalAmount: money(total),
      journalEntryId: runEntry.id, reversedAt: null, reversalEntryId: null, createdAt: iso(runDate), createdBy: admin.id,
    });
    for (const a of assets) {
      a.acc += a.monthly;
      ext.assetDepreciation.push({ id: uuid(140), companyId, runId, assetId: a.row.id, periodKey, amount: money(a.monthly), accumulatedAfter: money(a.acc), journalEntryId: runEntry.id, createdAt: iso(runDate) });
    }
  }
}
ext.quotationColumnTemplate = [{
  id: uuid(141), companyId, name: 'الأعمدة الافتراضية', columns: ['description', 'quantity', 'unit', 'unitPrice', 'total'], isDefault: true, isActive: true,
  createdAt: now, updatedAt: now, createdBy: admin.id, updatedBy: admin.id, deletedAt: null,
}];

// ------------------------------------------------ raw tables: currencies, reps, withholding, cheques
rawExt.currencies = [['EGP', 'جنيه مصري', 'Egyptian pound', 'ج.م'], ['USD', 'دولار أمريكي', 'US dollar', '$'], ['EUR', 'يورو', 'Euro', '€']].map(([code, nameAr, nameEn, symbol]) => ({
  id: uuid(142), companyId, code, nameAr, nameEn, symbol, isActive: true, createdBy: admin.id, createdAt: now, updatedAt: now,
}));
rawExt.exchange_rates = [];
for (const [code, base] of [['USD', 49.5], ['EUR', 53.2]]) {
  for (let m = 0; m < 4; m++) {
    const d = new Date(Date.UTC(2026, 7 + m, 1));
    if (d > endDate) break;
    rawExt.exchange_rates.push({ id: uuid(143), companyId, currencyCode: code, rateDate: dayOf(d), rate: (base + m * 0.35).toFixed(8), note: 'سعر تجريبي', createdBy: admin.id, createdAt: iso(d) });
  }
}
rawExt.sales_reps = [['Mahmoud Adel', 'محمود عادل', '1.5'], ['Hany Samir', 'هاني سمير', '2.0'], ['Mona Fathy', 'منى فتحي', '1.0']].map(([nameEn, nameAr, ratePercent]) => ({
  id: uuid(144), companyId, nameEn, nameAr, ratePercent, active: true, createdAt: now, updatedAt: now,
}));
rawExt.withholding_rates = [
  { id: uuid(145), companyId, code: 'WHT-PAY-1', nameAr: 'خصم من المنبع على الموردين 1%', nameEn: 'Withholding on suppliers 1%', direction: 'PAYABLE', ratePercent: '1.0000', accountId: acct(AC.ap === '02010101' ? '02010201' : '2101'), isActive: true, createdBy: admin.id, createdAt: now, updatedAt: now },
  { id: uuid(145), companyId, code: 'WHT-REC-1', nameAr: 'خصم من المنبع على العملاء 1%', nameEn: 'Withholding on customers 1%', direction: 'RECEIVABLE', ratePercent: '1.0000', accountId: ACC.vatIn, isActive: true, createdBy: admin.id, createdAt: now, updatedAt: now },
];
rawExt.cheques = []; rawExt.cheque_events = [];
{
  const banks = ['البنك الأهلي المصري', 'بنك مصر', 'البنك التجاري الدولي'];
  const statuses = ['HELD', 'HELD', 'DEPOSITED', 'HELD', 'BOUNCED', 'HELD', 'CANCELLED', 'HELD', 'HELD', 'DEPOSITED', 'HELD', 'HELD'];
  statuses.forEach((status, i) => {
    const received = i < 8;
    const issue = new Date(openingDate.getTime() + (40 + i * 17) * 86400000);
    const due = new Date(issue.getTime() + 30 * 86400000);
    const id = uuid(146);
    const customer = customers[(i * 11) % customers.length], supplier = suppliers[(i * 5) % suppliers.length];
    rawExt.cheques.push({
      id, companyId, branchId: branches[0].id, direction: received ? 'RECEIVED' : 'ISSUED', chequeNumber: `CHQ-${pad(100200 + i, 6)}`, bankName: banks[i % 3],
      partyName: received ? (customer.nameAr ?? customer.nameEn) : (supplier.nameAr ?? supplier.nameEn), customerId: received ? customer.id : null, supplierId: received ? null : supplier.id,
      cashAccountId: cashAccounts[1].id, amount: money(1500000 + i * 250000), currency: 'EGP', issueDate: dayOf(issue), dueDate: dayOf(due), status, allocations: null, voucherId: null,
      notes: null, createdBy: admin.id, createdAt: iso(issue), updatedAt: iso(issue),
    });
    rawExt.cheque_events.push({ id: uuid(147), chequeId: id, action: 'REGISTER', fromStatus: null, toStatus: 'HELD', note: null, voucherId: null, userId: admin.id, at: iso(issue) });
    if (status !== 'HELD') {
      const action = { DEPOSITED: 'DEPOSIT', BOUNCED: 'BOUNCE', CANCELLED: 'CANCEL' }[status];
      const from = status === 'BOUNCED' ? 'DEPOSITED' : 'HELD';
      if (status === 'BOUNCED') rawExt.cheque_events.push({ id: uuid(147), chequeId: id, action: 'DEPOSIT', fromStatus: 'HELD', toStatus: 'DEPOSITED', note: null, voucherId: null, userId: admin.id, at: iso(due) });
      rawExt.cheque_events.push({ id: uuid(147), chequeId: id, action, fromStatus: from, toStatus: status, note: null, voucherId: null, userId: admin.id, at: iso(new Date(due.getTime() + 86400000)) });
    }
  });
}

// ------------------------------------------------ HR: employees, salary structures, attendance
// Payroll rates below are SYNTHETIC placeholders and are left unconfirmed (confirmedAt null),
// so the program asks the owner to enter and confirm the real rates before any payroll run.
rawExt.hr_employees = []; rawExt.hr_salary_structures = []; rawExt.hr_salary_structure_items = []; rawExt.hr_attendance_summaries = [];
rawExt.payroll_settings = [{
  id: uuid(148), companyId, effectiveFrom: '2026-01-01', siEmployeeRate: '11.0000', siEmployerRate: '18.7500', siCeiling: '16700.0000',
  taxBrackets: [{ from: 0, to: 40000, ratePercent: 0 }, { from: 40000, to: 55000, ratePercent: 10 }, { from: 55000, to: null, ratePercent: 15 }], personalExemption: '20000.0000',
  overtimeFactor: '1.50', monthDivisor: 30, confirmedBy: null, confirmedAt: null, createdBy: admin.id, createdAt: now,
}];
[['Ahmed Samy', 'أحمد سامي', 'أمين مخزن', 9000], ['Khaled Nabil', 'خالد نبيل', 'عامل مخزن', 6500], ['Sara Hassan', 'سارة حسن', 'محاسبة', 12000],
 ['Omar Fouad', 'عمر فؤاد', 'مندوب مبيعات', 8000], ['Nadia Ibrahim', 'نادية إبراهيم', 'مسؤول مشتريات', 11000], ['Yasser Gamal', 'ياسر جمال', 'سائق', 7000]].forEach(([nameEn, nameAr, jobTitle, basic], i) => {
  const id = uuid(149);
  rawExt.hr_employees.push({
    id, companyId, code: `EMP-${pad(i + 1, 4)}`, nameAr, nameEn, nationalId: null, siNumber: null, hireDate: '2025-03-01', leaveDate: null, status: 'ACTIVE',
    branchId: branches[i % branches.length].id, costCenterId: null, jobTitle, bankAccount: null, createdBy: admin.id, createdAt: now, updatedAt: now,
  });
  const structureId = uuid(150);
  rawExt.hr_salary_structures.push({ id: structureId, companyId, employeeId: id, effectiveFrom: '2026-01-01', basic: basic.toFixed(4), coveredBySI: true, coveredByTax: true, createdBy: admin.id, createdAt: now });
  rawExt.hr_salary_structure_items.push({ id: uuid(151), structureId, kind: 'ALLOWANCE', nameAr: 'بدل انتقال', amount: '500.0000', subjectToSI: false, subjectToTax: true });
  if (i % 2 === 0) rawExt.hr_salary_structure_items.push({ id: uuid(151), structureId, kind: 'DEDUCTION', nameAr: 'تأمين طبي', amount: '150.0000', subjectToSI: false, subjectToTax: false });
  for (const month of ['2026-01', '2026-02', '2026-03']) {
    rawExt.hr_attendance_summaries.push({ id: uuid(152), companyId, employeeId: id, month, workingDays: '26.00', absenceDays: String(i % 3), overtimeHours: String(i * 2), penaltyAmount: '0.0000', createdBy: admin.id, updatedAt: now });
  }
});

// ---------------------------- contracts, installments, serial numbers, bank reconciliation
rawExt.contracts = []; rawExt.contract_variations = []; rawExt.contract_claims = []; rawExt.contract_retention_releases = [];
[['CTR-0001', 'عقد توريد وتركيب أرفف لمخزن العميل', 800000, 100000, 5], ['CTR-0002', 'عقد صيانة سنوي لمعدات التخزين', 240000, 0, 0], ['CTR-0003', 'عقد تجهيز مخزن جديد', 1500000, 300000, 10]].forEach(([code, titleAr, value, advance, retention], i) => {
  const id = uuid(153);
  const start = dayOf(new Date(openingDate.getTime() + (20 + i * 25) * 86400000));
  rawExt.contracts.push({
    id, companyId, code, titleAr, customerId: customers[(i * 17) % customers.length].id, serviceItemId: items[0].id, costCenterId: null, contractValue: value.toFixed(4), advanceAmount: advance.toFixed(4),
    retentionPercent: retention.toFixed(4), taxRatePercent: '14.0000', startDate: start, status: 'OPEN', createdBy: admin.id, createdAt: now,
  });
  rawExt.contract_variations.push({ id: uuid(154), contractId: id, variationDate: start, amount: (value * 0.05).toFixed(4), note: 'أعمال إضافية', createdBy: admin.id, createdAt: now });
  if (i !== 1) {
    const work = value * 0.3;
    rawExt.contract_claims.push({
      id: uuid(155), contractId: id, claimNo: 1, claimDate: start, cumulativeWork: work.toFixed(4), previousWork: '0.0000', periodWork: work.toFixed(4),
      advanceRecovery: (advance * 0.3).toFixed(4), retention: (work * retention / 100).toFixed(4), status: 'APPROVED', note: 'المستخلص الأول', salesInvoiceId: null,
      preparedBy: admin.id, approvedBy: admin.id, approvedAt: now, createdAt: now,
    });
  }
  if (i === 2) rawExt.contract_retention_releases.push({ id: uuid(156), contractId: id, releaseDate: start, amount: '1000.0000', note: 'الإفراج الجزئي عن الضمان', createdBy: admin.id, createdAt: now });
});
rawExt.installment_plans = []; rawExt.installments = [];
salesInvoices.filter((inv) => inv.paidAmount === '0').slice(5, 8).forEach((inv, i) => {
  const planId = uuid(157);
  const total = centsOf(inv.totalAmount), down = Math.floor(total / 5), count = 4;
  const first = new Date(new Date(inv.invoiceDate).getTime() + 30 * 86400000);
  rawExt.installment_plans.push({ id: planId, companyId, salesInvoiceId: inv.id, downPayment: money(down), installmentCount: count, intervalMonths: 1, firstDue: dayOf(first), createdBy: admin.id, createdAt: now, updatedAt: now });
  const rest = total - down, each = Math.floor(rest / count);
  rawExt.installments.push({ id: uuid(158), planId, no: 1, dueDate: inv.invoiceDate, amount: money(down), isDownPayment: true });
  for (let k = 0; k < count; k++) {
    const due = new Date(first.getTime()); due.setUTCMonth(due.getUTCMonth() + k);
    rawExt.installments.push({ id: uuid(158), planId, no: k + 2, dueDate: dayOf(due), amount: money(k === count - 1 ? rest - each * (count - 1) : each), isDownPayment: false });
  }
});
rawExt.serial_units = []; rawExt.serial_events = [];
{
  const sold = salesInvoices.slice(0, 4);
  for (let k = 0; k < 24; k++) {
    const item = items[k % 2], wh = stockWarehouses[0], id = uuid(159);
    const isSold = k < 4;
    const inv = isSold ? sold[k] : null;
    rawExt.serial_units.push({
      id, companyId, itemId: item.id, serialNumber: `SN-${pad(100000 + k, 7)}`, warehouseId: isSold ? null : wh.id, status: isSold ? 'SOLD' : 'IN_STOCK', warrantyMonths: 12,
      salesInvoiceId: inv ? inv.id : null, customerId: inv ? inv.customerId : null, soldOn: inv ? inv.invoiceDate : null, warrantyEndsOn: inv ? dayOf(new Date(new Date(inv.invoiceDate).getTime() + 365 * 86400000)) : null,
      reference: null, createdBy: admin.id, createdAt: now, updatedAt: now,
    });
    rawExt.serial_events.push({ id: uuid(160), serialId: id, action: 'RECEIVE', fromStatus: null, toStatus: 'IN_STOCK', salesInvoiceId: null, note: null, userId: admin.id, at: now });
    if (isSold) rawExt.serial_events.push({ id: uuid(160), serialId: id, action: 'SELL', fromStatus: 'IN_STOCK', toStatus: 'SOLD', salesInvoiceId: inv.id, note: null, userId: admin.id, at: now });
  }
}
ext.bankReconciliation = [{
  id: uuid(161), companyId, cashAccountId: cashAccounts[1].id, statementDate: dayOf(new Date(openingDate.getTime() + 60 * 86400000)), periodFrom: dayOf(new Date(openingDate.getTime() + 30 * 86400000)),
  periodTo: dayOf(new Date(openingDate.getTime() + 60 * 86400000)), statementBalance: '0.0000', bookBalance: '0.0000', difference: '0.0000', status: 'DRAFT', notes: 'مسودة تسوية تجريبية', createdAt: now, createdBy: admin.id,
}];

// ------------------------------------------------ sales and purchase returns (credit notes), posted
// Each return gives back (or sends back) part of one line at the cost the line left or entered at.
const returnsInfo = { sales: [], purchase: [], salesSeq: 0, purchaseSeq: 0 };
if (EIGHT) {
  const A_RET = acct('04010102');
  const retDate = (inv, days) => cap(new Date(new Date(inv.invoiceDate).getTime() + days * 86400000));
  const salesOriginals = [...salesInvoices.filter((i) => i.paidAmount === '0').slice(20, 22), ...salesInvoices.filter((i) => i.paidAmount === '0').slice(60, 66)];
  for (const inv of salesOriginals) {
    const line = salesInvoiceLines.find((l) => l.invoiceId === inv.id);
    const out = movements.find((m) => m.referenceId === inv.id && m.itemId === line.itemId && m.direction === 'OUT');
    if (!line || !out) continue;
    const item = items.find((x) => x.id === line.itemId), warehouse = warehouseById[out.warehouseId];
    const q = Math.max(1, Math.floor(Number(line.quantity) / 2));
    if (q > Number(line.quantity)) continue;
    const d = retDate(inv, 4), crId = uuid(81);
    returnsInfo.salesSeq += 1;
    const number = `SRET-2026-${pad(returnsInfo.salesSeq, 4)}`;
    const sub = q * centsOf(line.unitPrice), tax = Math.round(sub * 0.14), unit = Number(out.unitCost) * 100;
    const cost = Math.round(q * unit);
    const entry = journal(d, `Sales return ${number}`, [
      { account: A_RET, debit: sub, credit: 0 }, { account: ACC.vatOut, debit: tax, credit: 0 }, { account: ACC.ar, debit: 0, credit: sub + tax },
      { account: ACC.inventory, debit: cost, credit: 0 }, { account: ACC.cogs, debit: 0, credit: cost },
    ]);
    const je = journalEntries.find((x) => x.id === entry.id); je.sourceType = 'SALES_RETURN'; je.sourceId = crId; je.sourceNumber = number;
    const batch = out.batchId ? batches.find((b) => b.id === out.batchId) : null;
    movement({ warehouse, item, date: d, direction: 'IN', quantity: q, unitCost: unit, refType: 'SALES_RETURN', refId: crId, refNumber: number, batch, notes: `Return of ${inv.invoiceNumber}` });
    salesInvoices.push({ ...inv, id: crId, invoiceNumber: number, invoiceDate: dayOf(d), dueDate: null, documentType: 'CREDIT_NOTE', originalInvoiceId: inv.id, returnReason: 'مرتجع جزئي بسبب عدم المطابقة', subTotal: money(sub), taxAmount: money(tax), totalAmount: money(sub + tax),
      paidAmount: '0', costOfGoods: money(cost), journalEntryId: entry.id, postedAt: iso(d), createdAt: iso(d), updatedAt: iso(d) });
    const lineId = uuid(82);
    salesInvoiceLines.push({ id: lineId, invoiceId: crId, lineNumber: 1, itemId: line.itemId, description: line.description, quantity: qty(q), unitPrice: line.unitPrice, taxRate: '14', taxAmount: money(tax), lineTotal: money(sub), unitCost: line.unitCost, costTotal: money(cost), originalLineId: line.id });
    line.returnedQuantity = qty(q); line.returnedSubTotal = money(sub); line.returnedCostTotal = money(cost); line.returnedTaxTotal = money(tax);
    returnsInfo.sales.push({ id: crId, originalId: inv.id, total: sub + tax, date: d });
  }
  const purchaseOriginals = [...purchaseInvoices.filter((i) => i.paidAmount === '0').slice(10, 12), ...purchaseInvoices.filter((i) => i.paidAmount === '0').slice(30, 34)];
  for (const inv of purchaseOriginals) {
    const line = purchaseInvoiceLines.find((l) => l.invoiceId === inv.id && !items.find((x) => x.id === l.itemId)._lot);
    if (!line) continue;
    const inMove = movements.find((m) => m.referenceId === inv.id && m.itemId === line.itemId && m.direction === 'IN');
    const item = items.find((x) => x.id === line.itemId), warehouse = warehouseById[inMove.warehouseId];
    const have = stock.get(key(warehouse.id, item.id));
    const q = Math.min(Math.max(1, Math.floor(Number(line.quantity) / 4)), Math.floor(have.qty));
    if (q < 1) continue;
    const d = retDate(inv, 6), crId = uuid(71);
    returnsInfo.purchaseSeq += 1;
    const number = `PRET-2026-${pad(returnsInfo.purchaseSeq, 4)}`;
    const unit = Number(inMove.unitCost) * 100, sub = Math.round(q * unit), tax = Math.round(sub * 0.14);
    const entry = journal(d, `Purchase return ${number}`, [
      { account: ACC.ap, debit: sub + tax, credit: 0 }, { account: ACC.inventory, debit: 0, credit: sub }, { account: ACC.vatIn, debit: 0, credit: tax },
    ]);
    const je = journalEntries.find((x) => x.id === entry.id); je.sourceType = 'PURCHASE_RETURN'; je.sourceId = crId; je.sourceNumber = number;
    movement({ warehouse, item, date: d, direction: 'OUT', quantity: q, unitCost: unit, refType: 'PURCHASE_RETURN', refId: crId, refNumber: number, batch: null, notes: `Return of ${inv.invoiceNumber}` });
    purchaseInvoices.push({ ...inv, id: crId, invoiceNumber: number, invoiceDate: dayOf(d), dueDate: null, supplierReference: null, documentType: 'CREDIT_NOTE', originalInvoiceId: inv.id, returnReason: 'مرتجع للمورد: عدم مطابقة المواصفات', subTotal: money(sub), taxAmount: money(tax), totalAmount: money(sub + tax),
      paidAmount: '0', journalEntryId: entry.id, postedAt: iso(d), createdAt: iso(d), updatedAt: iso(d) });
    purchaseInvoiceLines.push({ id: uuid(72), invoiceId: crId, lineNumber: 1, itemId: line.itemId, description: line.description, quantity: qty(q), unitPrice: line.unitPrice, taxRate: '14', taxAmount: money(tax), lineTotal: money(sub), originalLineId: line.id });
    line.returnedQuantity = qty(q); line.returnedSubTotal = money(sub); line.returnedCostTotal = money(sub); line.returnedTaxTotal = money(tax);
    returnsInfo.purchase.push({ id: crId, originalId: inv.id, total: sub + tax, date: d });
  }
}

// -------------------------------------------------------------- balances
const stockBalances = new Map();
const warehouseStockBalances = [];
for (const [k, s] of stock) {
  if (s.qty < 0 || s.value < 0) throw new Error(`negative stock ${k}`);
  const [warehouseId, itemId] = k.split('|');
  const warehouse = warehouseById[warehouseId];
  warehouseStockBalances.push({
    companyId, branchId: warehouse.branchId, warehouseId, itemId, quantity: qty(s.qty), value: money(s.value), updatedAt: now,
  });
  const bk = `${warehouse.branchId}|${itemId}`;
  const b = stockBalances.get(bk) ?? { companyId, branchId: warehouse.branchId, itemId, qty: 0, value: 0 };
  b.qty += s.qty;
  b.value += s.value;
  stockBalances.set(bk, b);
}
const stockBalanceRows = [...stockBalances.values()].map((b) => ({
  companyId, branchId: b.branchId, itemId: b.itemId, quantity: qty(b.qty), value: money(b.value), updatedAt: now,
}));
for (const batch of batches) {
  if (batch.remainingQuantity < 0) throw new Error('negative lot');
  if (batch.remainingQuantity === 0) batch.status = 'CLOSED';
  batch.remainingQuantity = qty(batch.remainingQuantity);
}
const stockValue = [...stock.values()].reduce((s, v) => s + v.value, 0);
const inventoryNet = journalLines
  .filter((l) => l.accountId === ACC.inventory)
  .reduce((s, l) => s + Math.round(Number(l.debit) * 100) - Math.round(Number(l.credit) * 100), 0);
if (inventoryNet !== stockValue) throw new Error(`inventory account ${inventoryNet} differs from stock value ${stockValue}`);

for (const item of items) { delete item._cost; delete item._lot; delete item._price; }


// ------------------------------------------------ payroll runs, loans, end of service, commissions
// Needs the eight-digit chart (the extra accounts above). Payroll settings become CONFIRMED here
// because a posted run must rest on confirmed settings; the rates are synthetic.
rawExt.payroll_accounts = []; rawExt.payroll_runs = []; rawExt.payroll_run_lines = []; rawExt.hr_employee_loans = []; rawExt.hr_loan_deductions = [];
rawExt.hr_eos_settings = []; rawExt.hr_eos_accruals = []; rawExt.hr_eos_accrual_lines = []; rawExt.hr_eos_payouts = [];
rawExt.commission_entries = []; rawExt.commission_payouts = [];
if (EIGHT) {
  const ps = rawExt.payroll_settings[0];
  ps.confirmedBy = admin.id; ps.confirmedAt = now;
  const A = { exp: acct('05020101'), er: acct('05020115'), si: acct('02010203'), tax: acct('02010204'), loan: acct('01010501'), pay: acct('02010202'), ded: acct('02010205'), prov: acct('02010206'), eosExp: acct('05020116'), comm: acct('05020117') };
  rawExt.payroll_accounts.push({ companyId, salariesExpenseId: A.exp, employerSiExpenseId: A.er, siPayableId: A.si, taxPayableId: A.tax, loansReceivableId: A.loan, salariesPayableId: A.pay, deductionsPayableId: A.ded, updatedBy: admin.id, updatedAt: now });
  rawExt.hr_eos_settings.push({ companyId, accrualPercent: '8.3300', expenseAccountId: A.eosExp, provisionAccountId: A.prov, updatedBy: admin.id, updatedAt: now });
  const c = (v) => Math.round(v * 100);
  const r2c = (x) => Math.round(x * 100) / 100;
  const tax4 = (annual) => { let t = 0; for (const b of ps.taxBrackets) { if (annual <= b.from) break; t += (Math.min(annual, b.to ?? annual) - b.from) * b.ratePercent / 100; } return t; };
  const loan = { id: uuid(170), employee: rawExt.hr_employees[0], amount: 6000, n: 6 };
  const monthEnd = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0, 12)); };
  const loanDate = new Date('2026-01-15T10:00:00.000Z');
  const loanEntry = journal(loanDate, 'سلفة موظف', [{ account: A.loan, debit: c(loan.amount), credit: 0 }, { account: acct(AC.cash), debit: 0, credit: c(loan.amount) }]);
  let remaining = loan.amount;
  const eosTotals = [];
  ['2026-01', '2026-02', '2026-03'].forEach((month, mi) => {
    const runId = uuid(171), status = mi < 2 ? 'PAID' : 'POSTED';
    const lines = [];
    rawExt.hr_employees.forEach((emp, ei) => {
      const st = rawExt.hr_salary_structures.find((x) => x.employeeId === emp.id);
      const items = rawExt.hr_salary_structure_items.filter((x) => x.structureId === st.id);
      const att = rawExt.hr_attendance_summaries.find((x) => x.employeeId === emp.id && x.month === month);
      const basic = Number(st.basic), allow = items.filter((i) => i.kind === 'ALLOWANCE'), ded = items.filter((i) => i.kind === 'DEDUCTION');
      const sumA = (f) => allow.filter(f).reduce((a, i) => a + Number(i.amount), 0);
      const allowances = r2c(sumA(() => true));
      const daily = (basic + sumA((i) => i.subjectToSI)) / ps.monthDivisor;
      const absence = r2c(daily * Number(att.absenceDays));
      const overtime = r2c(basic / ps.monthDivisor / 8 * Number(att.overtimeHours) * Number(ps.overtimeFactor));
      const penalty = 0;
      const gross = r2c(basic + allowances + overtime - absence - penalty);
      const siBase = Math.min(r2c(basic + sumA((i) => i.subjectToSI)), Number(ps.siCeiling));
      const eSI = r2c(siBase * Number(ps.siEmployeeRate) / 100), erSI = r2c(siBase * Number(ps.siEmployerRate) / 100);
      const monthlyBase = basic + r2c(sumA((i) => i.subjectToTax)) + overtime - absence - penalty;
      const tax = r2c(tax4(Math.max(monthlyBase * 12 - Number(ps.personalExemption), 0)) / 12);
      const deductions = r2c(ded.reduce((a, i) => a + Number(i.amount), 0));
      const inst = ei === 0 && mi >= 1 ? loan.amount / loan.n : 0;
      const net = r2c(gross - eSI - tax - deductions - inst);
      if (net < 0) throw new Error('payroll: negative net');
      const f = (v) => v.toFixed(4);
      lines.push({ id: uuid(172), runId, employeeId: emp.id, costCenterId: null, basic: f(basic), allowances: f(allowances), overtime: f(overtime), absenceDeduction: f(absence), penalty: f(penalty), gross: f(gross), employeeSI: f(eSI), employerSI: f(erSI), tax: f(tax), deductions: f(deductions), loanInstalment: f(inst), net: f(net), proration: '1.000000' });
    });
    const sum = (k) => lines.reduce((a, l) => a + c(Number(l[k])), 0);
    const date = monthEnd(month);
    const entry = journal(date, `Payroll ${month}`, [
      { account: A.exp, debit: sum('gross'), credit: 0, description: `Salaries ${month}` }, { account: A.er, debit: sum('employerSI'), credit: 0, description: `Employer insurance ${month}` },
      { account: A.si, debit: 0, credit: sum('employeeSI') + sum('employerSI') }, { account: A.tax, debit: 0, credit: sum('tax') },
      { account: A.loan, debit: 0, credit: sum('loanInstalment') }, { account: A.ded, debit: 0, credit: sum('deductions') }, { account: A.pay, debit: 0, credit: sum('net') },
    ].filter((l) => l.debit || l.credit));
    let payEntry = null;
    if (status === 'PAID') payEntry = journal(new Date(date.getTime() + 3 * 86400000), `Salary payment ${month}`, [{ account: A.pay, debit: sum('net'), credit: 0 }, { account: acct(AC.bank1), debit: 0, credit: sum('net') }]);
    for (const e of [entry, payEntry].filter(Boolean)) {
      const je = journalEntries.find((x) => x.id === e.id);
      je.sourceType = e === entry ? 'PAYROLL_RUN' : 'PAYROLL_PAYMENT'; je.sourceId = runId; je.sourceNumber = e === entry ? `PAY-${month}` : `PAYOUT-${month}`;
    }
    rawExt.payroll_runs.push({ id: runId, companyId, branchId: null, month, status, settingsId: ps.id, preparedBy: admin.id, approvedBy: admin.id, approvedAt: iso(date), postedBy: admin.id, postedAt: iso(date), journalEntryId: entry.id,
      paidBy: payEntry ? admin.id : null, paidAt: payEntry ? iso(date) : null, paymentJournalEntryId: payEntry ? payEntry.id : null, totalGross: (sum('gross') / 100).toFixed(4), totalNet: (sum('net') / 100).toFixed(4), createdAt: iso(date), updatedAt: iso(date) });
    rawExt.payroll_run_lines.push(...lines);
    if (mi >= 1) { remaining -= loan.amount / loan.n; rawExt.hr_loan_deductions.push({ id: uuid(173), loanId: loan.id, runId, amount: (loan.amount / loan.n).toFixed(4), applied: true }); }
    // end of service accrual on the basic pay of the month
    const accrualId = uuid(174);
    const rows = lines.map((l) => ({ employeeId: l.employeeId, basic: l.basic, amount: Math.round(Number(l.basic) * 8.33) / 100 }));
    const total = rows.reduce((a, r) => a + c(r.amount), 0);
    const eosEntry = journal(date, `End-of-service accrual ${month}`, [{ account: A.eosExp, debit: total, credit: 0 }, { account: A.prov, debit: 0, credit: total }]);
    const je = journalEntries.find((x) => x.id === eosEntry.id); je.sourceType = 'EOS_ACCRUAL'; je.sourceId = accrualId; je.sourceNumber = `EOS-${month}`;
    rawExt.hr_eos_accruals.push({ id: accrualId, companyId, month, runId, accrualPercent: '8.3300', total: (total / 100).toFixed(4), status: 'POSTED', journalEntryId: eosEntry.id, postedBy: admin.id, createdAt: iso(date) });
    rows.forEach((r) => rawExt.hr_eos_accrual_lines.push({ accrualId, employeeId: r.employeeId, basic: r.basic, amount: r.amount.toFixed(4) }));
    eosTotals.push(total);
  });
  rawExt.hr_employee_loans.push({ id: loan.id, companyId, employeeId: loan.employee.id, loanDate: dayOf(loanDate), amount: loan.amount.toFixed(4), instalments: loan.n, firstDeductionMonth: '2026-02', status: 'OPEN', journalEntryId: loanEntry.id,
    remainingBalance: remaining.toFixed(4), note: 'سلفة على المرتب', createdBy: admin.id, createdAt: iso(loanDate) });
  // an end-of-service payout, small, from the provision
  {
    const emp = rawExt.hr_employees[5], amt = 1500, d = new Date('2026-03-31T10:00:00.000Z');
    const e = journal(d, 'End-of-service paid from provision', [{ account: A.prov, debit: c(amt), credit: 0 }, { account: acct(AC.cash), debit: 0, credit: c(amt) }]);
    const payId = uuid(175);
    const je = journalEntries.find((x) => x.id === e.id); je.sourceType = 'EOS_PAYOUT'; je.sourceId = payId;
    rawExt.hr_eos_payouts.push({ id: payId, companyId, employeeId: emp.id, payoutDate: dayOf(d), amount: amt.toFixed(4), fromProvision: amt.toFixed(4), extraExpense: '0.0000', fundingAccountId: acct(AC.cash), status: 'POSTED', note: 'دفعة على الحساب', journalEntryId: e.id, postedBy: admin.id, createdAt: iso(d) });
  }
  // commissions: one entry per invoice for the first 90 invoices; entries up to June are paid out per rep
  const reps = rawExt.sales_reps;
  const picked = salesInvoices.slice(0, 90);
  const cutoff = '2026-07-01';
  const payouts = new Map();
  picked.forEach((inv, i) => {
    const rep = reps[i % reps.length];
    const basis = c(Number(inv.totalAmount)) - c(Number(inv.taxAmount));
    const amount = Math.round(basis * Number(rep.ratePercent) / 100);
    const paid = inv.invoiceDate.slice(0, 10) < cutoff;
    let payoutId = null;
    if (paid) {
      if (!payouts.has(rep.id)) payouts.set(rep.id, { id: uuid(176), rep, amount: 0, count: 0 });
      const p = payouts.get(rep.id); p.amount += amount; p.count += 1; payoutId = p.id;
    }
    rawExt.commission_entries.push({ id: uuid(177), companyId, repId: rep.id, salesInvoiceId: inv.id, kind: 'SALE', documentDate: inv.invoiceDate, basis: (basis / 100).toFixed(4), ratePercent: Number(rep.ratePercent).toFixed(4), amount: (amount / 100).toFixed(4), status: paid ? 'PAID' : 'ACCRUED', payoutId, createdBy: admin.id, createdAt: inv.createdAt });
  });
  for (const p of payouts.values()) {
    const d = new Date('2026-07-05T10:00:00.000Z');
    const e = journal(d, 'Sales commission payout', [{ account: A.comm, debit: p.amount, credit: 0 }, { account: acct(AC.bank1), debit: 0, credit: p.amount }]);
    const je = journalEntries.find((x) => x.id === e.id); je.sourceType = 'COMMISSION_PAYOUT'; je.sourceId = p.id; je.sourceNumber = `COMM-${p.id.slice(0, 8).toUpperCase()}`;
    rawExt.commission_payouts.push({ id: p.id, companyId, repId: p.rep.id, fromDate: dayOf(new Date('2026-01-01')), toDate: dayOf(new Date('2026-06-30')), amount: (p.amount / 100).toFixed(4), entryCount: p.count, note: 'صرف عمولة النصف الأول', paidBy: admin.id, paidAt: iso(d), journalEntryId: e.id });
  }
}


// ------------------------------------------------ withholding on vouchers, foreign currency documents, and the rest
{
  const wr = rawExt.withholding_rates;
  const recRate = wr.find((r) => r.direction === 'RECEIVABLE'), payRate = wr.find((r) => r.direction === 'PAYABLE');
  const linesOf = (jid) => journalLines.filter((l) => l.journalEntryId === jid);
  rawExt.voucher_withholdings = [];
  const wv = [];
  const receipts = ext.cashVoucher.filter((v) => v.kind === 'RECEIPT' && v.customerId).slice(0, 4);
  const payments = ext.cashVoucher.filter((v) => v.kind === 'PAYMENT' && v.supplierId).slice(0, 3);
  for (const v of [...receipts, ...payments]) {
    const rate = v.kind === 'RECEIPT' ? recRate : payRate;
    const base = centsOf(v.amount), w = Math.round(base / 100);
    if (w <= 0 || w >= base) continue;
    const ls = linesOf(v.journalEntryId);
    const cashLine = v.kind === 'RECEIPT' ? ls.find((l) => centsOf(l.debit) === base && l.accountId !== ACC.ar) : ls.find((l) => centsOf(l.credit) === base && l.accountId !== ACC.ap);
    if (!cashLine) continue;
    if (v.kind === 'RECEIPT') { cashLine.debit = money(base - w); journalLines.push({ id: uuid(52), journalEntryId: v.journalEntryId, lineNumber: ls.length + 1, accountId: rate.accountId, debit: money(w), credit: money(0), description: 'ضريبة خصم من المنبع', costCenterId: null }); }
    else { cashLine.credit = money(base - w); journalLines.push({ id: uuid(52), journalEntryId: v.journalEntryId, lineNumber: ls.length + 1, accountId: rate.accountId, debit: money(0), credit: money(w), description: 'ضريبة خصم من المنبع', costCenterId: null }); }
    wv.push(v.id);
    rawExt.voucher_withholdings.push({ id: uuid(178), companyId, voucherId: v.id, rateId: rate.id, direction: rate.direction, ratePercent: '1.0000', base: (base / 100).toFixed(4), amount: (w / 100).toFixed(4), accountId: rate.accountId, createdBy: admin.id, createdAt: v.postedAt });
  }
  // foreign currency documents: USD sales, EUR purchases, priced at the table rate of the month
  const f4 = (n) => n.toFixed(4);
  rawExt.sales_invoice_fx = []; rawExt.voucher_exchange_rates = []; rawExt.voucher_allocation_fx = []; rawExt.purchase_invoice_fx = [];
  const usd = 49.85, eur = 53.4;
  const salesPick = [...salesInvoices.filter((i) => i.paidAmount === '0').slice(20, 24), ...salesInvoices.filter((i) => i.paidAmount !== '0').slice(30, 33)];
  for (const inv of salesPick) {
    const sub = Number(inv.subTotal), tax = Number(inv.taxAmount), tot = Number(inv.totalAmount), paid = Number(inv.paidAmount);
    rawExt.sales_invoice_fx.push({ invoiceId: inv.id, companyId, currency: 'USD', rate: usd.toFixed(8), rateSource: 'TYPED', foreignSubTotal: f4(sub / usd), foreignTaxAmount: f4(tax / usd), foreignTotal: f4(tot / usd), createdAt: inv.createdAt, foreignPaid: f4(paid / usd), foreignReturned: '0.0000' });
    if (paid > 0) {
      const alloc = ext.cashVoucherAllocation.find((a) => a.salesInvoiceId === inv.id);
      if (alloc) {
        rawExt.voucher_exchange_rates.push({ voucherId: alloc.voucherId, rate: usd.toFixed(8), rateSource: 'TYPED', createdAt: inv.createdAt });
        rawExt.voucher_allocation_fx.push({ allocationId: alloc.id, baseSettled: f4(paid), foreignSettled: f4(paid / usd), exchangeDifference: '0.0000' });
      }
    }
  }
  for (const inv of purchaseInvoices.filter((i) => i.paidAmount === '0').slice(10, 13)) {
    const sub = Number(inv.subTotal), tax = Number(inv.taxAmount), tot = Number(inv.totalAmount);
    rawExt.purchase_invoice_fx.push({ invoiceId: inv.id, companyId, currency: 'EUR', rate: eur.toFixed(8), rateSource: 'TABLE', foreignSubTotal: f4(sub / eur), foreignTaxAmount: f4(tax / eur), foreignTotal: f4(tot / eur), foreignPaid: '0.0000', createdAt: inv.createdAt, foreignReturned: '0.0000' });
  }
  rawExt.return_fx = [];
  for (const r of returnsInfo.sales) {
    const fx = rawExt.sales_invoice_fx.find((x) => x.invoiceId === r.originalId);
    if (fx) { const fa = r.total / 100 / Number(fx.rate); fx.foreignReturned = f4(fa); rawExt.return_fx.push({ returnId: r.id, companyId, side: 'SALES', invoiceId: r.originalId, currency: fx.currency, rate: fx.rate, foreignAmount: f4(fa), createdAt: iso(r.date) }); }
  }
  for (const r of returnsInfo.purchase) {
    const fx = rawExt.purchase_invoice_fx.find((x) => x.invoiceId === r.originalId);
    if (fx) { const fa = r.total / 100 / Number(fx.rate); fx.foreignReturned = f4(fa); rawExt.return_fx.push({ returnId: r.id, companyId, side: 'PURCHASE', invoiceId: r.originalId, currency: fx.currency, rate: fx.rate, foreignAmount: f4(fa), createdAt: iso(r.date) }); }
  }
  // payment term approvals for four unpaid invoices
  rawExt.sales_invoice_term_approvals = salesInvoices.filter((i) => i.paidAmount === '0').slice(40, 44).map((inv) => ({
    id: uuid(179), companyId, invoiceId: inv.id, customerId: inv.customerId, invoiceUpdatedAt: inv.updatedAt.replace('Z', ''), overdueAmount: `${inv.totalAmount}00`, reason: 'موافقة استثنائية: العميل منتظم في السداد', approvedBy: admin.id, approvedAt: inv.postedAt.replace('Z', ''),
  }));
  // remembered stock voucher edit requests
  rawExt.stock_voucher_edit_requests = ext.stockDocument.slice(0, 6).map((d, i) => ({
    companyId, branchId: d.branchId, requestKey: `demo-edit-${pad(i + 1, 4)}`, requestHash: (`${i + 1}`.repeat(64)).slice(0, 64), documentId: d.id, resultVersion: 1, createdAt: d.createdAt ?? now,
  }));
  // cost allocation of the first expense lines across the cost centres
  ext.journalLineAllocation = [];
  const ccs = T.costCenter;
  if (ccs.length >= 2) {
    const expenseIds = new Set(T.account.filter((a) => a.type === 'EXPENSE').map((a) => a.id));
    journalLines.filter((l) => expenseIds.has(l.accountId) && centsOf(l.debit) > 1000).slice(0, 12).forEach((l) => {
      const d = centsOf(l.debit), a = Math.floor(d / 2);
      ext.journalLineAllocation.push({ id: uuid(180), journalLineId: l.id, costCenterId: ccs[0].id, amount: money(a), createdAt: now });
      ext.journalLineAllocation.push({ id: uuid(180), journalLineId: l.id, costCenterId: ccs[1].id, amount: money(d - a), createdAt: now });
    });
  }
  // item pictures (64x64 PNG, one colour per item) and the cost history of every receipt
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcT[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4, 'ascii'); data.copy(out, 8); out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length); return out; };
  const png = (r, g, b) => {
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(64, 0); ihdr.writeUInt32BE(64, 4); ihdr[8] = 8; ihdr[9] = 2;
    const raw = Buffer.alloc(64 * (1 + 64 * 3));
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) { const o = y * 193 + 1 + x * 3; const edge = x < 4 || y < 4 || x > 59 || y > 59; raw[o] = edge ? 255 : r; raw[o + 1] = edge ? 255 : g; raw[o + 2] = edge ? 255 : b; }
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  };
  ext.itemImage = items.map((it, i) => ({ itemId: it.id, companyId, data: png(40 + (i * 53) % 180, 70 + (i * 29) % 150, 90 + (i * 17) % 140).toString('base64'), mime: 'image/png', width: 64, height: 64, updatedAt: now }));
  const run = new Map();
  ext.itemCostHistory = [];
  [...movements].sort((a, b) => (a.movementDate < b.movementDate ? -1 : a.movementDate > b.movementDate ? 1 : 0)).forEach((m) => {
    const k = key(m.warehouseId, m.itemId), st = run.get(k) ?? { q: 0, v: 0 };
    const q = Number(m.quantity), v = centsOf(m.totalCost);
    if (m.direction === 'IN') { st.q += q; st.v += v; } else { const avg = st.q > 0 ? st.v / st.q : 0; st.q -= q; st.v -= Math.round(avg * q); }
    run.set(k, st);
    if (m.direction === 'IN' && m.referenceId) ext.itemCostHistory.push({ id: uuid(181), companyId, branchId: m.branchId, warehouseId: m.warehouseId, itemId: m.itemId, occurredAt: m.movementDate, quantityIn: m.quantity, valueIn: (v / 100).toFixed(4), quantityAfter: st.q.toFixed(4), valueAfter: (st.v / 100).toFixed(4), unitCostAfter: (st.q > 0 ? st.v / 100 / st.q : 0).toFixed(6), sourceType: m.referenceType.slice(0, 32), sourceId: m.referenceId, createdAt: m.createdAt, createdBy: admin.id });
  });
}

// Self-check of the chart: the 2/4/6/8 rule, and entries only on 8-digit accounts.
if (EIGHT) {
  const byId = new Map(T.account.map((a) => [a.id, a]));
  for (const a of T.account) {
    if (!/^[0-9]+$/.test(a.code) || a.code.length % 2 !== 0 || a.code.length > 8) throw new Error(`account code ${a.code}: must be 2, 4, 6 or 8 digits`);
    const parent = a.parentId ? byId.get(a.parentId) : null;
    if (a.code.length > 2 && (!parent || parent.code !== a.code.slice(0, -2))) throw new Error(`account ${a.code}: parent must be ${a.code.slice(0, -2)}`);
    if (a.code.length === 2 && a.parentId) throw new Error(`account ${a.code}: top level has no parent`);
    if (a.isPostable !== (a.code.length === 8)) throw new Error(`account ${a.code}: only 8-digit accounts take entries`);
  }
  for (const l of journalLines) {
    const a = byId.get(l.accountId);
    if (!a || a.code.length !== 8) throw new Error(`journal line posts to ${a ? a.code : 'an unknown account'}, not an 8-digit account`);
  }
  for (const c of ext.cashAccount) if (byId.get(c.accountId)?.code.length !== 8) throw new Error('cash account is not linked to an 8-digit account');
}

// ------------------------------------------------------ assemble the file
const hash = argon2 ? await argon2.hash(PASSWORD) : PASSWORD_HASH_FALLBACK;
const users = T.user.map((u) => ({ ...u, passwordHash: hash, failedLoginCount: 0 }));
if (argon2 && !(await argon2.verify(users[0].passwordHash, PASSWORD))) throw new Error('password hash does not verify');

const RAW_TABLE_NAMES = [
  'cheques', 'contracts', 'currencies', 'exchange_rates', 'hr_employees', 'hr_eos_settings', 'installment_plans', 'payroll_accounts',
  'payroll_settings', 'purchase_invoice_fx', 'quotation_backgrounds', 'quotation_design_templates', 'quotations_legacy', 'return_fx',
  'sales_invoice_credit_approvals', 'sales_invoice_fx', 'sales_invoice_term_approvals', 'sales_reps', 'serial_units',
  'stock_voucher_edit_requests', 'voucher_allocation_fx', 'voucher_exchange_rates', 'withholding_rates', 'cheque_events',
  'commission_payouts', 'contract_claims', 'contract_retention_releases', 'contract_variations', 'hr_attendance_summaries',
  'hr_employee_loans', 'hr_eos_payouts', 'hr_salary_structures', 'installments', 'payroll_runs', 'quotation_lines_legacy',
  'serial_events', 'voucher_withholdings', 'commission_entries', 'hr_eos_accruals', 'hr_loan_deductions', 'hr_salary_structure_items',
  'payroll_run_lines', 'hr_eos_accrual_lines',
  // The agriculture add-on's own tables, named with their schema: the restore
  // leaves them out on a machine without the add-on and says which one to
  // install, instead of refusing the whole company.
  'plugin_agriculture.lands_all', 'plugin_agriculture.cycles_all',
  'plugin_agriculture.cycle_expenses_all', 'plugin_agriculture.cycle_harvests_all',
  'plugin_agriculture.number_series_all', 'plugin_agriculture.settings_all',
];

const tables = {
  branch: T.branch, role: T.role, rolePermission: T.rolePermission, user: users, userPermission: T.userPermission,
  userRole: T.userRole, userBranch: T.userBranch, fiscalPeriod: T.fiscalPeriod, account: T.account, costCenter: T.costCenter,
  companySetting: T.companySetting, priceList: T.priceList, itemCategory: categories, customer: customers, supplier: suppliers,
  item: items, itemUnit: itemUnits, warehouse: warehouses, itemBatch: batches, warehouseStockBalance: warehouseStockBalances,
  stockBalance: stockBalanceRows, stockMovement: movements, journalEntry: journalEntries, journalLine: journalLines,
  salesInvoice: salesInvoices, salesInvoiceLine: salesInvoiceLines, purchaseInvoice: purchaseInvoices,
  purchaseInvoiceLine: purchaseInvoiceLines,
  documentSequence: [
    { companyId, key: 'JOURNAL', prefix: 'JE', nextValue: journalSeq + 1, updatedAt: now },
    { companyId, key: 'SALES_INVOICE', prefix: 'SINV', nextValue: salesSeq + 1, updatedAt: now },
    { companyId, key: 'PURCHASE_INVOICE', prefix: 'PINV', nextValue: purchaseSeq + 1, updatedAt: now },
    { companyId, key: 'SALES_RETURN', prefix: 'SRET', nextValue: returnsInfo.salesSeq + 1, updatedAt: now },
    { companyId, key: 'PURCHASE_RETURN', prefix: 'PRET', nextValue: returnsInfo.purchaseSeq + 1, updatedAt: now },
    { companyId, key: 'OPENING_BALANCE', prefix: 'OB', nextValue: (seqs.OB ?? 0) + 1, updatedAt: now },
    { companyId, key: 'RECEIPT_VOUCHER', prefix: 'RC', nextValue: (seqs.RC ?? 0) + 1, updatedAt: now },
    { companyId, key: 'PAYMENT_VOUCHER', prefix: 'PV', nextValue: (seqs.PV ?? 0) + 1, updatedAt: now },
    { companyId, key: 'STOCK_TRANSFER', prefix: 'ST', nextValue: (seqs.SD ?? 0) + 1, updatedAt: now },
    { companyId, key: 'SALES_QUOTATION', prefix: 'QT', nextValue: (seqs.QT ?? 0) + 1, updatedAt: now },
    { companyId, key: 'STOCK_TAKE', prefix: 'STK', nextValue: (seqs.STK ?? 0) + 1, updatedAt: now },
    { companyId, key: 'purchase_order', prefix: 'PO', nextValue: (seqs.PO ?? 0) + 1, updatedAt: now },
    { companyId, key: 'CASH_TRANSFER', prefix: 'TR', nextValue: SEQ.TR + 1, updatedAt: now },
    { companyId, key: 'sales_order', prefix: 'SO', nextValue: SEQ.SO + 1, updatedAt: now },
    { companyId, key: 'FIXED_ASSET', prefix: 'FA', nextValue: SEQ.FA + 1, updatedAt: now },
    { companyId, key: 'DEPRECIATION_RUN', prefix: 'DEP', nextValue: SEQ.DEP + 1, updatedAt: now },
  ],
  ...ext,
};
// Tables the program keeps outside its model list. A real backup names every one of them
// (empty ones as []), and a restore over live data refuses a file that leaves one out.
// Farming data for the add-on: lands, cycles, what each cycle cost, and what
// came off it. Built from the company's own items so a harvest names a crop the
// store really holds.
Object.assign(rawExt, buildAgriculture({
  companyId,
  items: tables.item ?? [],
  adminId: admin.id,
  firstDay: openingDate,
  lastDay: endDate,
}));

const rawTables = {};
for (const name of RAW_TABLE_NAMES) rawTables[name] = rawExt[name] ?? [];
// A restore over a company that already holds data refuses a file that lacks a table
// the company currently fills (BACKUP_MISSING_TABLES), because it would lose that data.
// A real backup lists every table, empty ones as []. Do the same: every table the
// program backs up that this generator does not fill is written as an empty list.
const serviceSource = readFileSync(new URL('../backend/src/modules/backup/backup.service.ts', import.meta.url), 'utf8');
const tablesBlock = serviceSource.slice(serviceSource.indexOf('const TABLES'));
for (const [, model] of tablesBlock.slice(0, tablesBlock.indexOf('];')).matchAll(/model: '([A-Za-z]+)'/g)) {
  if (!(model in tables)) tables[model] = [];
}
const counts = {};
for (const [name, rows] of Object.entries({ ...tables, ...rawTables })) if (rows.length > 0) counts[name] = rows.length;

const file = {
  format: 'kayan-backup', version: 1, createdAt: now, companyId, companyCode: 'DEMO',
  companyName: 'المروه — بيانات تجريبية كبيرة',
  companyProfile: {
    nameEn: 'Al Marwa', nameAr: 'المروه', taxId: null, commercialRegistration: null, addressEn: 'Minya, Egypt',
    addressAr: 'المنيا، مصر', phone: '+20 86 000 0000', email: null, address: 'Minya, Egypt', currency: 'EGP',
    timezone: 'Africa/Cairo', logoBase64: null, logoMime: null,
    accountCodeScheme: EIGHT ? 'EIGHT_DIGIT' : 'LEGACY',
  },
  notes: 'Synthetic test data. No real company information.',
  counts, tables, rawTables,
};
mkdirSync(dirname(OUT), { recursive: true });
let json = JSON.stringify(file);
if (TARGET_COMPANY_ID) {
  if (!/^[0-9a-f-]{36}$/i.test(TARGET_COMPANY_ID)) throw new Error('--company-id must be a UUID');
  json = json.split(companyId).join(TARGET_COMPANY_ID);
}
writeFileSync(OUT, json, 'utf8');
console.log(`wrote ${OUT}`);
console.log(JSON.stringify(counts));
console.log(`stock value ${(stockValue / 100).toFixed(2)} EGP, movements ${movements.length}`);
