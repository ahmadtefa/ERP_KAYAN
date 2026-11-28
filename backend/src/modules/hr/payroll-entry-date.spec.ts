import { payrollEntryDate } from './payroll.service';

describe('payroll entry date', () => {
  it('books a finished month on its last day', () => {
    expect(payrollEntryDate('2026-02', new Date('2026-03-05T09:00:00Z')).toISOString().slice(0, 10)).toBe('2026-02-28');
    expect(payrollEntryDate('2026-04', new Date('2026-06-01T09:00:00Z')).toISOString().slice(0, 10)).toBe('2026-04-30');
  });
  it('books a month that is still running today', () => {
    const now = new Date('2026-03-05T09:00:00Z');
    expect(payrollEntryDate('2026-03', now).getTime()).toBe(now.getTime());
  });
  it('falls back to today for a malformed month', () => {
    const now = new Date('2026-03-05T09:00:00Z');
    expect(payrollEntryDate('x', now).getTime()).toBe(now.getTime());
  });
});
