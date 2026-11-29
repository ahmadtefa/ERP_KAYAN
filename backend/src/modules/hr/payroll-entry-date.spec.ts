import { payrollEntryDate } from './payroll.service';

describe('payroll entry date', () => {
  it('books a finished month on its last day', () => {
    expect(payrollEntryDate('2026-02', new Date('2026-03-05T09:00:00Z')).toISOString().slice(0, 10)).toBe('2026-02-28');
    expect(payrollEntryDate('2026-04', new Date('2026-06-01T09:00:00Z')).toISOString().slice(0, 10)).toBe('2026-04-30');
  });
  it('books a month that is still running today', () => {
    const now = new Date('2026-03-05T09:00:00Z');
    expect(payrollEntryDate('2026-03', now).toISOString().slice(0, 10)).toBe('2026-03-05');
  });
  it('uses the Cairo day when UTC is still the day before', () => {
    // 2026-11-29 22:30 UTC is 2026-11-30 00:30 in Cairo.
    expect(payrollEntryDate('2026-11', new Date('2026-11-29T22:30:00Z')).toISOString().slice(0, 10)).toBe('2026-11-30');
    expect(payrollEntryDate('2026-12', new Date('2026-11-29T22:30:00Z')).toISOString().slice(0, 10)).toBe('2026-11-30');
  });
  it('falls back to today for a malformed month', () => {
    const now = new Date('2026-03-05T09:00:00Z');
    expect(payrollEntryDate('x', now).toISOString().slice(0, 10)).toBe('2026-03-05');
  });
});
