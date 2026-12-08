import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';

/**
 * Whether the database this installation actually runs on has the trigram
 * indexes that make the search boxes fast.
 *
 * The indexes live in a migration that creates the `pg_trgm` extension. That
 * extension is part of PostgreSQL's contrib modules, and a PostgreSQL build
 * without contrib - a bare compiled server, or the embedded engine the test
 * suites use - cannot create it. The migration therefore skips the indexes
 * rather than refusing to run, which is right for the schema but silent for
 * the installation: search keeps working and quietly reads whole tables.
 *
 * This is the answer to "is it actually fast here?", read from the catalogue
 * rather than assumed from the migration having run.
 */
export interface SearchIndexStatus {
  /** The `pg_trgm` extension exists in this database. */
  trigram: boolean;
  /** How many indexes are defined with trigram operators. */
  indexes: number;
  /** True only when the text search is genuinely indexed. */
  ready: boolean;
}

@Injectable()
export class SearchIndexStatusService implements OnApplicationBootstrap {
  private readonly logger = new Logger('SearchIndexes');

  constructor(private readonly prisma: PrismaService) {}

  async read(): Promise<SearchIndexStatus> {
    const [row] = await this.prisma.$queryRaw<Array<{ trigram: boolean; indexes: number }>>(Prisma.sql`
      SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm')      AS trigram,
             (SELECT count(*) FROM pg_indexes
               WHERE indexdef LIKE '%gin_trgm_ops%')::int                       AS indexes
    `);
    const trigram = row?.trigram === true;
    const indexes = Number(row?.indexes ?? 0);
    return { trigram, indexes, ready: trigram && indexes > 0 };
  }

  /**
   * One line in the startup log, because a slow search box is otherwise
   * diagnosed from a screenshot weeks later.
   */
  async onApplicationBootstrap(): Promise<void> {
    let status: SearchIndexStatus;
    try {
      status = await this.read();
    } catch (error) {
      this.logger.warn(
        `Search indexes: could not be read (${error instanceof Error ? error.message : String(error)}). Search still works; it may read whole tables.`,
      );
      return;
    }
    if (status.ready) {
      this.logger.log(
        `Search indexes: enabled - pg_trgm is installed and ${status.indexes} trigram indexes are in place, so the search boxes use them.`,
      );
      return;
    }
    this.logger.warn(
      status.trigram
        ? 'Search indexes: NOT enabled - pg_trgm is installed but no trigram index exists. Re-run the database migrations (they create them). Until then the search boxes read whole tables.'
        : 'Search indexes: NOT enabled - this PostgreSQL has no pg_trgm extension (contrib modules), so the trigram indexes could not be created. Search works but reads whole tables. Install the PostgreSQL contrib package on this server, then re-run the migrations.',
    );
  }
}
