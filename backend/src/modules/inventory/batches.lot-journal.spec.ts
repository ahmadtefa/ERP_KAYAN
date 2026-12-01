import { Prisma } from '@prisma/client';

import { BatchesService } from './batches.service';

const D = (v: string) => new Prisma.Decimal(v);

/// A lot received or issued straight from the lot screen must reach the
/// books (review 493): inventory against inventory differences, the pair the
/// stock vouchers and the lot write-off already use. Without it the valuation
/// report runs ahead of the inventory account.
describe('the journal of a direct lot receipt or issue', () => {
  function build() {
    const posted: Array<Record<string, any>> = [];
    const svc = Object.create(BatchesService.prototype) as any;
    svc.accounts = { resolve: async () => ({ inventory: 'acc-inv', inventoryDifference: 'acc-diff' }) };
    svc.numbers = { next: async (_tx: unknown, _c: string, key: string, prefix: string) => `${prefix}-${key}-1` };
    svc.posting = { post: async (_tx: unknown, request: Record<string, any>) => { posted.push(request); return { id: 'j1' }; } };
    return { svc, posted };
  }
  const base = { companyId: 'c', userId: 'u', branchId: 'b', date: new Date('2026-12-01'), sourceId: 'lot-1', description: 'x' };

  it('debits inventory and credits inventory differences for a receipt', async () => {
    const { svc, posted } = build();
    await svc.postLotJournal({}, { ...base, direction: 'IN', value: D('50'), sourceType: 'LOT_RECEIPT' });
    expect(posted).toHaveLength(1);
    expect(posted[0].sourceType).toBe('LOT_RECEIPT');
    expect(posted[0].lines).toEqual([
      expect.objectContaining({ accountId: 'acc-inv', debit: D('50') }),
      expect.objectContaining({ accountId: 'acc-diff', credit: D('50') }),
    ]);
  });

  it('credits inventory and debits inventory differences for an issue', async () => {
    const { svc, posted } = build();
    await svc.postLotJournal({}, { ...base, direction: 'OUT', value: D('30'), sourceType: 'LOT_ISSUE' });
    expect(posted[0].lines).toEqual([
      expect.objectContaining({ accountId: 'acc-diff', debit: D('30') }),
      expect.objectContaining({ accountId: 'acc-inv', credit: D('30') }),
    ]);
  });

  it('books nothing for a zero-value movement', async () => {
    const { svc, posted } = build();
    await svc.postLotJournal({}, { ...base, direction: 'IN', value: D('0'), sourceType: 'LOT_RECEIPT' });
    expect(posted).toHaveLength(0);
  });
});
