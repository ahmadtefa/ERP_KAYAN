import { isoDate, pastOrTodayDate } from './hr-rules';

describe('HR date limits', () => {
  it('refuses years outside 1950..+2', () => {
    expect(() => isoDate('1899-01-01', 'hireDate')).toThrow();
    expect(() => isoDate('2999-01-01', 'hireDate')).toThrow();
    expect(isoDate('2020-05-01', 'hireDate')).toBe('2020-05-01');
  });
  it('refuses future dates for loans and payouts', () => {
    const future = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    expect(() => pastOrTodayDate(future, 'loanDate')).toThrow();
    expect(pastOrTodayDate(new Date().toISOString().slice(0, 10), 'loanDate')).toBeTruthy();
  });
});
