import { createHash } from 'node:crypto';

/**
 * Agriculture add-on data for the large demo company: lands, crop cycles,
 * what each cycle cost, and what came off it.
 *
 * The add-on owns its own tables (`plugin_agriculture.*`) and its own rules:
 *   - a cycle's total cost is the sum of its own expense rows;
 *   - a cycle's harvested quantity is the sum of its harvest rows;
 *   - its unit cost is the cost over what came off the land;
 *   - a harvested cycle has a harvest date on or after the day it was planted;
 *   - every date is in the past, because a file dated in the future stops the
 *     licence.
 * The rows below are written to satisfy those rules, and the proof restores the
 * file and reads them back rather than trusting this comment.
 *
 * Deterministic: the same seed gives the same rows, so a proof can compare two
 * runs of the same file.
 */

const DAY = 86400000;

const iso = (date) => new Date(date).toISOString();
const dayOf = (date) => new Date(date).toISOString().slice(0, 10);
const money = (value) => Number(value).toFixed(4);
const qty = (value) => Number(value).toFixed(4);

/// The kinds the add-on's expense table allows, in the order a cycle usually
/// spends them: seed first, then labour and water, then the rest.
const KINDS = ['SEEDS', 'LABOR', 'WATER', 'FERTILIZER', 'EQUIPMENT', 'OTHER'];

const LAND_NAMES = [
  'أرض الغربية — قطعة ١',
  'أرض الغربية — قطعة ٢',
  'أرض البحيرة الشرقية',
  'أرض المنوفية — الحوض الكبير',
  'أرض الشرقية — القطعة الشمالية',
  'أرض الدقهلية — الحوض الصغير',
];

/// Crops the company already carries as items, so a harvest names a real item
/// the store can hold. Falls back to whatever items the caller passes.
const CROP_HINTS = ['قمح', 'ذرة', 'أرز', 'قطن', 'برسيم', 'طماطم', 'بطاطس', 'بصل'];

