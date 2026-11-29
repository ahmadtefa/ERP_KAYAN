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
