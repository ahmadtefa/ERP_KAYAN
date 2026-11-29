import { Prisma } from '@prisma/client';

/**
 * What posted returns have already taken off each invoice, in company currency.
 * An invoice's balance is what it totalled, less what was paid, less what was
 * returned, so every list and detail that shows a balance needs this figure.
 */
export async function postedReturnTotals(
  client: { $queryRaw: (query: Prisma.Sql) => Promise<unknown> },
  side: 'sales' | 'purchases',
  companyId: string,
  ids: string[],
): Promise<Map<string, Prisma.Decimal>> {
  const out = new Map<string, Prisma.Decimal>();
  if (ids.length === 0) return out;
  const table = Prisma.raw(side === 'sales' ? 'sales_invoices' : 'purchase_invoices');
  const noteType = side === 'sales' ? 'CREDIT_NOTE' : 'DEBIT_NOTE';
  const rows = (await client.$queryRaw(Prisma.sql`
    SELECT "originalInvoiceId"::text AS id, COALESCE(SUM("totalAmount"), 0)::text AS total
      FROM ${table}
     WHERE "companyId" = ${companyId}::uuid
       AND "originalInvoiceId" = ANY(${ids}::uuid[])
       AND "documentType" = ${noteType}::"InvoiceDocumentType"
       AND "status" = 'POSTED'::"InvoiceStatus"
       AND "deletedAt" IS NULL
     GROUP BY "originalInvoiceId"`)) as Array<{ id?: unknown; total?: unknown }> | undefined;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (typeof row.id === 'string' && typeof row.total === 'string') out.set(row.id, new Prisma.Decimal(row.total));
  }
  return out;
}
