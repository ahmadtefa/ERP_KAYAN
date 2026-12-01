import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CompanySettingsService } from './company-settings.module';

const before = {
  companyId:'company',taxRate:new Prisma.Decimal(14),pricesIncludeTax:false,
  allowNegativeStock:false,inventoryValuation:'WEIGHTED_AVERAGE',approvalRequiredForJournal:false,
  segregationOfDuties:false,backupRetentionCount:10,backupIntervalHours:24,
  maxDiscountPercent:new Prisma.Decimal(100),showTaxIdOnQuotations:true,
  managerName:null,salesManagerName:null,salesManagerPhone:null,
};
function fixture() {
  const tx={companySetting:{findUnique:jest.fn().mockResolvedValue(before),
    upsert:jest.fn().mockResolvedValue({...before,managerName:'Synthetic manager'})},
    stockBalance:{count:jest.fn().mockResolvedValue(0)}};
  const prisma={$transaction:jest.fn(async (fn:(client:unknown)=>unknown)=>fn(tx))};
  const audit={recordRequired:jest.fn().mockResolvedValue(undefined)};
  return {tx,prisma,audit,service:new CompanySettingsService(prisma as any,audit as any)};
}
describe('company settings mandatory audit', () => {
  it('writes settings and audit through the same serializable transaction', async () => {
    const {tx,prisma,audit,service}=fixture();
    const result=await service.update('company','actor',{managerName:' Synthetic manager '});
    expect(result.managerName).toBe('Synthetic manager');
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:'Serializable'});
    expect(tx.companySetting.upsert).toHaveBeenCalledWith(expect.objectContaining({update:expect.objectContaining({managerName:'Synthetic manager'})}));
    expect(audit.recordRequired).toHaveBeenCalledWith(expect.objectContaining({entity:'company_settings',action:'UPDATE'}),tx);
  });
  it('propagates audit failure instead of reporting success', async () => {
    const {audit,service}=fixture();
    audit.recordRequired.mockRejectedValueOnce(new Error('synthetic audit failure'));
    await expect(service.update('company','actor',{managerName:'Synthetic manager'})).rejects.toThrow('synthetic audit failure');
  });
});

describe('stock count policies', () => {
  it('defaults to a visible count and a 24 hour stale threshold', async () => {
    const { service, tx } = fixture();
    const settings = await service.get('company', tx as never);
    expect(settings.blindStockCount).toBe(false);
    expect(settings.staleStockCountHours).toBe(24);
  });

  it('saves a blind count and a stale threshold through the same audited transaction', async () => {
    const { tx, audit, service } = fixture();
    await service.update('company', 'actor', { blindStockCount: true, staleStockCountHours: 12 });
    expect(tx.companySetting.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ blindStockCount: true, staleStockCountHours: 12 }),
      }),
    );
    expect(audit.recordRequired).toHaveBeenCalledWith(
      expect.objectContaining({ entity: 'company_settings', action: 'UPDATE' }),
      tx,
    );
  });

  it('refuses a stale threshold that is not a whole number of hours', async () => {
    const { service } = fixture();
    await expect(service.update('company', 'actor', { staleStockCountHours: -1 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.update('company', 'actor', { staleStockCountHours: 1.5 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('first read of a company with no settings row', () => {
  it('creates the defaults with one INSERT ... ON CONFLICT DO NOTHING, never a bare create (two first requests together must not collide)', async () => {
    const findUnique = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ ...before });
    const executed: string[] = [];
    const client = {
      $executeRaw: jest.fn(async (strings: TemplateStringsArray) => { executed.push(strings.join('?')); return 1; }),
      companySetting: { findUnique, create: jest.fn().mockRejectedValue(new Error('a bare create races')) },
    };
    const service = new CompanySettingsService({} as any, {} as any);
    const result = await service.get('company', client as any);
    expect(result.companyId).toBe('company');
    expect(client.companySetting.create).not.toHaveBeenCalled();
    expect(executed).toHaveLength(1);
    expect(executed[0]).toMatch(/INSERT INTO company_settings/);
    expect(executed[0]).toMatch(/ON CONFLICT \("companyId"\) DO NOTHING/);
    expect(findUnique).toHaveBeenCalledTimes(2);
  });
});
