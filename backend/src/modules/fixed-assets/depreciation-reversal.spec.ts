import { FixedAssetsService } from './fixed-assets.service';

describe('reversing a depreciation run', () => {
  const run = (over: Record<string, unknown> = {}) => ({
    id: 'r1', runNumber: 'DEP-1', periodKey: '2026-03', journalEntryId: 'je1', reversedAt: null,
    lines: [{ assetId: 'a1', asset: { id: 'a1', code: 'A-1', status: 'ACTIVE' } }], ...over,
  });
  function make(runRow: unknown, later = 0) {
    const tx = {
      depreciationRun: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn().mockResolvedValue({}) },
      assetDepreciation: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
      fixedAsset: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      depreciationRun: { findFirst: jest.fn().mockResolvedValue(runRow) },
      assetDepreciation: { count: jest.fn().mockResolvedValue(later) },
      $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
    };
    const posting = { reverse: jest.fn().mockResolvedValue({ id: 'rev1', entryNumber: 'JE-9' }) };
    const audit = { record: jest.fn() };
    const svc = new FixedAssetsService(prisma as never, {} as never, posting as never, {} as never, audit as never, {} as never);
    return { svc, tx, posting };
  }

  it('reverses the entry, removes the asset lines and reactivates a fully depreciated asset', async () => {
    const { svc, tx, posting } = make(run());
    await expect(svc.reverseRun('c', 'u', 'r1')).resolves.toMatchObject({ reversed: true, period: '2026-03' });
    expect(posting.reverse).toHaveBeenCalledTimes(1);
    expect(tx.assetDepreciation.deleteMany).toHaveBeenCalledWith({ where: { runId: 'r1' } });
    expect(tx.fixedAsset.updateMany.mock.calls[0][0].data.status).toBe('ACTIVE');
  });
  it('refuses when an asset was depreciated for a later month', async () => {
    const { svc, posting } = make(run(), 1);
    await expect(svc.reverseRun('c', 'u', 'r1')).rejects.toMatchObject({ response: { code: 'DEPRECIATION_NOT_LATEST' } });
    expect(posting.reverse).not.toHaveBeenCalled();
  });
  it('refuses after a disposal and a second time', async () => {
    const disposed = make(run({ lines: [{ assetId: 'a1', asset: { id: 'a1', code: 'A-1', status: 'DISPOSED' } }] }));
    await expect(disposed.svc.reverseRun('c', 'u', 'r1')).rejects.toMatchObject({ response: { code: 'DEPRECIATION_ASSET_DISPOSED' } });
    const again = make(run({ reversedAt: new Date() }));
    await expect(again.svc.reverseRun('c', 'u', 'r1')).rejects.toMatchObject({ response: { code: 'ALREADY_REVERSED' } });
  });
});