export function buildAgriculture({
  companyId,
  items = [],
  adminId = null,
  seed = 20261231,
  firstDay,
  lastDay,
  lands = 6,
  cyclesPerLand = 3,
}) {
  let state = seed >>> 0;
  const rnd = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const between = (min, max) => min + Math.floor(rnd() * (max - min + 1));

  const crops = items.filter((item) => CROP_HINTS.some((hint) => `${item.nameAr ?? ''}${item.nameEn ?? ''}`.includes(hint)));
  const cropPool = crops.length > 0 ? crops : items;
  if (cropPool.length === 0) throw new Error('agriculture: no items to harvest');

  const start = new Date(firstDay).getTime();
  const end = new Date(lastDay).getTime();
  // The cycles have to finish before the file's last day: a cycle harvested
  // tomorrow would date the file in the future.
  const span = Math.max(1, end - start - 45 * DAY);

  const lands_all = [];
  const cycles_all = [];
  const cycle_expenses_all = [];
  const cycle_harvests_all = [];

  for (let l = 0; l < lands; l++) {
    const landId = stableUuid(`land-${l}`);
    lands_all.push({
      id: landId,
      company_id: companyId,
      name_ar: LAND_NAMES[l % LAND_NAMES.length] + (l >= LAND_NAMES.length ? ` (${Math.floor(l / LAND_NAMES.length) + 1})` : ''),
      area: qty(between(3, 40) + 0.25),
      area_unit: 'فدان',
      notes: null,
      created_at: iso(start),
      created_by: adminId,
    });

    for (let c = 0; c < cyclesPerLand; c++) {
      const cycleId = stableUuid(`cycle-${l}-${c}`);
      const crop = cropPool[(l * cyclesPerLand + c) % cropPool.length];
      const planted = new Date(start + Math.floor((span / (cyclesPerLand + 1)) * (c + 1)) + between(0, 20) * DAY);
      const cycleLength = between(95, 150);
      const harvested = new Date(Math.min(planted.getTime() + cycleLength * DAY, end - 5 * DAY));
      const area = Number(lands_all[lands_all.length - 1].area);

      // What the cycle cost, spread across the season rather than all on day one.
      let cost = 0;
      const expenseCount = between(4, 7);
      for (let e = 0; e < expenseCount; e++) {
        const kind = KINDS[e % KINDS.length];
        const amount = Math.round((area * between(900, 4200)) / 25) * 25;
        cost += amount;
        const when = new Date(planted.getTime() + Math.floor(((harvested.getTime() - planted.getTime()) / expenseCount) * e) + between(0, 6) * DAY);
        cycle_expenses_all.push({
          id: stableUuid(`expense-${l}-${c}-${e}`),
          company_id: companyId,
          cycle_id: cycleId,
          kind,
          description: `${kind === 'SEEDS' ? 'تقاوي' : kind === 'LABOR' ? 'عمالة' : kind === 'WATER' ? 'ري' : kind === 'FERTILIZER' ? 'تسميد' : kind === 'EQUIPMENT' ? 'معدات' : 'مصاريف أخرى'} — ${crop.nameAr ?? crop.nameEn}`,
          amount: money(amount),
          expense_date: dayOf(when),
          created_at: iso(when),
          created_by: adminId,
        });
      }

      // What came off the land: one or two pickings, each its own row, the way
      // a field picked over several days is recorded.
      const pickings = between(1, 2);
      let harvestedQty = 0;
      for (let h = 0; h < pickings; h++) {
        const amount = Math.round(area * between(60, 140) * 10) / 10;
        harvestedQty += amount;
        const when = new Date(harvested.getTime() - (pickings - 1 - h) * between(1, 5) * DAY);
        cycle_harvests_all.push({
          id: stableUuid(`harvest-${l}-${c}-${h}`),
          company_id: companyId,
          cycle_id: cycleId,
          item_id: crop.id,
          item_name: crop.nameAr ?? crop.nameEn ?? 'حصاد',
          quantity: qty(amount),
          harvest_date: dayOf(when),
          stock_document_id: null,
          stock_document: null,
          created_at: iso(when),
          created_by: adminId,
        });
      }

      cycles_all.push({
        id: cycleId,
        company_id: companyId,
        number: `AG-${String(l * cyclesPerLand + c + 1).padStart(4, '0')}`,
        land_id: landId,
        land_name: lands_all[lands_all.length - 1].name_ar,
        crop_item_id: crop.id,
        crop_code: crop.code ?? null,
        crop_name: crop.nameAr ?? crop.nameEn ?? 'محصول',
        planted_on: dayOf(planted),
        expected_harvest_on: dayOf(new Date(planted.getTime() + cycleLength * DAY)),
        status: 'HARVESTED',
        notes: null,
        total_cost: money(cost),
        harvested_qty: qty(harvestedQty),
        unit_cost: money(harvestedQty > 0 ? cost / harvestedQty : 0),
        created_at: iso(planted),
        created_by: adminId,
      });
    }
  }

  return {
    'plugin_agriculture.lands_all': lands_all,
    'plugin_agriculture.cycles_all': cycles_all,
    'plugin_agriculture.cycle_expenses_all': cycle_expenses_all,
    'plugin_agriculture.cycle_harvests_all': cycle_harvests_all,
    'plugin_agriculture.number_series_all': [
      { company_id: companyId, name: 'cycles', last_value: cycles_all.length },
    ],
    'plugin_agriculture.settings_all': [
      { company_id: companyId, harvest_at_cost: false, labor_account: null, water_account: null, equipment_account: null, seeds_account: null, other_account: null, updated_at: iso(end) },
    ],
  };
}

/// A uuid that is stable for a name, so two runs of the same file agree.
export function stableUuid(name) {
  const hex = createHash('sha256').update(name).digest('hex').slice(0, 32).split('');
  // Version 4, variant 8: the same shape the program's own uuids have.
  hex[12] = '4';
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const text = hex.join('');
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
}
