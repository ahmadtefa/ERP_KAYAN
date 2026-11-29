import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface IdempotencyRow {
  route: string;
  requestHash: string;
  state: 'IN_PROGRESS' | 'DONE';
  responseCode: number | null;
  responseBody: unknown;
  ageSeconds: number;
}

export interface IdempotencyStorage {
  /** Inserts an IN_PROGRESS record; false when the key already exists. */
  claim(companyId: string, userId: string, key: string, route: string, hash: string): Promise<boolean>;
  find(companyId: string, userId: string, key: string): Promise<IdempotencyRow | null>;
  /** Replaces a record that has been IN_PROGRESS for longer than [staleSeconds]. */
  takeOver(companyId: string, userId: string, key: string, route: string, hash: string, staleSeconds: number): Promise<boolean>;
  complete(companyId: string, userId: string, key: string, code: number, body: unknown): Promise<void>;
  release(companyId: string, userId: string, key: string): Promise<void>;
  /** Drops records older than 24 hours (at most [limit] per call). */
  purge(limit: number): Promise<void>;
}

@Injectable()
export class IdempotencyStore implements IdempotencyStorage {
  constructor(private readonly prisma: PrismaService) {}

  async claim(companyId: string, userId: string, key: string, route: string, hash: string): Promise<boolean> {
    // An expired record under the same key is dropped first, so the key is reusable after 24 hours.
    await this.prisma.$queryRaw(Prisma.sql`
      DELETE FROM idempotency_records
      WHERE "companyId" = ${companyId}::uuid AND "userId" = ${userId}::uuid AND "key" = ${key}
        AND "createdAt" < now() - interval '24 hours' RETURNING 1 AS gone`);
    const rows = await this.prisma.$queryRaw<unknown[]>(Prisma.sql`
      INSERT INTO idempotency_records ("companyId", "userId", "key", "route", "requestHash")
      VALUES (${companyId}::uuid, ${userId}::uuid, ${key}, ${route}, ${hash})
      ON CONFLICT ("companyId", "userId", "key") DO NOTHING
      RETURNING 1 AS inserted`);
    return rows.length === 1;
  }

  async find(companyId: string, userId: string, key: string): Promise<IdempotencyRow | null> {
    const rows = await this.prisma.$queryRaw<Array<{
      route: string; requestHash: string; state: 'IN_PROGRESS' | 'DONE';
      responseCode: number | null; responseBody: unknown; age: string | number;
    }>>(Prisma.sql`
      SELECT "route", "requestHash", "state", "responseCode", "responseBody",
             EXTRACT(EPOCH FROM (now() - "createdAt")) AS age
      FROM idempotency_records
      WHERE "companyId" = ${companyId}::uuid AND "userId" = ${userId}::uuid AND "key" = ${key}`);
    const row = rows[0];
    if (!row) return null;
    return {
      route: row.route, requestHash: row.requestHash, state: row.state,
      responseCode: row.responseCode, responseBody: row.responseBody, ageSeconds: Number(row.age),
    };
  }

  async takeOver(companyId: string, userId: string, key: string, route: string, hash: string, staleSeconds: number): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<unknown[]>(Prisma.sql`
      UPDATE idempotency_records
      SET "route" = ${route}, "requestHash" = ${hash}, "createdAt" = now()
      WHERE "companyId" = ${companyId}::uuid AND "userId" = ${userId}::uuid AND "key" = ${key}
        AND "state" = 'IN_PROGRESS' AND "createdAt" < now() - make_interval(secs => ${staleSeconds})
      RETURNING 1 AS taken`);
    return rows.length === 1;
  }

  async complete(companyId: string, userId: string, key: string, code: number, body: unknown): Promise<void> {
    await this.prisma.$queryRaw(Prisma.sql`
      UPDATE idempotency_records
      SET "state" = 'DONE', "responseCode" = ${code}, "responseBody" = ${JSON.stringify(body ?? null)}::jsonb
      WHERE "companyId" = ${companyId}::uuid AND "userId" = ${userId}::uuid AND "key" = ${key}
      RETURNING 1 AS done`);
  }

  async release(companyId: string, userId: string, key: string): Promise<void> {
    await this.prisma.$queryRaw(Prisma.sql`
      DELETE FROM idempotency_records
      WHERE "companyId" = ${companyId}::uuid AND "userId" = ${userId}::uuid AND "key" = ${key}
      RETURNING 1 AS gone`);
  }

  async purge(limit: number): Promise<void> {
    await this.prisma.$queryRaw(Prisma.sql`
      DELETE FROM idempotency_records WHERE ctid IN (
        SELECT ctid FROM idempotency_records WHERE "createdAt" < now() - interval '24 hours' LIMIT ${limit}
      ) RETURNING 1 AS gone`);
  }
}
