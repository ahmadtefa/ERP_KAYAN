import { Prisma } from '@prisma/client';
import { PartiesService } from './parties.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
const service: any = Object.create(PartiesService.prototype);

describe('statements read foreign-currency settlements in company currency', () => {
  it('replaces the foreign allocation amount with what it settled in company currency', async () => {
    const db = { $queryRaw: jest.fn().mockResolvedValue([{ id: 'a1', base: '5000.0000' }]) };
    const vouchers = [{ allocations: [{ id: 'a1', amount: new Prisma.Decimal('100') }, { id: 'a2', amount: new Prisma.Decimal('40') }] }];
    const out = await service.inCompanyCurrency(db, 'co', vouchers);
    expect(out[0].allocations[0].amount.toFixed(4)).toBe('5000.0000');
    expect(out[0].allocations[1].amount.toFixed(4)).toBe('40.0000');
  });

  it('leaves company-currency vouchers alone and skips the query when nothing is allocated', async () => {
    const db = { $queryRaw: jest.fn().mockResolvedValue([]) };
    const vouchers = [{ allocations: [{ id: 'a1', amount: new Prisma.Decimal('100') }] }];
    expect((await service.inCompanyCurrency(db, 'co', vouchers))[0].allocations[0].amount.toFixed(4)).toBe('100.0000');
    const none = await service.inCompanyCurrency(db, 'co', [{ allocations: [] }]);
    expect(none).toHaveLength(1);
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
  });
});
