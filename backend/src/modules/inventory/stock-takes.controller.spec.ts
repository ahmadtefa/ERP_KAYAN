import { ForbiddenException } from '@nestjs/common';

import { AuthUser } from '../../common/decorators/current-user.decorator';
import { StockTakesController } from './stock-takes.controller';

describe('stock take warehouse access', () => {
  const session = { id: 'take-1', warehouseId: 'warehouse-a' };
  const service = {
    list: jest.fn(),
    findOne: jest.fn(async () => session as Record<string, unknown>),
    start: jest.fn(),
    record: jest.fn(),
    approve: jest.fn(),
    post: jest.fn(),
    cancel: jest.fn(),
  };
  // Blind counts and the settings behind them are exercised in
  // stock-takes.blind-count.spec.ts; here the company runs visible counts.
  const settings = { get: jest.fn(async () => ({ blindStockCount: false })) };
  const controller = new StockTakesController(service as never, settings as never);

  const user = (grant: Partial<{
    canView: boolean;
    canCount: boolean;
    canApprove: boolean;
  }>): AuthUser =>
    ({
      companyId: 'company-1',
      userId: 'user-1',
      username: 'tester',
      branchId: 'branch-1',
      branchIds: ['branch-1'],
      isSuperAdmin: false,
      permissions: [],
      warehouseAccess: [
        {
          warehouseId: 'warehouse-a',
          canView: true,
          canReceive: false,
          canIssue: false,
          canTransfer: false,
          canCount: false,
          canApprove: false,
          canSeeCost: false,
          ...grant,
        },
      ],
    }) as AuthUser;

  beforeEach(() => jest.clearAllMocks());

  it('limits the session list to warehouses explicitly visible to the user', () => {
    controller.list(user({ canView: false }), {});
    expect(service.list).toHaveBeenCalledWith(
      'company-1',
      {
        status: undefined,
        warehouseId: undefined,
        page: undefined,
        pageSize: undefined,
      },
      ['branch-1'],
      [],
    );
  });

  it('refuses to reveal a session from a warehouse the user cannot view', async () => {
    await expect(controller.findOne(user({ canView: false }), 'take-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('redacts frozen unit costs and variance values without warehouse cost access', async () => {
    service.findOne.mockResolvedValueOnce({
      id: 'take-cost',
      warehouseId: 'warehouse-a',
      lines: [
        { id: 'line-1', unitCost: '12.5000', varianceValue: '25.0000', varianceQuantity: '2.0000' },
      ],
    });
    const result = await controller.findOne(
      user({ canView: true }),
      'take-cost',
    ) as any;
    expect(result.lines[0]).toEqual({
      id: 'line-1',
      varianceQuantity: '2.0000',
    });
  });

  it('hides every financial field, including the real-variance value, on detail, start, count, add-row, approve and post for a reader without cost access', async () => {
    const withValues = () => ({
      id: 'take-cost',
      warehouseId: 'warehouse-a',
      varianceValue: '25.0000',
      realVarianceValue: '14.0000',
      assignedQuantity: 2,
      lines: [
        { id: 'line-1', unitCost: '9.0000', varianceValue: '18.0000', realVarianceValue: '18.0000', assignmentQuantity: '0.0000', realVarianceQuantity: '2.0000', varianceKind: 'VARIANCE' },
      ],
    });
    const expectClean = (result: any) => {
      const text = JSON.stringify(result);
      expect(text).not.toMatch(/unitCost|varianceValue|realVarianceValue/);
      expect(result.lines[0].realVarianceQuantity).toBe('2.0000');
      expect(result.lines[0].varianceKind).toBe('VARIANCE');
    };
    const u = user({ canView: true, canCount: true, canApprove: true });
    service.findOne.mockResolvedValue(session as never);
    (service as any).addLocation = jest.fn(async () => withValues());
    (controller as any).service.addLocation = (service as any).addLocation;
    service.start.mockResolvedValueOnce(withValues());
    service.record.mockResolvedValueOnce(withValues());
    service.approve.mockResolvedValueOnce(withValues());
    service.post.mockResolvedValueOnce(withValues());
    service.findOne.mockResolvedValueOnce(withValues() as never);
    expectClean(await controller.findOne(u, 'take-cost'));
    expectClean(await controller.start(u, { warehouseId: 'warehouse-a', scope: 'FULL' } as never));
    expectClean(await controller.record(u, 'take-1', { lines: [{ lineId: 'line-1', countedQuantity: 1 }] }));
    expectClean(await (controller as any).addLocation(u, 'take-1', { itemId: 'i', storageLocationId: 's' }));
    expectClean(await controller.approve(u, 'take-1'));
    expectClean(await controller.post(u, 'take-1'));
  });

  it('still shows the real-variance value to a reader with cost access', async () => {
    service.findOne.mockResolvedValueOnce({ id: 'take-cost', warehouseId: 'warehouse-a', realVarianceValue: '14.0000', lines: [] });
    const costUser = { ...user({ canView: true }), permissions: ['inventory.cost.read'], warehouseAccess: undefined } as AuthUser;
    const result = await controller.findOne(costUser, 'take-cost') as any;
    expect(result.realVarianceValue).toBe('14.0000');
  });

  it('requires the warehouse count grant before cancelling a session', async () => {
    await expect(
      controller.cancel(user({ canView: true, canCount: false }), 'take-1', {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.cancel).not.toHaveBeenCalled();
  });

  it('passes the unit a count was entered in through to the service', async () => {
    // The counter scanned a carton, so the figure and the unit it is expressed
    // in travel together; the service is what multiplies by the factor.
    service.record.mockResolvedValueOnce({ id: 'take-1', lines: [] });
    await controller.record(user({ canView: true, canCount: true }), 'take-1', {
      lines: [{ lineId: 'line-1', countedQuantity: 2, unitName: 'carton' }],
    });
    expect(service.record).toHaveBeenCalledWith(
      'company-1',
      'user-1',
      'take-1',
      { lines: [{ lineId: 'line-1', countedQuantity: 2, unitName: 'carton' }] },
      ['branch-1'],
    );
  });

  it('still accepts a bare figure, which is already in base units', async () => {
    service.record.mockResolvedValueOnce({ id: 'take-1', lines: [] });
    await controller.record(user({ canView: true, canCount: true }), 'take-1', {
      lines: [{ lineId: 'line-1', countedQuantity: 2 }],
    });
    expect(service.record).toHaveBeenCalledWith(
      'company-1',
      'user-1',
      'take-1',
      { lines: [{ lineId: 'line-1', countedQuantity: 2 }] },
      ['branch-1'],
    );
  });

  it('allows cancellation only after checking the count grant', async () => {
    service.cancel.mockResolvedValueOnce({ id: 'take-1', status: 'CANCELLED' });
    await expect(
      controller.cancel(user({ canView: true, canCount: true }), 'take-1', { reason: 'duplicate' }),
    ).resolves.toEqual({ id: 'take-1', status: 'CANCELLED' });
    expect(service.cancel).toHaveBeenCalledWith(
      'company-1',
      'user-1',
      'take-1',
      'duplicate',
      ['branch-1'],
    );
  });
});
