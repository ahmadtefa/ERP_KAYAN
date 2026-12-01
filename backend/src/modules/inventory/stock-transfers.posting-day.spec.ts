import { StockTransfersService } from './stock-transfers.service';

describe('the day a transfer posts on', () => {
  const service = Object.create(StockTransfersService.prototype) as { postingDay(planned: Date): string };

  afterEach(() => jest.useRealTimers());

  it('is the company day just after midnight in Cairo, not the UTC day before it', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-30T22:30:00.000Z')); // 00:30 on 1 Dec in Cairo
    expect(service.postingDay(new Date('2026-11-25T00:00:00.000Z'))).toBe('2026-12-01');
  });

  it('never goes before the planned date', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-30T22:30:00.000Z'));
    expect(service.postingDay(new Date('2026-12-05T00:00:00.000Z'))).toBe('2026-12-05');
  });
});
