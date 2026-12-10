import { Prisma } from '@prisma/client';

import { CompanySettingsService } from './company-settings.module';

/// Selling stock that carries no cost books the whole price as profit, so the
/// company has to say it means to sell that way. The setting exists, defaults
/// to off, and can be turned on and off again.
const row = (allowZeroCostSale: boolean) => ({
  companyId: 'company',
  taxRate: new Prisma.Decimal(14),
  pricesIncludeTax: false,
  allowZeroCostSale,
  inventoryValuation: 'WEIGHTED_AVERAGE',
  approvalRequiredForJournal: false,
  segregationOfDuties: false,
  backupRetentionCount: 10,
  backupIntervalHours: 24,
  maxDiscountPercent: new Prisma.Decimal(100),
  showTaxIdOnQuotations: true,
  managerName: null,
  salesManagerName: null,
  salesManagerPhone: null,
});

function fixture(allowZeroCostSale = false) {
  const tx = {
    companySetting: {
      findUnique: jest.fn().mockResolvedValue(row(allowZeroCostSale)),
      upsert: jest.fn().mockResolvedValue(row(true)),
    },
  };
  const prisma = { $transaction: jest.fn(async (fn: (client: unknown) => unknown) => fn(tx)) };
  const audit = { recordRequired: jest.fn().mockResolvedValue(undefined) };
  return { tx, service: new CompanySettingsService(prisma as never, audit as never) };
}

describe('the zero-cost sale setting', () => {
  it('reads off by default, so an uncosted sale is refused', async () => {
    const { service, tx } = fixture(false);
    const settings = await service.get('company', tx as never);
    expect(settings.allowZeroCostSale).toBe(false);
  });

  it('is written when the company turns it on, and audited', async () => {
    const { service, tx } = fixture(false);
    const auditCalls = (service as unknown as { audit: { recordRequired: jest.Mock } }).audit;
    await service.update('company', 'actor', { allowZeroCostSale: true });
    expect(tx.companySetting.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: expect.objectContaining({ allowZeroCostSale: true }) }),
    );
    expect(auditCalls.recordRequired).toHaveBeenCalled();
  });

  it('reads back on once it is on', async () => {
    const { service, tx } = fixture(true);
    const settings = await service.get('company', tx as never);
    expect(settings.allowZeroCostSale).toBe(true);
  });
});
