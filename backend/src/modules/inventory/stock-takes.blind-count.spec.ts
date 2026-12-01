import { AuthUser } from '../../common/decorators/current-user.decorator';
import { StockTakesController } from './stock-takes.controller';

/// A blind count: the person counting enters a figure without being shown
/// what the system says or what difference the figure makes. The reviewer
/// still sees both, and the variance report keeps both.
describe('blind stock count', () => {
  const session = () => ({
    id: 'take-1',
    warehouseId: 'warehouse-a',
    code: 'ST-1',
    totalVarianceValue: '20.0000',
    lines: [
      {
        id: 'line-1',
        itemCode: 'IT-1',
        systemQuantity: '10.0000',
        countedQuantity: '12.0000',
        varianceQuantity: '2.0000',
        varianceValue: '20.0000',
        unitCost: '10.0000',
      },
    ],
  });

  function make(blind: boolean) {
    const service = {
      findOne: jest.fn(async () => session()),
      record: jest.fn(async () => session()),
    };
    const settings = { get: jest.fn(async () => ({ blindStockCount: blind })) };
    return { controller: new StockTakesController(service as never, settings as never), service };
  }

  const user = (permissions: string[] = []): AuthUser => ({
    companyId: 'company-1',
    userId: 'user-1',
    username: 'tester',
    branchId: null,
    isSuperAdmin: false,
    permissions,
  });

  it('does not send the system quantity or the variance to the counter', async () => {
    const { controller } = make(true);
    const take = (await controller.findOne(user(['inventory.stocktake.read']), 'take-1')) as {
      lines: Array<Record<string, unknown>>;
    };
    const line = take.lines[0];
    expect(line).not.toHaveProperty('systemQuantity');
    expect(line).not.toHaveProperty('varianceQuantity');
    expect(line).not.toHaveProperty('varianceValue');
    // What the counter typed is still theirs to see and correct.
    expect(line.countedQuantity).toBe('12.0000');
    expect(line.itemCode).toBe('IT-1');
  });

  it('keeps both for the reviewer the count is submitted to', async () => {
    const { controller } = make(true);
    const take = (await controller.findOne(user(['inventory.stocktake.read', 'inventory.stocktake.approve']), 'take-1')) as {
      lines: Array<Record<string, unknown>>;
    };
    expect(take.lines[0].systemQuantity).toBe('10.0000');
    expect(take.lines[0].varianceQuantity).toBe('2.0000');
  });

  it('changes nothing when the company counts visibly', async () => {
    const { controller } = make(false);
    const take = (await controller.findOne(user(['inventory.stocktake.read']), 'take-1')) as {
      lines: Array<Record<string, unknown>>;
    };
    expect(take.lines[0].systemQuantity).toBe('10.0000');
    expect(take.lines[0].varianceQuantity).toBe('2.0000');
  });

  it('shapes the answer to a save the same way, so the count screen never receives the figure', async () => {
    const { controller } = make(true);
    const saved = (await controller.record(user(['inventory.stocktake.count']), 'take-1', {
      lines: [{ lineId: 'line-1', countedQuantity: 12 }],
    })) as { lines: Array<Record<string, unknown>> };
    expect(saved.lines[0]).not.toHaveProperty('systemQuantity');
    expect(saved.lines[0].countedQuantity).toBe('12.0000');
  });
});
