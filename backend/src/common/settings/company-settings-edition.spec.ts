import { Prisma } from '@prisma/client';

import { CompanySettingsService } from './company-settings.module';
import { EditionModeService } from './edition-mode';

const row = {
  companyId: 'company', taxRate: new Prisma.Decimal(0), pricesIncludeTax: false, allowNegativeStock: false,
  inventoryValuation: 'WEIGHTED_AVERAGE', approvalRequiredForJournal: false, segregationOfDuties: false,
  backupRetentionCount: 3, backupIntervalHours: 24, maxDiscountPercent: new Prisma.Decimal(100),
  showTaxIdOnQuotations: true, managerName: null, salesManagerName: null, salesManagerPhone: null,
  editionMode: 'FULL',
};

function fixture(existing = 'FULL') {
  const tx = {
    companySetting: {
      findUnique: jest.fn().mockResolvedValue({ ...row, editionMode: existing }),
      upsert: jest.fn(async ({ update }: { update: { editionMode?: string } }) => ({ ...row, editionMode: update.editionMode ?? existing })),
    },
    stockBalance: { count: jest.fn() },
  };
  const prisma = { $transaction: jest.fn(async (fn: (client: unknown) => unknown) => fn(tx)) };
  const audit = { recordRequired: jest.fn().mockResolvedValue(undefined) };
  const edition = new EditionModeService({} as never);
  const forget = jest.spyOn(edition, 'forget');
  return { tx, audit, forget, service: new CompanySettingsService(prisma as never, audit as never, edition) };
}

describe('edition switch in the company settings', () => {
  it('reads as FULL when nothing was chosen', async () => {
    const { service } = fixture();
    await expect(service.get('company', { companySetting: { findUnique: async () => ({ ...row, editionMode: undefined }) } } as never))
      .resolves.toMatchObject({ editionMode: 'FULL' });
  });

  it('switches to warehouse-only, audits before and after in the same transaction, and clears the cache', async () => {
    const { tx, audit, forget, service } = fixture();
    const result = await service.update('company', 'admin-1', { editionMode: 'warehouse_only' });
    expect(result.editionMode).toBe('WAREHOUSE_ONLY');
    expect(tx.companySetting.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: expect.objectContaining({ editionMode: 'WAREHOUSE_ONLY' }) }),
    );
    expect(audit.recordRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        entity: 'company_settings', action: 'UPDATE',
        before: expect.objectContaining({ editionMode: 'FULL' }),
        after: expect.objectContaining({ editionMode: 'WAREHOUSE_ONLY' }),
      }),
      tx,
    );
    expect(forget).toHaveBeenCalledWith('company');
  });

  it('switches back to the full edition at any time and touches no stock or other table', async () => {
    const { tx, service } = fixture('WAREHOUSE_ONLY');
    const result = await service.update('company', 'admin-1', { editionMode: 'FULL' });
    expect(result.editionMode).toBe('FULL');
    expect(tx.stockBalance.count).not.toHaveBeenCalled();
  });

  it('refuses an unknown edition and changes nothing', async () => {
    const { tx, forget, service } = fixture();
    await expect(service.update('company', 'admin-1', { editionMode: 'SALES_ONLY' })).rejects.toBeDefined();
    expect(tx.companySetting.upsert).not.toHaveBeenCalled();
    expect(forget).not.toHaveBeenCalled();
  });

  it('leaves the edition alone when a different setting is saved', async () => {
    const { tx, service } = fixture('WAREHOUSE_ONLY');
    await service.update('company', 'admin-1', { managerName: 'Manager' });
    const update = tx.companySetting.upsert.mock.calls[0][0].update;
    expect(update.editionMode).toBeUndefined();
  });
});
