#!/usr/bin/env node
/**
 * Add-on data for the demo company.
 *
 * The demo backup is built so somebody can restore it and walk the screens. A
 * company that carries no add-on rows proves only that the program's own tables
 * travel: an add-on keeps its rows in its own schema (`plugin_<id>`), so a file
 * without them restores into a company whose add-on screens are empty, and
 * nobody can tell a working add-on restore from a broken one.
 *
 * What this script does, for each add-on it is asked for:
 *
 *   1. creates the add-on's schema and runs its real migrations, taken from the
 *      package folder the program installs - no table is hand-made here;
 *   2. records the add-on against the demo company the way an activation does,
 *      so the file names the add-on and its version;
 *   3. writes a small, coherent set of rows: one farm with two cycles, one
 *      workshop with one recipe and one production run. The figures are the ones
 *      the screens should show after a restore, which is what makes the file
 *      testable rather than merely large.
 *
 * The add-ons are applied with `psql`, because an add-on's migrations are plain
 * SQL files in its package. Nothing here writes to a table of the program's own.
 *
 * Environment:
 *   DATABASE_URL   the database the demo company was just built in
 *   PSQL           the psql binary (default `psql`)
 *   ADDONS         comma-separated add-on ids (default `agriculture,manufacturing`)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..');
const PSQL = process.env.PSQL ?? 'psql';
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://kayan:kayan@127.0.0.1:5432/erp_kayan_demo';
const DEMO_CODE = process.env.KAYAN_DEMO_CODE ?? 'NAKHEEL';
const WANTED = (process.env.ADDONS ?? 'agriculture,manufacturing')
  .split(',')
  .map((id) => id.trim())
  .filter(Boolean);

/// `psql` will not accept the `schema` parameter Prisma carries on its URL.
const psqlUrl = DATABASE_URL.replace(/([?&])schema=[^&]*/g, '$1').replace(/[?&]$/, '');

function psql(args, { input, searchPath } = {}) {
  return execFileSync(PSQL, ['-v', 'ON_ERROR_STOP=1', '-X', '-q', '-d', psqlUrl, ...args], {
    input,
    encoding: 'utf8',
    env: searchPath ? { ...process.env, PGOPTIONS: `--search_path=${searchPath}` } : process.env,
  });
}

function scalar(query) {
  const out = psql(['-t', '-A', '-c', query]).trim();
  if (!out) throw new Error(`the query returned nothing: ${query}`);
  return out;
}

/** The demo company, and the rows its own screens already hold. */
const companyId = scalar(`SELECT id FROM public.companies WHERE code = '${DEMO_CODE}'`);
const company = `'${companyId}'::uuid`;
/// The same company as the session variable wants it: a plain literal, because
/// `SET` takes a value and not a cast.
const companySetting = `'${companyId}'`;

/// The demo company is built with items and balances but no store of its own,
/// and an add-on names the store its goods sit in. Two stores are added when
/// there are none, so an add-on's screens have a shelf to point at instead of a
/// name that resolves to nothing.
function ensureWarehouses() {
  const existing = Number(
    scalar(
      `SELECT count(*) FROM public.warehouses
        WHERE "companyId" = ${company} AND "deletedAt" IS NULL AND "isTransit" = false`,
    ),
  );
  if (existing > 0) return;
  const branch = scalar(
    `SELECT id FROM public.branches WHERE "companyId" = ${company} AND "deletedAt" IS NULL ORDER BY code LIMIT 1`,
  );
  psql([
    '-c',
    `INSERT INTO public.warehouses (id, "companyId", "branchId", code, "nameEn", "nameAr", "isDefault", "isActive", "isTransit")
     VALUES (gen_random_uuid(), ${company}, '${branch}', 'WH-MAIN', 'Main store', 'المخزن الرئيسي', true, true, false),
            (gen_random_uuid(), ${company}, '${branch}', 'WH-FARM', 'Farm store', 'مخزن الحصاد', false, true, false)`,
  ]);
}

/** An item of the demo company, by its position in the catalogue. */
function itemAt(offset) {
  return scalar(
    `SELECT id FROM public.items WHERE "companyId" = ${company} AND "isStockTracked" = true AND "deletedAt" IS NULL ORDER BY code OFFSET ${offset} LIMIT 1`,
  );
}

/** A warehouse of the demo company, by its position. */
function warehouseAt(offset) {
  return scalar(
    `SELECT "nameAr" FROM public.warehouses WHERE "companyId" = ${company} AND "isActive" = true AND "deletedAt" IS NULL ORDER BY code OFFSET ${offset} LIMIT 1`,
  );
}

