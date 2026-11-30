import { InventoryAnalysisService } from './inventory-analysis.service';

describe('inventory analysis date range', () => {
  const service = new InventoryAnalysisService({} as never) as unknown as {
    rangeWhere(filter: { from?: string; to?: string }, field: string): Record<string, { gte?: Date; lte?: Date }>;
  };

  it('filters by the business date field it is given, not by the day the row was entered', () => {
    const where = service.rangeWhere({ from: '2026-03-01', to: '2026-03-31' }, 'movementDate');
    expect(Object.keys(where)).toEqual(['movementDate']);
    expect(where.movementDate.gte?.toISOString()).toBe('2026-03-01T00:00:00.000Z');
    expect(where.movementDate.lte?.toISOString()).toBe('2026-03-31T23:59:59.999Z');
    expect(Object.keys(service.rangeWhere({ from: '2026-03-01' }, 'documentDate'))).toEqual(['documentDate']);
    expect(service.rangeWhere({}, 'documentDate')).toEqual({});
  });

  it('cuts the audit log at Cairo midnight, not UTC midnight', () => {
    const winter = service.rangeWhere({ from: '2026-01-10', to: '2026-01-10' }, 'createdAt').createdAt;
    expect(winter.gte?.toISOString()).toBe('2026-01-09T22:00:00.000Z');
    expect(winter.lte?.toISOString()).toBe('2026-01-10T21:59:59.999Z');
    const summer = service.rangeWhere({ from: '2026-07-10', to: '2026-07-10' }, 'createdAt').createdAt;
    expect(summer.gte?.toISOString()).toBe('2026-07-09T21:00:00.000Z');
  });
});
