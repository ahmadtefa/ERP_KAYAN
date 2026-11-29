import { createHash } from 'node:crypto';
import {
  BadRequestException, CallHandler, ConflictException, ExecutionContext, Injectable, NestInterceptor,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Observable, defer, lastValueFrom } from 'rxjs';
import { IdempotencyStorage, IdempotencyStore } from './idempotency.store';

/// A request that is still running after this long is treated as abandoned (the server died mid-request).
export const IDEMPOTENCY_STALE_SECONDS = 300;

/// Paths that never store an answer: they carry tokens, secrets or whole-database work.
const EXEMPT = [/^\/auth(\/|$)/, /^\/setup(\/|$)/, /^\/backup(\/|$)/, /^\/licen[cs]e?(\/|$)/, /^\/health(\/|$)/];

type Req = {
  method: string; path: string; headers: Record<string, string | string[] | undefined>; body?: unknown;
  user?: { companyId?: string; userId?: string };
};
type Res = { statusCode: number; status: (code: number) => unknown };

/// Makes a repeated POST with the same Idempotency-Key return the first answer instead of running twice.
///
/// Scope of the key: company + user. The same key with a different route or body is refused (a client
/// bug), a key whose first request is still running gets 409 (try again shortly), and a first request
/// that FAILED leaves no record, so the retry runs normally. Answers that are not plain JSON (files,
/// streams) are not stored. Limit: the record is written after the operation commits, so a server crash
/// in that instant leaves a retry free to run once more; domain-level keys (invoices, orders,
/// transfers) stay in force and cover those.
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly store: IdempotencyStore) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return this.handle(context, next, this.store);
  }

  handle(context: ExecutionContext, next: CallHandler, store: IdempotencyStorage): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const http = context.switchToHttp();
    const req = http.getRequest<Req>();
    if (req.method?.toUpperCase() !== 'POST') return next.handle();
    const raw = req.headers?.['idempotency-key'];
    const key = Array.isArray(raw) ? raw[0] : raw;
    if (key === undefined || key === '') return next.handle();
    const route = (req.path ?? '').replace(/^\/api\/v1(?=\/|$)/, '').replace(/\/+$/, '') || '/';
    const companyId = req.user?.companyId;
    const userId = req.user?.userId;
    if (!companyId || !userId || EXEMPT.some((re) => re.test(route))) return next.handle();
    if (!/^[A-Za-z0-9_-]{8,100}$/.test(key)) {
      throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_INVALID', message: 'The Idempotency-Key header is not valid' });
    }
    const hash = createHash('sha256').update(`${route}\n${JSON.stringify(req.body ?? null)}`).digest('hex');
    const res = http.getResponse<Res>();
    return defer(async () => {
      if (Math.random() < 0.02) await store.purge(50).catch(() => undefined);
      if (!(await store.claim(companyId, userId, key, route, hash))) {
        const existing = await store.find(companyId, userId, key);
        if (existing) {
          if (existing.route !== route || existing.requestHash !== hash) {
            throw new UnprocessableEntityException({ code: 'REQUEST_KEY_REUSED', message: 'The idempotency key was used for a different request' });
          }
          if (existing.state === 'DONE') {
            res.status(existing.responseCode ?? 200);
            return existing.responseBody ?? undefined;
          }
          const taken = existing.ageSeconds >= IDEMPOTENCY_STALE_SECONDS
            && (await store.takeOver(companyId, userId, key, route, hash, IDEMPOTENCY_STALE_SECONDS));
          if (!taken) {
            throw new ConflictException({ code: 'IDEMPOTENT_REQUEST_IN_PROGRESS', message: 'The first attempt of this request is still running' });
          }
        } else if (!(await store.claim(companyId, userId, key, route, hash))) {
          throw new ConflictException({ code: 'IDEMPOTENT_REQUEST_IN_PROGRESS', message: 'The first attempt of this request is still running' });
        }
      }
      let result: unknown;
      try {
        result = await lastValueFrom(next.handle(), { defaultValue: undefined });
      } catch (error) {
        await store.release(companyId, userId, key).catch(() => undefined);
        throw error;
      }
      const plain = result === undefined || result === null || (typeof result === 'object'
        && !Buffer.isBuffer(result) && Object.getPrototypeOf(result)?.constructor?.name !== 'StreamableFile'
        && typeof (result as { pipe?: unknown }).pipe !== 'function');
      try {
        if (!plain) throw new Error('not plain JSON');
        await store.complete(companyId, userId, key, res.statusCode, result);
      } catch {
        await store.release(companyId, userId, key).catch(() => undefined);
      }
      return result;
    });
  }
}
