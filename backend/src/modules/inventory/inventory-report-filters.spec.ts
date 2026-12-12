import { BadRequestException, ForbiddenException } from '@nestjs/common';

import type { AuthUser } from '../../common/decorators/current-user.decorator';
import { resolveInventoryReportAccess } from './inventory-report-access';

const user = (permissions: string[]): AuthUser =>
  ({
    companyId: '11111111-1111-4111-8111-111111111111',
    userId: '33333333-3333-4333-8333-333333333333',
    username: 'reader',
    branchId: null,
    isSuperAdmin: false,
    permissions,
  }) as never;

/// The period a person typed, and what the report does with it.
///
/// A period with the dates the wrong way round is not a period with no
/// movements in it: answering "nothing" for both leaves the person believing
/// the shop had a quiet month when what they did was swap two dates.
describe('the period a report is asked for', () => {
  it('accepts a period that runs forward', () => {
    expect(() =>
      resolveInventoryReportAccess(user(['inventory.stock.read']), {
        from: '2026-12-01',
        to: '2026-12-31',
      }),
    ).not.toThrow();
  });

  it('refuses a period whose start is after its end, and says what to do', () => {
    let error: unknown;
    try {
      resolveInventoryReportAccess(user(['inventory.stock.read']), {
        from: '2026-12-31',
        to: '2026-12-01',
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      code: 'REPORT_PERIOD_REVERSED',
    });
    expect(JSON.stringify((error as BadRequestException).getResponse())).toContain('Swap the two dates');
  });

  it('leaves a single open end alone: one date is not a reversed period', () => {
    for (const query of [{ from: '2026-12-31' }, { to: '2026-12-01' }, {}]) {
      expect(() => resolveInventoryReportAccess(user(['inventory.stock.read']), query)).not.toThrow();
    }
  });

  it('still refuses warehouses the reader was not assigned', () => {
    const granted = {
      ...user(['inventory.stock.read']),
      warehouseAccess: [
        { warehouseId: '44444444-4444-4444-8444-444444444401', canView: true, canSeeCost: false },
      ],
    } as never;
    let error: unknown;
    try {
      resolveInventoryReportAccess(granted, {
        warehouseIds: '44444444-4444-4444-8444-444444444499',
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      code: 'REPORT_OUTSIDE_WAREHOUSES',
    });
  });
});
