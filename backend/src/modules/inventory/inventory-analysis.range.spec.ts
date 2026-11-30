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
});
