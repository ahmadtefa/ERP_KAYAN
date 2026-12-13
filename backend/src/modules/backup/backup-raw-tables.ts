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
  /**
   * Every base table the backup carries: the public schema's, and the tables of
   * the installed add-ons. A public table is named as it is; an add-on's table
   * is named with its schema (`plugin_agriculture.cycles_all`), because two
   * add-ons may each keep a table of the same name and they are not the same
   * table.
   */
  tables: string[];
  /// Tables that have a Prisma model (their backup is model-driven).
  modelled: Set<string>;
  /// Tables with a "companyId" column.
  withCompanyId: Set<string>;
  /// Single-column foreign keys: child table, its column, parent table.
  foreignKeys: Array<{ child: string; column: string; parent: string }>;
  /**
   * The column that carries the company, for every table that has one. The
   * program's own tables use "companyId"; an add-on's tables use "company_id",
   * because that is what the add-on's schema and its views are built on.
   */
  companyColumn?: Map<string, string>;
}

export interface RawTablePlan {
  table: string;
  /// SQL condition (using $1 for the company id) selecting this company's rows.
  where: string;
  /**
   * The column this table keeps the company in, when it keeps one. A restore
   * rewrites it to the company the file is being restored into, which is what
   * makes an add-on's rows land in the right company instead of the one they
   * were exported from.
   */
  companyColumn?: string;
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

/**
 * Quotes a table or column name for SQL. A table an add-on owns arrives as
 * `schema.table`, and both halves are checked and quoted separately: the name
 * comes from the live catalogue, but a name that is interpolated into SQL is
 * still validated rather than trusted.
 */
function quote(name: string): string {
  const parts = name.split('.');
  if (parts.length > 2) throw new Error(`Unexpected table or column name: ${name}`);
  for (const part of parts) {
    if (!IDENT.test(part)) throw new Error(`Unexpected table or column name: ${name}`);
  }
  return parts.map((part) => `"${part}"`).join('.');
}

/**
 * The FROM clause for a table. An add-on's table is schema-qualified, and a
 * qualified name cannot also be used as the qualifier of its own columns
 * (`"schema"."table"."column"` is not valid SQL), so it is given a short alias -
 * its own table name, which cannot collide with anything else in the statement.
 */
function fromClause(table: string): string {
  return table.includes('.') ? `${quote(table)} AS ${quote(table.split('.')[1])}` : quote(table);
}

/** The prefix a column of this table is named with. */
function qualifier(table: string): string {
  return table.includes('.') ? quote(table.split('.')[1]) : quote(table);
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

  const companyColumnOf = (table: string): string | null => {
    const named = meta.companyColumn?.get(table);
    if (named) return named;
    return meta.withCompanyId.has(table) ? 'companyId' : null;
  };

  const whereCache = new Map<string, string | null>();
  const resolve = (table: string, seen: Set<string>): string | null => {
    if (whereCache.has(table)) return whereCache.get(table) ?? null;
    const companyColumn = companyColumnOf(table);
    if (companyColumn) {
      const own = `${qualifier(table)}.${quote(companyColumn)} = $1::uuid`;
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
      found = `${qualifier(table)}.${quote(fk.column)} IN (SELECT ${qualifier(fk.parent)}."id" FROM ${fromClause(fk.parent)} WHERE ${parentWhere})`;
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
    else {
      const companyColumn = companyColumnOf(table);
      planned.push(companyColumn ? { table, where, companyColumn } : { table, where });
    }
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

/**
 * The schemas a company's backup carries: the program's own, and one per
 * installed add-on (`plugin_<id>`). An add-on's data lives in its own schema, so
 * a backup that only looked at the public schema left it behind - the add-on's
 * work would be gone on restore and nobody would be told.
 */
const ADDON_SCHEMA = String.raw`plugin\_%`;

function tableKey(schema: string, name: string, publicSchema: string): string {
  return schema === publicSchema ? name : `${schema}.${name}`;
}

export async function loadRawTableMeta(client: Sql): Promise<RawTableMeta> {
  const tables = await client.$queryRawUnsafe<Array<{ schema: string; name: string }>>(
    `SELECT t.table_schema::text AS schema, t.table_name::text AS name
       FROM information_schema.tables t
      WHERE (t.table_schema = current_schema() OR t.table_schema LIKE '${ADDON_SCHEMA}')
        AND t.table_type = 'BASE TABLE'`,
  );
  // The company column: the program's tables call it "companyId", an add-on's
  // tables call it "company_id". Both mean the same thing to a backup.
  const withCompany = await client.$queryRawUnsafe<Array<{ schema: string; name: string; column: string }>>(
    `SELECT c.table_schema::text AS schema, c.table_name::text AS name, c.column_name::text AS column
       FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE (c.table_schema = current_schema() OR c.table_schema LIKE '${ADDON_SCHEMA}')
        AND (c.column_name = 'companyId' OR c.column_name = 'company_id')`,
  );
  const fks = await client.$queryRawUnsafe<
    Array<{ child_schema: string; child: string; col: string; parent_schema: string; parent: string }>
  >(
    `SELECT ncl.nspname::text AS child_schema, cl.relname::text AS child, a.attname::text AS col,
            npl.nspname::text AS parent_schema, pl.relname::text AS parent
       FROM pg_constraint c
       JOIN pg_class cl ON cl.oid = c.conrelid
       JOIN pg_namespace ncl ON ncl.oid = cl.relnamespace
       JOIN pg_class pl ON pl.oid = c.confrelid
       JOIN pg_namespace npl ON npl.oid = pl.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.contype = 'f' AND array_length(c.conkey, 1) = 1
        AND (ncl.nspname = current_schema() OR ncl.nspname LIKE '${ADDON_SCHEMA}')`,
  );
  const modelled = new Set(
    Prisma.dmmf.datamodel.models.map((model) => model.dbName ?? model.name),
  );
  const current = await client.$queryRawUnsafe<Array<{ name: string }>>(`SELECT current_schema()::text AS name`);
  const publicSchema = String(current?.[0]?.name ?? 'public');
  const key = (schema: string, name: string) => tableKey(schema, name, publicSchema);
  const companyColumn = new Map<string, string>();
  for (const row of withCompany ?? []) {
    if (typeof row.name === 'string') companyColumn.set(key(row.schema, row.name), row.column);
  }
  return {
    tables: (tables ?? []).map((row) => key(row.schema, row.name)).filter((name) => typeof name === 'string'),
    modelled,
    withCompanyId: new Set(
      [...companyColumn.entries()].filter(([, column]) => column === 'companyId').map(([table]) => table),
    ),
    companyColumn,
    foreignKeys: (fks ?? [])
      .filter((row) => typeof row.child === 'string')
      .map((row) => ({
        child: key(row.child_schema, row.child),
        column: row.col,
        parent: key(row.parent_schema, row.parent),
      })),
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
               FROM jsonb_each(to_jsonb(${qualifier(entry.table)})) e) AS r
       FROM ${fromClause(entry.table)} WHERE ${entry.where}`,
    companyId,
  );
  return rows.map((row) => row.r);
}

export async function countRawRows(client: Sql, entry: RawTablePlan, companyId: string): Promise<number> {
  const rows = await client.$queryRawUnsafe<Array<{ n: bigint | number }>>(
    `SELECT count(*) AS n FROM ${fromClause(entry.table)} WHERE ${entry.where}`,
    companyId,
  );
  return Number(rows[0]?.n ?? 0);
}

export async function deleteRawRows(client: Sql, entry: RawTablePlan, companyId: string): Promise<void> {
  await client.$executeRawUnsafe(`DELETE FROM ${fromClause(entry.table)} WHERE ${entry.where}`, companyId);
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
