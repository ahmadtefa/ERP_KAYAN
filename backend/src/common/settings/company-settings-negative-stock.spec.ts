import { Prisma } from '@prisma/client';
import { CompanySettingsService } from './company-settings.module';

// The setting that let a stock issue take a shelf below zero is gone. It is
// not enough that the stock code stops reading it: the settings surface must
// not accept it or hand it back, or a client would believe it still works.
const row = {
  companyId: 'company',
  taxRate: new Prisma.Decimal(14),
  pricesIncludeTax: false,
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
};

function fixture() {
  const tx = {
    companySetting: {
      findUnique: jest.fn().mockResolvedValue(row),
      upsert: jest.fn().mockResolvedValue(row),
    },
  };
  const prisma = { $transaction: jest.fn(async (fn: (client: unknown) => unknown) => fn(tx)) };
  const audit = { recordRequired: jest.fn().mockResolvedValue(undefined) };
  return { tx, prisma, audit, service: new CompanySettingsService(prisma as never, audit as never) };
}

describe('the removed negative-stock setting', () => {
  it('is not part of the settings the screen reads', async () => {
    const { service, tx } = fixture();
    const settings = await service.get('company', tx as never);
    expect(settings).not.toHaveProperty('allowNegativeStock');
  });

  it('is not written even when an old client sends it', async () => {
    const { service, tx, audit } = fixture();
    await service.update('company', 'actor', { allowNegativeStock: true, managerName: 'Synthetic manager' });
    const written = tx.companySetting.upsert.mock.calls[0][0].update;
    expect(written).not.toHaveProperty('allowNegativeStock');
    expect(written.managerName).toBe('Synthetic manager');
    expect(audit.recordRequired).toHaveBeenCalled();
  });

  it('is not handed back after an update either', async () => {
    const { service } = fixture();
    const updated = await service.update('company', 'actor', { allowNegativeStock: false });
    expect(updated).not.toHaveProperty('allowNegativeStock');
  });
});
