import { companyTodayDate } from './company-today';

describe('companyTodayDate', () => {
  it('is the Cairo day, not the UTC day, just after Cairo midnight (winter)', () => {
    // 2026-12-01 00:30 Cairo = 2026-11-30 22:30 UTC
    expect(companyTodayDate(null, new Date('2026-11-30T22:30:00Z')).toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });
  it('is the Cairo day in summer time too', () => {
    // 2026-07-02 00:30 Cairo (UTC+3) = 2026-07-01 21:30 UTC
    expect(companyTodayDate(null, new Date('2026-07-01T21:30:00Z')).toISOString()).toBe('2026-07-02T00:00:00.000Z');
  });
});
