import { Prisma } from '@prisma/client';

/**
 * Tables created by hand-written SQL migrations have no Prisma model, so the
 * model-driven backup list cannot see them (cheques, instalments, HR and
 * payroll, commissions, contracts, exchange rates, serial numbers, ...).
 * Left out, a company file silently lost them, and a restore failed on a
 * foreign key because those rows still pointed at items, customers and
 * invoices the restore was deleting.
 *
 * This file finds them in the live database, works out how each one reaches
 * the company, and gives the backup the SQL to read, clear and write them.
 */

type Sql = {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
};

export interface RawTableMeta {
  /// Every base table in the public schema.
  tables: string[];
  /// Tables that have a Prisma model (their backup is model-driven).
  modelled: Set<string>;
  /// Tables with a "companyId" column.
  withCompanyId: Set<string>;
  /// Single-column foreign keys: child table, its column, parent table.
  foreignKeys: Array<{ child: string; column: string; parent: string }>;
}

export interface RawTablePlan {
  table: string;
  /// SQL condition (using $1 for the company id) selecting this company's rows.
  where: string;
}

export interface RawPlanResult {
  /// Parents before children.
  plan: RawTablePlan[];
  /// Tables the backup cannot tie to a company; they are installation level.
  skipped: string[];
}

/// Tables that never belong to one company's books. Each has a reason.
export const RAW_INSTALLATION_LEVEL: Record<string, string> = {
  _prisma_migrations: 'the migration history of this installation',
  idempotency_records: 'short-lived request de-duplication records, not business data',
  installation_flags: 'flags describing this installation, not a company',
  backup_destinations: 'where this installation sends backups, not portable company data',
};

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function quote(name: string): string {
  if (!IDENT.test(name)) throw new Error(`Unexpected table or column name: ${name}`);
  return `"${name}"`;
}

/// Pure: decides which tables are backed up, how each one is found by company,
/// and the order they can be written in.
export function planRawTables(meta: RawTableMeta): RawPlanResult {
  const raw = meta.tables.filter(
    (table) => !meta.modelled.has(table) && !(table in RAW_INSTALLATION_LEVEL),
  );
  const rawSet = new Set(raw);
  const fkByChild = new Map<string, Array<{ column: string; parent: string }>>();
  for (const fk of meta.foreignKeys) {
    const list = fkByChild.get(fk.child) ?? [];
    list.push({ column: fk.column, parent: fk.parent });
    fkByChild.set(fk.child, list);
  }

  const whereCache = new Map<string, string | null>();
  const resolve = (table: string, seen: Set<string>): string | null => {
    if (whereCache.has(table)) return whereCache.get(table) ?? null;
    if (meta.withCompanyId.has(table)) {
      const own = `${quote(table)}."companyId" = $1::uuid`;
      whereCache.set(table, own);
      return own;
    }
    if (seen.has(table)) return null;
    seen.add(table);
    let found: string | null = null;
    for (const fk of fkByChild.get(table) ?? []) {
      if (fk.parent === table) continue;
      const parentWhere = resolve(fk.parent, seen);
      if (parentWhere === null) continue;
      found = `${quote(table)}.${quote(fk.column)} IN (SELECT ${quote(fk.parent)}."id" FROM ${quote(fk.parent)} WHERE ${parentWhere})`;
      break;
    }
    seen.delete(table);
    whereCache.set(table, found);
    return found;
  };

  const planned: RawTablePlan[] = [];
  const skipped: string[] = [];
  for (const table of raw) {
    const where = resolve(table, new Set());
    if (where === null) skipped.push(table);
    else planned.push({ table, where });
  }

  // Parents first, using the foreign keys between the planned tables.
  const names = new Set(planned.map((entry) => entry.table));
  const deps = new Map<string, Set<string>>();
  for (const entry of planned) {
    const needs = new Set<string>();
    for (const fk of fkByChild.get(entry.table) ?? []) {
      if (fk.parent !== entry.table && names.has(fk.parent)) needs.add(fk.parent);
    }
    deps.set(entry.table, needs);
  }
  const ordered: RawTablePlan[] = [];
  const done = new Set<string>();
  let remaining = [...planned].sort((a, b) => a.table.localeCompare(b.table));
  while (remaining.length > 0) {
    const ready = remaining.filter((entry) => [...(deps.get(entry.table) ?? [])].every((d) => done.has(d)));
    if (ready.length === 0) {
      // A cycle: write the rest in name order rather than refuse to back up.
      ordered.push(...remaining);
      break;
    }
    for (const entry of ready) {
      ordered.push(entry);
      done.add(entry.table);
    }
    remaining = remaining.filter((entry) => !done.has(entry.table));
  }
  void rawSet;
  return { plan: ordered, skipped: skipped.sort() };
}