function manifestOf(id) {
  const folder = join(repoRoot, 'addons', id);
  if (!existsSync(join(folder, 'manifest.json'))) {
    throw new Error(`there is no add-on folder for "${id}" at ${folder}`);
  }
  return { folder, manifest: JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')) };
}

function installSchema(id) {
  const { folder, manifest } = manifestOf(id);
  const schema = `plugin_${id.replace(/-/g, '_')}`;
  psql(['-c', `CREATE SCHEMA IF NOT EXISTS ${schema}`]);
  // An add-on's migrations are plain SQL written for an empty schema, and a
  // second run would meet its own tables. The rows below are written once and
  // then left alone, so a schema that is already there is migrated already.
  const existing = Number(
    psql([
      '-t',
      '-A',
      '-c',
      `SELECT count(*) FROM information_schema.tables WHERE table_schema = '${schema}'`,
    ]).trim(),
  );
  if (existing === 0) {
    for (const file of [...(manifest.migrations ?? [])].sort()) {
      psql(['-f', join(folder, 'migrations', file)], { searchPath: `${schema},public` });
    }
  }
  return { schema, manifest };
}

function register(id, manifest) {
  // An activation writes these two rows; the company file names the add-on and
  // its version from them, and the restore compares the version against the
  // computer it is going into.
  const columns = `id, "nameAr", "nameEn", version, "pluginApi", "coreMin", manifest, "isActive", unsigned`;
  const values = `('${id}', '${manifest.nameAr}', '${manifest.nameEn}', '${manifest.version}', ${manifest.pluginApi ?? 1}, '${manifest.coreMin ?? '0.1.0'}', $json$${JSON.stringify(manifest)}$json$, true, true)`;
  psql([
    '-c',
    `INSERT INTO public.plugins (${columns}) VALUES ${values}
     ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, manifest = EXCLUDED.manifest, "isActive" = true`,
  ]);
  psql([
    '-c',
    `INSERT INTO public.plugin_companies ("pluginId", "companyId", enabled, "activatedAt")
     VALUES ('${id}', ${company}, true, now())
     ON CONFLICT ("pluginId", "companyId") DO UPDATE SET enabled = true`,
  ]);
}

/** The farm: two lands, two cycles, three expenses, one harvest. */
function seedAgriculture() {
  const settings = `
    SET kayan.company_id = ${companySetting};
    INSERT INTO settings_all (finished_warehouse, harvest_at_cost)
    VALUES ('${warehouseAt(0)}', false)
    ON CONFLICT (company_id) DO UPDATE SET finished_warehouse = EXCLUDED.finished_warehouse;
    INSERT INTO lands_all (name_ar, area, area_unit) VALUES
      ('أرض الشركة الشرقية', 12.5000, 'فدان'),
      ('أرض الشركة الغربية', 8.0000, 'فدان')
    ON CONFLICT (company_id, name_ar) DO NOTHING;
    INSERT INTO number_series_all (name, last_value) VALUES ('cycle', 2)
      ON CONFLICT (company_id, name) DO UPDATE SET last_value = 2;
    INSERT INTO cycles_all (number, land_id, land_name, crop_item_id, crop_code, crop_name,
                            planted_on, expected_harvest_on, status, total_cost, harvested_qty, unit_cost)
    SELECT 'AG-000001', l.id, l.name_ar, '${itemAt(0)}', 'CROP-1', 'قمح',
           '2026-11-01', '2027-04-20', 'HARVESTED', 18300.0000, 600.0000, 30.5000
      FROM lands_all l WHERE l.name_ar = 'أرض الشركة الشرقية'
    ON CONFLICT (company_id, number) DO NOTHING;
    INSERT INTO cycles_all (number, land_id, land_name, crop_item_id, crop_code, crop_name,
                            planted_on, expected_harvest_on, status, total_cost)
    SELECT 'AG-000002', l.id, l.name_ar, '${itemAt(1)}', 'CROP-2', 'قطن',
           '2027-03-15', '2027-09-10', 'PLANTED', 9000.0000
      FROM lands_all l WHERE l.name_ar = 'أرض الشركة الغربية'
    ON CONFLICT (company_id, number) DO NOTHING;
    INSERT INTO cycle_expenses_all (cycle_id, kind, description, amount, expense_date)
    SELECT c.id, e.kind, e.description, e.amount, e.expense_date::date
      FROM cycles_all c,
           (VALUES ('LABOR', 'عمالة الري والحصاد', 12000.0000, '2026-11-10'),
                   ('SEEDS', 'تقاوي وأسمدة', 4500.0000, '2026-11-02'),
                   ('WATER', 'مياه الري', 1800.0000, '2026-12-01')) AS e(kind, description, amount, expense_date)
     WHERE c.number = 'AG-000001'
       AND NOT EXISTS (SELECT 1 FROM cycle_expenses_all x WHERE x.cycle_id = c.id AND x.description = e.description);
    INSERT INTO cycle_harvests_all (cycle_id, item_id, item_name, quantity, harvest_date, stock_document)
    SELECT c.id, c.crop_item_id, c.crop_name, 600.0000, '2027-04-20', 'ADJ-DEMO-0001'
      FROM cycles_all c WHERE c.number = 'AG-000001'
       AND NOT EXISTS (SELECT 1 FROM cycle_harvests_all h WHERE h.cycle_id = c.id);
  `;
  psql([], { input: settings, searchPath: 'plugin_agriculture,public' });
}

/** The workshop: one recipe, one production run, its lines. */
function seedManufacturing() {
  const finishedItem = itemAt(2);
  const componentA = itemAt(0);
  const componentB = itemAt(1);
  const sql = `
    SET kayan.company_id = ${companySetting};
    INSERT INTO settings_all (finished_warehouse, default_warehouse)
    VALUES ('${warehouseAt(0)}', '${warehouseAt(1)}')
    ON CONFLICT (company_id) DO UPDATE
      SET finished_warehouse = EXCLUDED.finished_warehouse,
          default_warehouse = EXCLUDED.default_warehouse;
    INSERT INTO number_series_all (name, last_value) VALUES ('production', 1)
      ON CONFLICT (company_id, name) DO UPDATE SET last_value = 1;
    INSERT INTO recipes_all (item_id, item_code, item_name, notes)
    VALUES ('${finishedItem}', 'FG-DEMO', 'صنف مُصنّع للعرض', 'وصفة العرض')
    ON CONFLICT (company_id, item_id) DO NOTHING;
    INSERT INTO recipe_lines_all (recipe_id, component_item_id, component_code, component_name, qty_per_unit)
    SELECT r.id, v.item_id::uuid, v.code, v.name, v.qty
      FROM recipes_all r,
           (VALUES ('${componentA}', 'RM-DEMO-1', 'مكوّن أول', 2.000000),
                   ('${componentB}', 'RM-DEMO-2', 'مكوّن ثانٍ', 1.000000)) AS v(item_id, code, name, qty)
     WHERE r.item_code = 'FG-DEMO'
    ON CONFLICT (recipe_id, component_item_id) DO UPDATE SET qty_per_unit = EXCLUDED.qty_per_unit;
    INSERT INTO productions_all (number, production_date, item_id, item_code, item_name,
                                 good_qty, waste_qty, material_cost, unit_cost,
                                 issue_document, receipt_document, reclass_status)
    VALUES ('IN-000001', '2027-01-12', '${finishedItem}', 'FG-DEMO', 'صنف مُصنّع للعرض',
            40.0000, 2.0000, 1008.0000, 25.2000, 'ADJ-DEMO-0002', 'ADJ-DEMO-0003', 'none')
    ON CONFLICT (company_id, number) DO NOTHING;
    INSERT INTO production_lines_all (production_id, component_item_id, component_code, component_name,
                                      qty, unit_cost, total_cost)
    SELECT p.id, v.item_id::uuid, v.code, v.name, v.qty, v.unit_cost, v.total
      FROM productions_all p,
           (VALUES ('${componentA}', 'RM-DEMO-1', 'مكوّن أول', 84.0000, 10.0000, 840.0000),
                   ('${componentB}', 'RM-DEMO-2', 'مكوّن ثانٍ', 42.0000, 4.0000, 168.0000)) AS v(item_id, code, name, qty, unit_cost, total)
     WHERE p.number = 'IN-000001'
       AND NOT EXISTS (SELECT 1 FROM production_lines_all l WHERE l.production_id = p.id AND l.component_code = v.code);
  `;
  psql([], { input: sql, searchPath: 'plugin_manufacturing,public' });
}

/** One catalogue item of the demo company, by its position in code order. */
function itemRow(offset) {
  const row = psql([
    '-t',
    '-A',
    '-F',
    '|',
    '-c',
    `SELECT id, code, COALESCE(NULLIF("nameAr", ''), "nameEn"), unit
       FROM public.items
      WHERE "companyId" = ${company} AND "deletedAt" IS NULL
      ORDER BY code OFFSET ${offset} LIMIT 1`,
  ]).trim();
  const [id, code, nameAr, unit] = row.split('|');
  return { id, code, nameAr, unit };
}

/** A customer of the demo company, by position in code order. */
function customerRow(offset) {
  const row = psql([
    '-t',
    '-A',
    '-F',
    '|',
    '-c',
    `SELECT id, COALESCE(NULLIF("nameAr", ''), "nameEn")
       FROM public.customers
      WHERE "companyId" = ${company} AND "deletedAt" IS NULL
      ORDER BY code OFFSET ${offset} LIMIT 1`,
  ]).trim();
  const [id, nameAr] = row.split('|');
  return { id, nameAr };
}

/** The dairy: four animals, a week of milking, a ration, a reception and a run. */
function seedDairy() {
  const milk = itemRow(0);
  const feedA = itemRow(1);
  const feedB = itemRow(2);
  const product = itemRow(3);
  const customer = customerRow(0);
  const store = warehouseAt(0);
  const sql = `
    SET kayan.company_id = ${companySetting};
    INSERT INTO settings_all (raw_milk_item_id, raw_milk_item_name, plant_warehouse, milk_price)
    VALUES ('${milk.id}', '${milk.nameAr}', '${store}', 18.0000)
    ON CONFLICT (company_id) DO UPDATE
      SET raw_milk_item_id = EXCLUDED.raw_milk_item_id,
          raw_milk_item_name = EXCLUDED.raw_milk_item_name,
          plant_warehouse = EXCLUDED.plant_warehouse,
          milk_price = EXCLUDED.milk_price;
    INSERT INTO number_series_all (name, last_value)
    VALUES ('reception', 1), ('production', 1), ('feed', 1), ('sale', 1)
    ON CONFLICT (company_id, name) DO UPDATE SET last_value = EXCLUDED.last_value;
    INSERT INTO animals_all (tag, name_ar, breed, sex, birth_date, status, weight_kg, entry_date)
    VALUES ('COW-001', 'بقرة نيللي', 'Friesian', 'F', '2022-03-10', 'MILKING', 520.00, '2024-01-05'),
           ('COW-002', 'بقرة زينب', 'Friesian', 'F', '2022-08-22', 'MILKING', 495.00, '2024-01-05'),
           ('HEF-001', 'عجلة نوارة', 'Baladi', 'F', '2025-02-14', 'HEIFER', 310.00, '2025-06-01'),
           ('CAL-001', 'عجل بندق', 'Baladi', 'M', '2026-01-20', 'CALF', 85.00, '2026-02-01')
    ON CONFLICT (company_id, tag) DO NOTHING;
    INSERT INTO milkings_all (animal_id, animal_tag, milk_date, shift, quantity_l, rejected_l,
                              fat_pct, protein_pct, milked_by)
    SELECT a.id, a.tag, v.d::date, v.shift, v.qty, v.rejected, 3.80, 3.30, 'محمود عبد الله'
      FROM animals_all a
      JOIN (VALUES ('COW-001', '2026-12-20', 'AM', 12.500, 0.000),
                   ('COW-001', '2026-12-20', 'PM', 11.200, 0.000),
                   ('COW-002', '2026-12-20', 'AM', 10.800, 0.400),
                   ('COW-002', '2026-12-20', 'PM', 10.100, 0.000),
                   ('COW-001', '2026-12-21', 'AM', 12.900, 0.000),
                   ('COW-001', '2026-12-21', 'PM', 11.400, 0.000),
                   ('COW-002', '2026-12-21', 'AM', 10.600, 0.000),
                   ('COW-002', '2026-12-21', 'PM', 10.000, 0.200)) AS v(tag, d, shift, qty, rejected)
        ON v.tag = a.tag
     WHERE a.company_id = ${company}
    ON CONFLICT (company_id, animal_id, milk_date, shift) DO NOTHING;
    INSERT INTO rations_all (name_ar, notes) VALUES ('عليقة الحلابة اليومية', 'عليقة متوازنة للحلابات')
    ON CONFLICT (company_id, name_ar) DO NOTHING;
    INSERT INTO ration_lines_all (ration_id, item_id, item_code, item_name, qty_per_head, unit)
    SELECT r.id, v.item_id::uuid, v.code, v.name, v.qty, v.unit
      FROM rations_all r
      JOIN (VALUES ('${feedA.id}', '${feedA.code}', '${feedA.nameAr}', 6.0000, '${feedA.unit}'),
                   ('${feedB.id}', '${feedB.code}', '${feedB.nameAr}', 2.0000, '${feedB.unit}')) AS v(item_id, code, name, qty, unit)
        ON true
     WHERE r.company_id = ${company} AND r.name_ar = 'عليقة الحلابة اليومية'
    ON CONFLICT (company_id, ration_id, item_id) DO UPDATE SET qty_per_head = EXCLUDED.qty_per_head;
    INSERT INTO feed_issues_all (number, ration_id, ration_name, heads, issue_date, warehouse, total_cost, notes)
    SELECT 'FD-000001', r.id, r.name_ar, 2, '2026-12-20', '${store}', 214.0000, 'علف الحلابات'
      FROM rations_all r
     WHERE r.company_id = ${company} AND r.name_ar = 'عليقة الحلابة اليومية'
    ON CONFLICT (company_id, number) DO NOTHING;
    INSERT INTO receptions_all (number, reception_date, shift, quantity_sent_l, quantity_received_l,
                                difference_l, difference_reason, unit_cost_stock, unit_cost_full,
                                total_cost, item_id, item_code, item_name, warehouse, notes)
    VALUES ('RC-000001', '2026-12-20', 'DAY', 44.500, 44.000, 0.500, 'فقد في الشحن',
            18.0000, 18.0000, 792.0000, '${milk.id}', '${milk.code}', '${milk.nameAr}', '${store}', 'استلام لبن اليوم')
    ON CONFLICT (company_id, number) DO NOTHING;
    INSERT INTO productions_all (number, production_date, product_item_id, product_code, product_name,
                                 quantity, waste_qty, milk_l, other_cost, material_cost, total_cost, unit_cost, notes)
    VALUES ('PR-000001', '2026-12-21', '${product.id}', '${product.code}', '${product.nameAr}',
            380.0000, 5.0000, 400.0000, 150.0000, 7200.0000, 7350.0000, 19.3400, 'تشغيلة منتج ألبان')
    ON CONFLICT (company_id, number) DO NOTHING;
    INSERT INTO outlets_all (name_ar, customer_id, customer_name, warehouse, is_active, notes)
    SELECT 'منفذ بيع الشركة', '${customer.id}', '${customer.nameAr}', '${store}', true, 'منفذ البيع'
     WHERE NOT EXISTS (
       SELECT 1 FROM outlets_all o WHERE o.company_id = ${company} AND o.name_ar = 'منفذ بيع الشركة');
    INSERT INTO outlet_sales_all (number, sale_date, outlet_id, outlet_name, item_id, item_code, item_name,
                                  quantity, unit_price, total_amount, cost_amount, notes)
    SELECT 'OS-000001', '2026-12-22', o.id, o.name_ar, '${product.id}', '${product.code}', '${product.nameAr}',
           120.0000, 25.0000, 3000.0000, 2320.8000, 'بيع منفذ'
      FROM outlets_all o
     WHERE o.company_id = ${company} AND o.name_ar = 'منفذ بيع الشركة'
    ON CONFLICT (company_id, number) DO NOTHING;
  `;
  psql([], { input: sql, searchPath: 'plugin_dairy,public' });
}

/** The workshop: two machines, two orders, the parts that left the store. */
function seedMaintenance() {
  const customerA = customerRow(0);
  const customerB = customerRow(1);
  const part = itemRow(0);
  const store = warehouseAt(0);
  const sql = `
    SET kayan.company_id = ${companySetting};
    INSERT INTO settings_all (default_warehouse) VALUES ('${store}')
    ON CONFLICT (company_id) DO UPDATE SET default_warehouse = EXCLUDED.default_warehouse;
    INSERT INTO number_series (company_id, name, last_value) VALUES (${company}, 'order', 2)
    ON CONFLICT (company_id, name) DO UPDATE SET last_value = EXCLUDED.last_value;
    INSERT INTO devices_all (customer_id, customer_name, name_ar, brand, model, serial, purchase_date, warranty_months, notes)
    VALUES ('${customerA.id}', '${customerA.nameAr}', 'ماكينة تعبئة', 'Bosch', 'Filling-2000', 'SN-1001', '2025-05-10', 24, 'تحت الضمان'),
           ('${customerB.id}', '${customerB.nameAr}', 'مضخة مياه', 'Grundfos', 'CR-15', 'SN-2002', '2024-11-02', 12, 'خارج الضمان')
    ON CONFLICT DO NOTHING;
    INSERT INTO orders_all (number, order_date, customer_id, customer_name, device_id, device_name, serial,
                            fault, technician_name, warehouse_id, tax_rate, status, parts_cost, notes)
    SELECT 'MT-000001', '2026-12-18', d.customer_id, d.customer_name, d.id, d.name_ar, d.serial,
           'اهتزاز في عمود التعبئة', 'كريم فتحي', NULL, 14, 'IN_PROGRESS', 0, 'أمر مفتوح'
      FROM devices_all d
     WHERE d.company_id = ${company} AND d.serial = 'SN-1001'
       AND NOT EXISTS (SELECT 1 FROM orders_all o WHERE o.number = 'MT-000001');
    INSERT INTO orders_all (number, order_date, customer_id, customer_name, device_id, device_name, serial,
                            fault, technician_name, warehouse_id, tax_rate, status, parts_cost,
                            invoice_number, invoice_subtotal, invoice_tax, invoice_total, invoiced_at, delivered_at, notes)
    SELECT 'MT-000002', '2026-12-10', d.customer_id, d.customer_name, d.id, d.name_ar, d.serial,
           'تسريب في السيل', 'كريم فتحي', NULL, 14, 'DELIVERED', 480.0000,
           'INV-MT-000002', 1000.0000, 140.0000, 1140.0000, '2026-12-12T10:00:00Z', '2026-12-12T12:00:00Z', 'أمر مسلّم'
      FROM devices_all d
     WHERE d.company_id = ${company} AND d.serial = 'SN-2002'
       AND NOT EXISTS (SELECT 1 FROM orders_all o WHERE o.number = 'MT-000002');
    INSERT INTO service_lines_all (order_id, kind, description, amount)
    SELECT o.id, v.kind, v.descr, v.amount
      FROM orders_all o
      JOIN (VALUES ('INSPECTION', 'فحص وتشخيص', 150.0000),
                   ('LABOR', 'أجر يد', 400.0000)) AS v(kind, descr, amount) ON true
     WHERE o.company_id = ${company} AND o.number = 'MT-000001'
       AND NOT EXISTS (SELECT 1 FROM service_lines_all l WHERE l.order_id = o.id AND l.kind = v.kind);
    INSERT INTO order_parts_all (order_id, item_id, item_code, item_name, quantity, unit_price,
                                 issued_qty, returned_qty, cost_per_unit)
    SELECT o.id, '${part.id}', '${part.code}', '${part.nameAr}', 2.0000, 300.0000, 2.0000, 0.0000, 240.0000
      FROM orders_all o
     WHERE o.company_id = ${company} AND o.number = 'MT-000001'
       AND NOT EXISTS (SELECT 1 FROM order_parts_all p WHERE p.order_id = o.id AND p.item_code = '${part.code}');
    INSERT INTO part_moves_all (order_id, part_id, item_id, item_code, item_name, kind, quantity, cost, stock_document_number, moved_at)
    SELECT p.order_id, p.id, p.item_id, p.item_code, p.item_name, 'ISSUE', 2.0000, 480.0000, 'ADJ-MT-0001', '2026-12-18T09:00:00Z'
      FROM order_parts_all p
      JOIN orders_all o ON o.id = p.order_id
     WHERE o.company_id = ${company} AND o.number = 'MT-000001'
       AND NOT EXISTS (SELECT 1 FROM part_moves_all m WHERE m.order_id = p.order_id AND m.kind = 'ISSUE');
  `;
  psql([], { input: sql, searchPath: 'plugin_maintenance,public' });
}


/** Contracting is the program's own module, so its rows live in the public schema. */
function seedContracting() {
  const customerA = customerRow(0);
  const customerB = customerRow(1);
  const service = itemRow(0);
  const costCenter = psql([
    '-t',
    '-A',
    '-c',
    `SELECT id FROM public.cost_centers WHERE "companyId" = ${company} ORDER BY code LIMIT 1`,
  ]).trim();
  const admin = psql([
    '-t',
    '-A',
    '-c',
    `SELECT id FROM public.users WHERE "companyId" = ${company} ORDER BY username LIMIT 1`,
  ]).trim();
  const costCenterValue = costCenter ? `'${costCenter}'` : 'NULL';
  const sql = `
    INSERT INTO contracts (id, "companyId", code, "titleAr", "customerId", "serviceItemId", "costCenterId",
                           "contractValue", "advanceAmount", "retentionPercent", "taxRatePercent", "startDate", status)
    SELECT gen_random_uuid(), ${company}, v.code, v.title, v.customer::uuid, '${service.id}', ${costCenterValue},
           v.value, v.advance, 5.0000, 14.0000, v.start_date::date, 'OPEN'
      FROM (VALUES ('CT-2026-01', 'تطوير مستودع الشركة', '${customerA.id}', 2400000.0000, 240000.0000, '2026-06-01'),
                   ('CT-2026-02', 'أعمال ترميم مبنى الإدارة', '${customerB.id}', 900000.0000, 90000.0000, '2026-08-15'))
             AS v(code, title, customer, value, advance, start_date)
     WHERE NOT EXISTS (
       SELECT 1 FROM contracts c WHERE c."companyId" = ${company} AND lower(c.code) = lower(v.code));
    INSERT INTO contract_variations (id, "contractId", "variationDate", amount, note, "createdBy")
    SELECT gen_random_uuid(), c.id, '2026-10-15', 60000.0000, 'أعمال إضافية بالموقع', '${admin}'
      FROM contracts c
     WHERE c."companyId" = ${company} AND c.code = 'CT-2026-01'
       AND NOT EXISTS (SELECT 1 FROM contract_variations v WHERE v."contractId" = c.id);
    INSERT INTO contract_claims (id, "contractId", "claimNo", "claimDate", "cumulativeWork", "previousWork",
                                 "periodWork", "advanceRecovery", retention, status, note, "preparedBy",
                                 "approvedBy", "approvedAt")
    SELECT gen_random_uuid(), c.id, v.claim_no, v.claim_date::date, v.cumulative, v.previous, v.period,
           v.advance_recovery, v.retention, v.status, v.note, '${admin}', '${admin}', v.approved_at::timestamptz
      FROM contracts c
      JOIN (VALUES (1, '2026-09-30', 480000.0000, 0.0000, 480000.0000, 48000.0000, 24000.0000, 'APPROVED', 'المستخلص الأول', '2026-10-02T09:00:00Z'),
                   (2, '2026-11-30', 900000.0000, 480000.0000, 420000.0000, 42000.0000, 21000.0000, 'APPROVED', 'المستخلص الثاني', '2026-12-02T09:00:00Z'))
             AS v(claim_no, claim_date, cumulative, previous, period, advance_recovery, retention, status, note, approved_at)
        ON true
     WHERE c."companyId" = ${company} AND c.code = 'CT-2026-01'
       AND NOT EXISTS (SELECT 1 FROM contract_claims k WHERE k."contractId" = c.id AND k."claimNo" = v.claim_no);
    INSERT INTO contract_retention_releases (id, "contractId", "releaseDate", amount, note, "createdBy")
    SELECT gen_random_uuid(), c.id, '2026-12-20', 45000.0000, 'صرف جزء من المحتجز بعد الاستلام', '${admin}'
      FROM contracts c
     WHERE c."companyId" = ${company} AND c.code = 'CT-2026-01'
       AND NOT EXISTS (SELECT 1 FROM contract_retention_releases r WHERE r."contractId" = c.id);
  `;
  psql([], { input: sql });
}

const SEEDERS = {
  agriculture: seedAgriculture,
  manufacturing: seedManufacturing,
  dairy: seedDairy,
  maintenance: seedMaintenance,
  contracting: seedContracting,
};

/// Contracting is the program's own module, not a package: it has no schema of
/// its own to migrate and no row to record in `plugins`. Its data is written
/// straight into the company the file is built for.
const CORE_MODULES = new Set(['contracting']);

ensureWarehouses();

for (const id of WANTED) {
  if (CORE_MODULES.has(id)) {
    const seeder = SEEDERS[id];
    if (!seeder) throw new Error(`no demo data is written for "${id}" yet`);
    seeder();
    console.log(`  ${id}: the program's own module, seeded`);
    continue;
  }
  const { schema, manifest } = installSchema(id);
  register(id, manifest);
  const seeder = SEEDERS[id];
  if (!seeder) throw new Error(`no demo data is written for "${id}" yet`);
  seeder();
  console.log(`  ${id} ${manifest.version}: schema ${schema} migrated and seeded`);
}

// What the screens should show after a restore, read back from the rows that
// were just written - the file's own numbers, not a list typed beside it.
const expectations = [];
if (WANTED.includes('agriculture')) {
  const row = psql(
    [
      '-t',
      '-A',
      '-F',
      '|',
      '-c',
      `SET kayan.company_id = ${companySetting};
       SELECT (SELECT count(*) FROM lands_all),
              (SELECT count(*) FROM cycles_all),
              (SELECT count(*) FROM cycle_expenses_all),
              (SELECT count(*) FROM cycle_harvests_all),
              (SELECT COALESCE(SUM(amount), 0)::numeric(19,4) FROM cycle_expenses_all)`,
    ],
    { searchPath: 'plugin_agriculture,public' },
  )
    .trim()
    .split('\n')
    .filter((line) => line.includes('|'))
    .pop();
  const [lands, cycles, expenses, harvests, expenseTotal] = row.split('|');
  expectations.push({
    addon: 'agriculture',
    screens: {
      'الأراضي': { rows: Number(lands) },
      'الدورات الزراعية': { rows: Number(cycles) },
      'مصروفات الدورة': { rows: Number(expenses), total: expenseTotal },
      'الحصاد': { rows: Number(harvests) },
    },
  });
}
if (WANTED.includes('manufacturing')) {
  const row = psql(
    [
      '-t',
      '-A',
      '-F',
      '|',
      '-c',
      `SET kayan.company_id = ${companySetting};
       SELECT (SELECT count(*) FROM recipes_all),
              (SELECT count(*) FROM recipe_lines_all),
              (SELECT count(*) FROM productions_all),
              (SELECT COALESCE(SUM(material_cost), 0)::numeric(19,4) FROM productions_all),
              (SELECT COALESCE(SUM(good_qty), 0)::numeric(18,4) FROM productions_all)`,
    ],
    { searchPath: 'plugin_manufacturing,public' },
  )
    .trim()
    .split('\n')
    .filter((line) => line.includes('|'))
    .pop();
  const [recipes, lines, runs, material, good] = row.split('|');
  expectations.push({
    addon: 'manufacturing',
    screens: {
      'وصفات التصنيع': { rows: Number(recipes), lines: Number(lines) },
      'عمليات الإنتاج': { rows: Number(runs), materialCost: material, goodQty: good },
    },
  });
}

if (WANTED.includes('dairy')) {
  const row = psql(
    [
      '-t',
      '-A',
      '-F',
      '|',
      '-c',
      `SET kayan.company_id = ${companySetting};
       SELECT (SELECT count(*) FROM animals_all),
              (SELECT count(*) FROM milkings_all),
              (SELECT COALESCE(SUM(quantity_l), 0)::numeric(12,3) FROM milkings_all),
              (SELECT count(*) FROM receptions_all),
              (SELECT count(*) FROM productions_all),
              (SELECT count(*) FROM outlet_sales_all),
              (SELECT COALESCE(SUM(total_amount), 0)::numeric(19,4) FROM outlet_sales_all)`,
    ],
    { searchPath: 'plugin_dairy,public' },
  )
    .trim()
    .split('\n')
    .filter((line) => line.includes('|'))
    .pop();
  const [animals, milkings, litres, receptions, productions, sales, salesTotal] = row.split('|');
  expectations.push({
    addon: 'dairy',
    screens: {
      'الحيوانات': { rows: Number(animals) },
      'الحلب': { rows: Number(milkings), litres },
      'استلام اللبن': { rows: Number(receptions) },
      'التصنيع': { rows: Number(productions) },
      'مبيعات المنافذ': { rows: Number(sales), total: salesTotal },
    },
  });
}
if (WANTED.includes('maintenance')) {
  const row = psql(
    [
      '-t',
      '-A',
      '-F',
      '|',
      '-c',
      `SET kayan.company_id = ${companySetting};
       SELECT (SELECT count(*) FROM devices_all),
              (SELECT count(*) FROM orders_all),
              (SELECT count(*) FROM service_lines_all),
              (SELECT count(*) FROM order_parts_all),
              (SELECT count(*) FROM part_moves_all),
              (SELECT COALESCE(SUM(amount), 0)::numeric(19,4) FROM service_lines_all)`,
    ],
    { searchPath: 'plugin_maintenance,public' },
  )
    .trim()
    .split('\n')
    .filter((line) => line.includes('|'))
    .pop();
  const [devices, orders, lines, parts, moves, servicesTotal] = row.split('|');
  expectations.push({
    addon: 'maintenance',
    screens: {
      'الأجهزة': { rows: Number(devices) },
      'أوامر الصيانة': { rows: Number(orders) },
      'بنود الخدمة': { rows: Number(lines), total: servicesTotal },
      'قطع الغيار': { rows: Number(parts) },
      'حركة القطع': { rows: Number(moves) },
    },
  });
}
if (WANTED.includes('contracting')) {
  const row = psql([
    '-t',
    '-A',
    '-F',
    '|',
    '-c',
    `SELECT (SELECT count(*) FROM contracts WHERE "companyId" = ${company}),
            (SELECT count(*) FROM contract_claims k JOIN contracts c ON c.id = k."contractId" WHERE c."companyId" = ${company}),
            (SELECT COALESCE(SUM(k."periodWork"), 0)::numeric(19,4) FROM contract_claims k JOIN contracts c ON c.id = k."contractId" WHERE c."companyId" = ${company}),
            (SELECT count(*) FROM contract_variations v JOIN contracts c ON c.id = v."contractId" WHERE c."companyId" = ${company}),
            (SELECT COALESCE(SUM(r.amount), 0)::numeric(19,4) FROM contract_retention_releases r JOIN contracts c ON c.id = r."contractId" WHERE c."companyId" = ${company})`,
  ])
    .trim()
    .split('\n')
    .filter((line) => line.includes('|'))
    .pop();
  const [contracts, claims, work, variations, retention] = row.split('|');
  expectations.push({
    module: 'contracting',
    screens: {
      'العقود': { rows: Number(contracts) },
      'المستخلصات': { rows: Number(claims), work },
      'أوامر التغيير': { rows: Number(variations) },
      'صرف المحتجز': { total: retention },
    },
  });
}

console.log(`DEMO-ADDONS ${JSON.stringify({ companyId, addons: WANTED, expectations })}`);
