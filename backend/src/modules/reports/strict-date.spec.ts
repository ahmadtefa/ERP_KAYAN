import { strictDay } from './strict-date';

describe('strictDay', () => {
  it('accepts a real day and sets the ends of the day', () => {
    expect(strictDay('2026-02-28', 'from', false).toISOString()).toBe('2026-02-28T00:00:00.000Z');
    expect(strictDay('2026-02-28', 'to', true).toISOString()).toBe('2026-02-28T23:59:59.999Z');
  });
  it.each(['abc', '2026-02-31', '2026-13-01', '', '28/02/2026'])('refuses %p with REPORT_DATE_INVALID', (v) => {
    expect(() => strictDay(v, 'from', false)).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'REPORT_DATE_INVALID' }) }));
  });
});