export async function loadRawTableMeta(client: Sql): Promise<RawTableMeta> {
  const tables = await client.$queryRawUnsafe<Array<{ name: string }>>(
    `SELECT table_name::text AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`,
  );
  const withCompany = await client.$queryRawUnsafe<Array<{ name: string }>>(
    `SELECT c.table_name::text AS name FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = current_schema() AND c.column_name = 'companyId'`,
  );
  const fks = await client.$queryRawUnsafe<Array<{ child: string; col: string; parent: string }>>(
    `SELECT cl.relname::text AS child, a.attname::text AS col, pl.relname::text AS parent
       FROM pg_constraint c
       JOIN pg_class cl ON cl.oid = c.conrelid
       JOIN pg_class pl ON pl.oid = c.confrelid
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.contype = 'f' AND array_length(c.conkey, 1) = 1
        AND c.connamespace = current_schema()::regnamespace`,
  );
  const modelled = new Set(
    Prisma.dmmf.datamodel.models.map((model) => model.dbName ?? model.name),
  );
  return {
    tables: (tables ?? []).map((row) => row.name).filter((name) => typeof name === 'string'),
    modelled,
    withCompanyId: new Set((withCompany ?? []).map((row) => row.name).filter((name) => typeof name === 'string')),
    foreignKeys: (fks ?? []).filter((row) => typeof row.child === 'string').map((row) => ({ child: row.child, column: row.col, parent: row.parent })),
  };
}

export async function discoverRawPlan(client: Sql): Promise<RawPlanResult> {
  return planRawTables(await loadRawTableMeta(client));
}

/// Rows as plain JSON. Numbers become text so money and counters survive the
/// trip through a JSON file without rounding; PostgreSQL reads the text back
/// into the right column type.
export async function readRawRows(
  client: Sql,
  entry: RawTablePlan,
  companyId: string,
): Promise<Array<Record<string, unknown>>> {
  const rows = await client.$queryRawUnsafe<Array<{ r: Record<string, unknown> }>>(
    `SELECT (SELECT jsonb_object_agg(e.key, CASE WHEN jsonb_typeof(e.value) = 'number' THEN to_jsonb(e.value #>> '{}') ELSE e.value END)
               FROM jsonb_each(to_jsonb(${quote(entry.table)})) e) AS r
       FROM ${quote(entry.table)} WHERE ${entry.where}`,
    companyId,
  );
  return rows.map((row) => row.r);
}

export async function countRawRows(client: Sql, entry: RawTablePlan, companyId: string): Promise<number> {
  const rows = await client.$queryRawUnsafe<Array<{ n: bigint | number }>>(
    `SELECT count(*) AS n FROM ${quote(entry.table)} WHERE ${entry.where}`,
    companyId,
  );
  return Number(rows[0]?.n ?? 0);
}

export async function deleteRawRows(client: Sql, entry: RawTablePlan, companyId: string): Promise<void> {
  await client.$executeRawUnsafe(`DELETE FROM ${quote(entry.table)} WHERE ${entry.where}`, companyId);
}

export async function insertRawRows(
  client: Sql,
  table: string,
  rows: Array<Record<string, unknown>>,
): Promise<number> {
  let written = 0;
  for (let at = 0; at < rows.length; at += 500) {
    const chunk = rows.slice(at, at + 500);
    written += await client.$executeRawUnsafe(
      `INSERT INTO ${quote(table)} SELECT * FROM jsonb_populate_recordset(NULL::${quote(table)}, $1::jsonb)`,
      JSON.stringify(chunk),
    );
  }
  return written;
}
