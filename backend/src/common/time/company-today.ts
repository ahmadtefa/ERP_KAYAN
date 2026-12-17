import { Prisma } from '@prisma/client';

type Reader = { $queryRaw<T = unknown>(query: Prisma.Sql): Promise<T> };

/** Today's calendar day (YYYY-MM-DD) as the company's own clock shows it, not UTC. */
export function dayInZone(zone: string | null | undefined, at: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: zone || 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

export async function companyToday(prisma: Reader, companyId: string): Promise<string> {
  const rows = await prisma.$queryRaw<Array<{ timezone: string | null }>>(
    Prisma.sql`SELECT timezone FROM companies WHERE id = ${companyId}::uuid`,
  );
  return dayInZone(rows?.[0]?.timezone);
}

/** Today's company day as a Date at 00:00 UTC of that calendar day (the shape stock dates are stored in). */
export function companyTodayDate(zone: string | null | undefined = null, at: Date = new Date()): Date {
  return new Date(`${dayInZone(zone, at)}T00:00:00.000Z`);
}

/** The company's own timezone, so a read and the posting that wrote the row use one clock. */
export async function companyZone(prisma: Reader, companyId: string): Promise<string | null> {
  const rows = await prisma.$queryRaw<Array<{ timezone: string | null }>>(
    Prisma.sql`SELECT timezone FROM companies WHERE id = ${companyId}::uuid`,
  );
  return rows?.[0]?.timezone ?? null;
}

/**
 * The last instant of the company's own today (23:59:59.999 UTC of that calendar day).
 *
 * A read that defaults to "now" must default to this, not to `new Date()`: at 22:32 UTC on the
 * 17th a Cairo company is already on the 18th, and documents posted with the company day (the
 * shape every posting writes) carry the 18th. Comparing them with `new Date()` hides them, which
 * is what made a settlement preview report zero open documents and the statements close short.
 */
export async function companyDayEnd(prisma: Reader, companyId: string, at: Date = new Date()): Promise<Date> {
  const zone = await companyZone(prisma, companyId);
  return new Date(`${dayInZone(zone, at)}T23:59:59.999Z`);
}

/** The first instant of the company's own today, for a read that starts from today. */
export async function companyDayStart(prisma: Reader, companyId: string, at: Date = new Date()): Promise<Date> {
  const zone = await companyZone(prisma, companyId);
  return new Date(`${dayInZone(zone, at)}T00:00:00.000Z`);
}
