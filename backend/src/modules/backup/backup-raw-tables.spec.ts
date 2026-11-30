import { planRawTables } from './backup-raw-tables';

const meta = () => ({
  tables: ['items', 'sales_invoices', 'cheque_events', 'cheques', 'serial_events', 'serial_units', 'idempotency_records', 'orphan_notes', 'invoice_extras', '_prisma_migrations'],
  modelled: new Set(['items', 'sales_invoices']),
  withCompanyId: new Set(['items', 'sales_invoices', 'cheques', 'serial_units', 'idempotency_records']),
  foreignKeys: [
    { child: 'cheque_events', column: 'chequeId', parent: 'cheques' },
    { child: 'serial_events', column: 'serialId', parent: 'serial_units' },
    { child: 'serial_units', column: 'itemId', parent: 'items' },
    { child: 'invoice_extras', column: 'invoiceId', parent: 'sales_invoices' },
  ],
});

describe('planRawTables', () => {
  it('covers hand-made tables and leaves out installation-level and model-driven ones', () => {
    const { plan, skipped } = planRawTables(meta());
    const names = plan.map((entry) => entry.table);
    expect(names.sort()).toEqual(['cheque_events', 'cheques', 'invoice_extras', 'serial_events', 'serial_units']);
    expect(skipped).toEqual(['orphan_notes']);
  });

  it('writes parents before children', () => {
    const names = planRawTables(meta()).plan.map((entry) => entry.table);
    expect(names.indexOf('cheques')).toBeLessThan(names.indexOf('cheque_events'));
    expect(names.indexOf('serial_units')).toBeLessThan(names.indexOf('serial_events'));
  });

  it('finds a company directly or through a parent, always with the company id as $1', () => {
    const plan = planRawTables(meta()).plan;
    const where = (table: string) => plan.find((entry) => entry.table === table)!.where;
    expect(where('cheques')).toBe('"cheques"."companyId" = $1::uuid');
    expect(where('cheque_events')).toContain('"chequeId" IN (SELECT "cheques"."id" FROM "cheques" WHERE "cheques"."companyId" = $1::uuid)');
    expect(where('invoice_extras')).toContain('FROM "sales_invoices" WHERE "sales_invoices"."companyId" = $1::uuid');
  });

  it('refuses an unsafe table name instead of building SQL from it', () => {
    const bad = meta();
    bad.tables.push('x"; drop table items; --');
    bad.withCompanyId.add('x"; drop table items; --');
    expect(() => planRawTables(bad)).toThrow(/Unexpected table/);
  });
});
