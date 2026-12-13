import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';

/**
 * The add-on's own door to PostgreSQL.
 *
 * It is deliberately a second, small pool rather than the Prisma client: an
 * add-on's tables are not Prisma models, its migrations are several statements
 * in one file, and every query has to run with the add-on's schema first on
 * `search_path` so that `select * from boms` can only ever mean
 * `plugin_manufacturing.boms` - never a core table with the same name.
 *
 * The connection string is the same one the program uses. It is read from the
 * environment and never logged.
 */
export interface PluginQuery {
  /** Parameterised query; returns rows. */
  rows<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  /** Parameterised statement; returns the number of affected rows. */
  run(text: string, params?: unknown[]): Promise<number>;
}

const SCHEMA_PATTERN = /^plugin_[a-z][a-z0-9_]{1,40}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The company an add-on's queries are answered for.
 *
 * Every add-on table is exposed to the add-on through a view that filters on
 * this value, so an add-on cannot read, change or delete another company's rows
 * even if one of its statements forgets to ask - and an insert that names no
 * company lands on the company making the request. The value comes from the
 * signed-in session, never from the request, and it is validated here because
 * it is interpolated into a `SET` statement.
 */
export function pluginCompanyId(companyId: string): string {
  const id = String(companyId ?? '').trim();
  if (!UUID_PATTERN.test(id)) {
    throw new Error(`Refusing an add-on request without a company: ${JSON.stringify(companyId)}`);
  }
  return id;
}

export function pluginSchemaName(pluginId: string): string {
  const schema = `plugin_${pluginId.replace(/-/g, '_')}`;
  if (!SCHEMA_PATTERN.test(schema)) {
    throw new Error(`Refusing an add-on schema name that is not a plain identifier: ${schema}`);
  }
  return schema;
}

@Injectable()
export class PluginDatabase implements OnModuleDestroy {
  private readonly logger = new Logger('PluginDatabase');
  private pool: Pool | null = null;

  private connection(): Pool {
    if (this.pool) return this.pool;
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error(
        'DATABASE_URL is not set, so no add-on can reach its own tables. ' +
          'Point it at the PostgreSQL database this installation uses.',
      );
    }
    this.pool = new Pool({ connectionString, max: 4, application_name: 'kayan-plugins' });
    this.pool.on('error', (error) => this.logger.error(`Add-on database connection failed: ${error.message}`));
    return this.pool;
  }

  async onModuleDestroy(): Promise<void> {
    const pool = this.pool;
    this.pool = null;
    if (pool) await pool.end().catch(() => undefined);
  }

  /** Runs `fn` inside a transaction whose `search_path` starts at the add-on's schema. */
  async withSchema<T>(pluginId: string, companyId: string, fn: (query: PluginQuery) => Promise<T>): Promise<T> {
    const schema = pluginSchemaName(pluginId);
    const company = pluginCompanyId(companyId);
    const client = await this.connection().connect();
    try {
      await client.query('BEGIN');
      // Identifiers cannot be parameters; the name is validated by pluginSchemaName above.
      await client.query(`SET LOCAL search_path TO "${schema}", public`);
      // The company every filtered view in that schema answers for. Local to
      // this transaction, so a pooled connection cannot carry it to the next
      // company's request.
      await client.query(`SET LOCAL kayan.company_id = '${company}'`);
      const result = await fn(wrap(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** One statement outside a transaction. Used for reads. */
  async read<T = Record<string, unknown>>(
    pluginId: string,
    companyId: string,
    text: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    return this.withSchema(pluginId, companyId, (query) => query.rows<T>(text, params));
  }

  async createSchema(pluginId: string): Promise<void> {
    const schema = pluginSchemaName(pluginId);
    await this.connection().query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
  }

  async dropSchema(pluginId: string): Promise<void> {
    const schema = pluginSchemaName(pluginId);
    await this.connection().query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  }

  async schemaExists(pluginId: string): Promise<boolean> {
    const schema = pluginSchemaName(pluginId);
    const result = await this.connection().query('SELECT 1 FROM information_schema.schemata WHERE schema_name = $1', [schema]);
    return result.rowCount === 1;
  }

  /**
   * Applies migration files in order inside the add-on's own schema.
   *
   * Same discipline as the program's own migrations: a file already recorded
   * is skipped, a file whose checksum changed after it was applied stops the
   * install instead of quietly doing something else, and each file runs in its
   * own transaction so a failure leaves the schema exactly as it was.
   */
  async applyMigrations(
    pluginId: string,
    migrations: { name: string; sql: string }[],
  ): Promise<{ applied: string[]; skipped: string[] }> {
    const schema = pluginSchemaName(pluginId);
    await this.createSchema(pluginId);
    const client = await this.connection().connect();
    try {
      await client.query(`SET search_path TO "${schema}", public`);
      await client.query(
        `CREATE TABLE IF NOT EXISTS "_plugin_migrations" (
           name TEXT PRIMARY KEY,
           checksum TEXT NOT NULL,
           applied_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
         )`,
      );
      const recorded = await client.query<{ name: string; checksum: string }>(
        'SELECT name, checksum FROM "_plugin_migrations"',
      );
      const byName = new Map(recorded.rows.map((row) => [row.name, row.checksum]));

      const applied: string[] = [];
      const skipped: string[] = [];
      for (const migration of [...migrations].sort((a, b) => a.name.localeCompare(b.name))) {
        const checksum = checksumOf(migration.sql);
        const previous = byName.get(migration.name);
        if (previous) {
          if (previous !== checksum) {
            throw new Error(
              `ملف ترحيل الإضافة ${migration.name} اتغيّر بعد ما اترحّل على قاعدة البيانات. ` +
                'الإصلاح: اطلب من المورّد حزمة بنفس المحتوى الأصلي أو بترحيل جديد باسم جديد، ولا تحاول تركيب هذه النسخة.',
            );
          }
          skipped.push(migration.name);
          continue;
        }
        await client.query('BEGIN');
        try {
          await client.query(migration.sql);
          await client.query('INSERT INTO "_plugin_migrations" (name, checksum) VALUES ($1, $2)', [
            migration.name,
            checksum,
          ]);
          await client.query('COMMIT');
          applied.push(migration.name);
        } catch (error) {
          await client.query('ROLLBACK').catch(() => undefined);
          const detail = (error as Error).message;
          throw new Error(
            `ترحيل الإضافة ${migration.name} فشل، وتم الرجوع عنه بالكامل (${detail}). ` +
              'الإصلاح: صحّح ملف الترحيل في الحزمة وأعد التركيب؛ قاعدة البيانات رجعت لحالتها قبل المحاولة.',
          );
        }
      }
      return { applied, skipped };
    } finally {
      client.release();
    }
  }
}

function wrap(client: PoolClient): PluginQuery {
  return {
    async rows<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
      const result = await client.query(text, params as unknown[]);
      return result.rows as T[];
    },
    async run(text: string, params: unknown[] = []): Promise<number> {
      const result = await client.query(text, params as unknown[]);
      return result.rowCount ?? 0;
    },
  };
}

function checksumOf(sql: string): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createHash } = require('node:crypto') as typeof import('node:crypto');
  return createHash('sha256').update(sql, 'utf8').digest('hex');
}
