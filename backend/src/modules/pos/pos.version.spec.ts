import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { APP_VERSION, compareVersions, tillTooOldMessage } from '../../common/version';
import { PosService } from './pos.service';

/// A till older than the minimum the office accepts must stop, and must say so
/// in the approved words. The rule is checked on the machine and again here.
const COMPANY = 'company-1';
const USER = 'user-1';
const DEVICE = 'dev-1';

function build(minimum: string | null) {
  const prisma = {
    posDevice: { findFirst: jest.fn(async () => ({ id: DEVICE, companyId: COMPANY, branchId: 'b', code: 'POS-01', warehouseId: 'w', cashAccountId: 'c', bankAccountId: null, customerId: 'cu', userId: USER, allowOverIssue: true, revokedAt: null })), update: jest.fn(async () => ({})) },
    companySetting: { findUnique: jest.fn(async () => ({ posMinClientVersion: minimum })) },
    posSyncBatch: { create: jest.fn(async () => ({})), updateMany: jest.fn(async () => ({ count: 1 })) },
  };
  const service = new PosService(prisma as never, {} as never, {} as never, {} as never, {} as never, { record: jest.fn() } as never, {} as never, {} as never, {} as never);
  return { service, prisma };
}

describe('the version a till must be on', () => {
  it('compares dotted versions, not strings', () => {
    expect(compareVersions('0.1.0', '0.1.0')).toBe(0);
    expect(compareVersions('0.1.0', '0.2.0')).toBeLessThan(0);
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.2', '1.2.0')).toBe(0);
    expect(compareVersions('', '0.0.1')).toBeLessThan(0);
  });

  it('says the approved sentence with both versions in it', () => {
    expect(tillTooOldMessage('0.1.0', '0.2.0')).toBe(
      'عدم توافق الإصدار: إصدار البرنامج على الجهاز (0.1.0) مش متوافق مع إصدار السيرفر (0.2.0). الترحيل متوقف لحد تحديث البرنامج.',
    );
  });

  it('refuses a return from a till older than the minimum', async () => {
    const { service } = build('9.9.9');
    await expect(
      service.syncReturns(COMPANY, USER, { batchKey: 'b1', clientVersion: APP_VERSION, returns: [] } as never),
    ).rejects.toMatchObject({ response: { code: 'POS_VERSION_MISMATCH' } });
  });

  it('refuses a sale from a till older than the minimum', async () => {
    const { service } = build('9.9.9');
    await expect(
      service.syncSales(COMPANY, USER, { batchKey: 'b1s', clientVersion: APP_VERSION, sales: [] } as never),
    ).rejects.toMatchObject({ response: { code: 'POS_VERSION_MISMATCH' } });
  });

  it('accepts a till that is new enough, and one that names no version', async () => {
    const { service, prisma } = build(APP_VERSION);
    await expect(
      service.syncReturns(COMPANY, USER, { batchKey: 'b2', clientVersion: APP_VERSION, returns: [] } as never),
    ).resolves.toBeTruthy();
    await expect(
      service.syncReturns(COMPANY, USER, { batchKey: 'b3', returns: [] } as never),
    ).resolves.toBeTruthy();
    expect(prisma.posDevice.update).toHaveBeenCalled();
  });

  it('keeps the version it announces in step with package.json', () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, '../../../package.json'), 'utf8')) as { version: string };
    expect(pkg.version).toBe(APP_VERSION);
  });
});
