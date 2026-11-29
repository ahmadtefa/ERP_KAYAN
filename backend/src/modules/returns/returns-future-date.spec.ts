import { ReturnsService } from './returns.service';

describe('return date', () => {
  const service = Object.create(ReturnsService.prototype) as unknown as { assertNotFuture(d: Date): void };
  const day = (offset: number) => {
    const d = new Date();
    d.setUTCHours(0, 0, 0, 0);
    d.setUTCDate(d.getUTCDate() + offset);
    return d;
  };

  it('accepts today, tomorrow (clock slack) and earlier dates', () => {
    expect(() => service.assertNotFuture(day(0))).not.toThrow();
    expect(() => service.assertNotFuture(day(1))).not.toThrow();
    expect(() => service.assertNotFuture(day(-30))).not.toThrow();
  });

  it('refuses a date beyond tomorrow', () => {
    expect(() => service.assertNotFuture(day(2))).toThrow();
    try { service.assertNotFuture(day(40)); } catch (e: any) { expect(e.response.code).toBe('RETURN_DATE_FUTURE'); }
  });
});
