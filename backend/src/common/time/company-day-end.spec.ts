import { companyDayEnd, companyDayStart, dayInZone } from './company-today';

/** A reader that answers the company timezone the way the real query does. */
function reader(zone: string | null) {
  return {
    $queryRaw: async () => [{ timezone: zone }],
  } as never;
}

/**
 * The night that broke the settlement preview: at 22:32 UTC on 17 December a Cairo company is
 * already on 18 December, so every document posted that evening carries the 18th. A read that
 * defaulted to `new Date()` compared them with the 17th and hid them.
 */
const LATE_EVENING_UTC = new Date('2026-12-17T22:32:00.000Z');

describe('the company day a read must default to', () => {
  it('ends at the company day, not at the UTC day', async () => {
    const end = await companyDayEnd(reader('Africa/Cairo'), 'c1', LATE_EVENING_UTC);
    expect(end.toISOString()).toBe('2026-12-18T23:59:59.999Z');
    // The end carries the same shape a posting writes: the company calendar day, held at
    // 23:59:59.999 UTC. So it is read back as a calendar day in UTC, not in the company zone
    // (23:59:59.999Z is already the next morning in Cairo, which is exactly why the UTC day
    // and the company day disagree in the evening).
    expect(dayInZone('UTC', end)).toBe('2026-12-18');
    expect(dayInZone('UTC', LATE_EVENING_UTC)).toBe('2026-12-17');
  });

  it('starts at the company day', async () => {
    const start = await companyDayStart(reader('Africa/Cairo'), 'c1', LATE_EVENING_UTC);
    expect(start.toISOString()).toBe('2026-12-18T00:00:00.000Z');
  });

  it('follows the company timezone when it is not Cairo', async () => {
    const end = await companyDayEnd(reader('UTC'), 'c1', LATE_EVENING_UTC);
    expect(end.toISOString()).toBe('2026-12-17T23:59:59.999Z');
  });

  it('is the same day the posting writes', async () => {
    // Posting stores the company day at 00:00 UTC; the end of that day must cover it.
    const start = await companyDayStart(reader('Africa/Cairo'), 'c1', LATE_EVENING_UTC);
    const end = await companyDayEnd(reader('Africa/Cairo'), 'c1', LATE_EVENING_UTC);
    const postedInvoiceDate = new Date('2026-12-18T00:00:00.000Z');
    expect(postedInvoiceDate >= start).toBe(true);
    expect(postedInvoiceDate <= end).toBe(true);
  });
});
