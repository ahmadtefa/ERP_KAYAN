import { dayInZone } from './company-today';

describe('dayInZone', () => {
  it('uses the company clock, not UTC, just after midnight in Cairo', () => {
    // 22:30 UTC on 1 March is 00:30 on 2 March in Cairo (UTC+2 in winter).
    const at = new Date('2026-03-01T22:30:00Z');
    expect(dayInZone('Africa/Cairo', at)).toBe('2026-03-02');
    expect(dayInZone('UTC', at)).toBe('2026-03-01');
  });
  it('falls back to Cairo when no zone is set and to UTC for a bad zone name', () => {
    const at = new Date('2026-03-01T22:30:00Z');
    expect(dayInZone(null, at)).toBe('2026-03-02');
    expect(dayInZone('Nowhere/Land', at)).toBe('2026-03-01');
  });
});
