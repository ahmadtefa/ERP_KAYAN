import { CashAccountsService } from './cash-accounts.service';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWN_LEDGER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FOREIGN_LEDGER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

describe('cash account update stays inside the company', () => {
  function setup() {
    const accounts = new Map([[OWN_LEDGER, { id: OWN_LEDGER, companyId: A, code: '1102', isPostable: true, isActive: true }]]);
    const prisma: any = {
      cashAccount: {
        findFirst: jest.fn(async ({ where }: any) => (where.id === 'box' ? { id: 'box', companyId: A, accountId: 'old', nameEn: 'Box', nameAr: 'خزينة', isActive: true } : null)),
        update: jest.fn(async () => ({ id: 'box' })),
      },
      cashVoucher: { count: jest.fn(async () => 0) },
      account: { findFirst: jest.fn(async ({ where }: any) => { const row = accounts.get(where.id); return row && row.companyId === where.companyId ? row : null; }) },
    };
    return { service: new CashAccountsService(prisma, { record: jest.fn() } as never), prisma };
  }

  it('refuses a ledger account that belongs to another company', async () => {
    const { service, prisma } = setup();
    await expect(service.update(A, 'u', 'box', { accountId: FOREIGN_LEDGER })).rejects.toMatchObject({ response: { code: 'ACCOUNT_MISSING' } });
    expect(prisma.cashAccount.update).not.toHaveBeenCalled();
  });

  it('accepts a postable active ledger account of its own company', async () => {
    const { service, prisma } = setup();
    jest.spyOn(service, 'findOne').mockResolvedValue({} as never);
    await service.update(A, 'u', 'box', { accountId: OWN_LEDGER });
    expect(prisma.cashAccount.update).toHaveBeenCalledTimes(1);
  });
});
