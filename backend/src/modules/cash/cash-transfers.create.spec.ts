import { CashTransfersService } from './cash-transfers.service';

function build(accounts: Record<string, { currency: string }>, companyCurrency = 'EGP') {
  const prisma: any = {
    cashAccount: {
      findFirst: jest.fn(async ({ where }: any) => {
        const a = accounts[where.id];
        return a ? { id: where.id, accountId: `gl-${where.id}`, isActive: true, code: where.id, nameAr: where.id, nameEn: where.id, currency: a.currency } : null;
      }),
    },
    $queryRaw: jest.fn(async () => [{ currency: companyCurrency }]),
  };
  const posting: any = { lowestCashBalanceFrom: jest.fn(async () => null) };
  return { service: new CashTransfersService(prisma, {} as any, posting, {} as any), prisma };
}
const dto = { fromCashAccountId: 'a', toCashAccountId: 'b', transferDate: '2026-11-01', amount: '10' };

describe('cash transfer creation guards', () => {
  it('refuses the same account on both sides', async () => {
    const { service } = build({ a: { currency: 'EGP' } });
    await expect(service.create('c', 'br', 'u', { ...dto, toCashAccountId: 'a' })).rejects.toMatchObject({ response: { code: 'TRANSFER_SAME_ACCOUNT' } });
  });
  it('refuses a transfer between two different currencies', async () => {
    const { service } = build({ a: { currency: 'EGP' }, b: { currency: 'USD' } });
    await expect(service.create('c', 'br', 'u', dto)).rejects.toMatchObject({ response: { code: 'TRANSFER_CURRENCY_MISMATCH' } });
  });
  it('refuses two accounts in the same foreign currency instead of posting the foreign amount as company currency', async () => {
    const { service } = build({ a: { currency: 'USD' }, b: { currency: 'USD' } });
    await expect(service.create('c', 'br', 'u', dto)).rejects.toMatchObject({ response: { code: 'TRANSFER_FOREIGN_CURRENCY' } });
  });
  it('refuses a non-positive amount', async () => {
    const { service } = build({ a: { currency: 'EGP' }, b: { currency: 'EGP' } });
    await expect(service.create('c', 'br', 'u', { ...dto, amount: '0' })).rejects.toBeDefined();
  });
});
