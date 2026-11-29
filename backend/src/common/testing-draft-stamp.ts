import type { PGlite } from '@electric-sql/pglite';

/// Draft edits now name the version of the invoice they opened (`expectedUpdatedAt`). Test code that edits
/// a draft it has just read passes the stored version; this adds it when the caller did not name one, so the
/// suites keep testing what they test (figures, shelves) and the version rule has its own tests.
export function stampDraftEdits<T extends { updateDraft: (...args: any[]) => Promise<unknown> }>(
  service: T,
  db: PGlite,
  table: 'sales_invoices' | 'purchase_invoices',
): T {
  const raw = service.updateDraft.bind(service);
  (service as { updateDraft: unknown }).updateDraft = async (company: string, branch: string, user: string, id: string, dto: Record<string, unknown>, ...rest: unknown[]) => {
    if (dto && dto.expectedUpdatedAt === undefined) {
      const rows = await db.query<{ stamp: string }>(
        `SELECT to_char("updatedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS stamp FROM ${table} WHERE id = $1`,
        [id],
      );
      dto = { ...dto, expectedUpdatedAt: rows.rows[0]?.stamp };
    }
    return raw(company, branch, user, id, dto, ...rest);
  };
  return service;
}
