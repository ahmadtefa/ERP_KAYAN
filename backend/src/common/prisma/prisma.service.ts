import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { guardAdapterTransactions } from './transaction-lifetime';
import { PrismaClient } from '@prisma/client';
import { API_APPLICATION_NAME } from '../maintenance/process-identity';

/**
 * Builds the PostgreSQL driver adapter the client runs on.
 *
 * The client is generated with the engine-less `queryCompiler` runtime, so it
 * needs a driver adapter instead of the native query engine. That removes a
 * binary that used to be copied (and sometimes lost by antivirus software)
 * next to the program, and it is exactly the same `pg` driver the engine used
 * underneath. The connection string is read once, from the environment, and
 * never logged.
 */
class TransactionSafePg extends PrismaPg {
  override async connect() {
    return guardAdapterTransactions(await super.connect());
  }
}

export function createPgAdapter(): PrismaPg {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      'DATABASE_URL is not set. Point it at the PostgreSQL database this ' +
        'installation should use, for example ' +
        'postgresql://user:password@localhost:5432/kayan',
    );
  }
  // Unset uses 20 (the driver default of 10 is too small for 50 people working at once). PG_POOL_MAX changes it for a server
  // sized for it; keep it within the database's max_connections together with
  // BARRIER_POOL_MAX, since every API process uses both pools.
  const configured = Number(process.env.PG_POOL_MAX);
  const max = Number.isInteger(configured) && configured >= 1 && configured <= 500 ? configured : 20;
  return new TransactionSafePg({ connectionString, application_name: API_APPLICATION_NAME, max,
    // A request that cannot get a connection fails after 20 seconds with a clear error instead of waiting for ever.
    connectionTimeoutMillis: 20_000 });
}

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor() {
    super({ adapter: createPgAdapter() });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
