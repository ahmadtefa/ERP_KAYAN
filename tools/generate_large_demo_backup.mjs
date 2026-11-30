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
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(new URL('../backend/package.json', import.meta.url));
const argon2 = require('argon2');

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const ITEM_COUNT = Number(arg('items', 3000));
const DAYS = Number(arg('days', 330));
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
const acct = (code) => T.account.find((a) => a.code === code).id;
const ACC = {
  ar: acct('1104'), inventory: acct('1105'), vatIn: acct('1106'), ap: acct('2101'), vatOut: acct('2102'),
  capital: acct('3101'), salesWholesale: acct('4101'), cogs: acct('5101'),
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
      }
    } else {
      movement({ warehouse, item, date: openingDate, direction: 'IN', quantity: total, unitCost: item._cost, refType: 'OPENING', refId: null, refNumber: null, notes: 'Opening stock' });
      openingValue += total * item._cost;
    }
  }
});
journal(openingDate, 'Opening stock brought forward from FY2025', [
  { account: ACC.inventory, debit: openingValue, credit: 0, description: 'Opening stock' },
  { account: ACC.capital, debit: 0, credit: openingValue, description: 'Opening stock against capital' },
]);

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

// ------------------------------------------------------ assemble the file
const hash = await argon2.hash(PASSWORD);
const users = T.user.map((u) => ({ ...u, passwordHash: hash, failedLoginCount: 0 }));
if (!(await argon2.verify(users[0].passwordHash, PASSWORD))) throw new Error('password hash does not verify');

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
    { companyId, key: 'SALES_RETURN', prefix: 'SRET', nextValue: 1, updatedAt: now },
    { companyId, key: 'PURCHASE_RETURN', prefix: 'PRET', nextValue: 1, updatedAt: now },
  ],
};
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
for (const [name, rows] of Object.entries(tables)) if (rows.length > 0) counts[name] = rows.length;

const file = {
  format: 'kayan-backup', version: 1, createdAt: now, companyId, companyCode: 'DEMO',
  companyName: 'المروه — بيانات تجريبية كبيرة',
  companyProfile: {
    nameEn: 'Al Marwa', nameAr: 'المروه', taxId: null, commercialRegistration: null, addressEn: 'Minya, Egypt',
    addressAr: 'المنيا، مصر', phone: '+20 86 000 0000', email: null, address: 'Minya, Egypt', currency: 'EGP',
    timezone: 'Africa/Cairo', logoBase64: null, logoMime: null,
  },
  notes: 'Synthetic test data. No real company information.',
  counts, tables,
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(file), 'utf8');
console.log(`wrote ${OUT}`);
console.log(JSON.stringify(counts));
console.log(`stock value ${(stockValue / 100).toFixed(2)} EGP, movements ${movements.length}`);
