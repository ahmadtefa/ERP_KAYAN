import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { WhatsappService } from './whatsapp.service';
import { normalizeWhatsAppNumber } from './whatsapp-provider';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const E1 = '99999999-9999-4999-8999-999999999901';
const E2 = '99999999-9999-4999-8999-999999999902';
const E3 = '99999999-9999-4999-8999-999999999903';

const vmReady =
  !!process.env.DATABASE_URL &&
  (process.env.NODE_OPTIONS ?? '').includes('--experimental-vm-modules');

/// Alerts that leave the machine, on a real database: what is queued, what is
/// sent, and what happens when the shop has picked a provider it has not
/// finished setting up.
(vmReady ? describe : describe.skip)('whatsapp employee alerts (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let notificationId: string;

  const serviceWith = (over: Record<string, unknown> = {}) =>
    new WhatsappService(prisma as never, {
      get: async () => ({
        whatsappEmployeeAlertsEnabled: true,
        whatsappProvider: 'local',
        whatsappSenderId: null,
        ...over,
      }),
    } as never);

  const alert = (severity: 'INFO' | 'WARNING' | 'CRITICAL', id = notificationId) => ({
    id,
    type: 'STOCK_BELOW_MINIMUM',
    severity,
    titleAr: 'صنف تحت الحد الأدنى',
    titleEn: 'Item below the minimum',
    bodyAr: 'المتبقي 3 علب، والحد 10.',
    bodyEn: '3 left, the minimum is 10.',
  });

  beforeEach(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    await prisma.$executeRawUnsafe('TRUNCATE companies CASCADE');
    await prisma.$executeRawUnsafe(
      `INSERT INTO companies(id,code,"nameEn","nameAr","updatedAt") VALUES ('${COMPANY}','CO','Company','شركة',now())`,
    );
    for (const [id, code, phone] of [
      [E1, 'E1', '+20 100 000 0001'],
      [E2, 'E2', '201000000002'],
      [E3, 'E3', null],
    ] as Array<[string, string, string | null]>) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO hr_employees(id,"companyId",code,"nameAr","nameEn","hireDate",status,phone,"updatedAt")
         VALUES ('${id}','${COMPANY}','${code}','موظف ${code}','Employee ${code}','2025-01-01','ACTIVE',${phone ? `'${phone}'` : 'NULL'},now())`,
      );
    }
    const notification = await prisma.notification.create({
      data: {
        companyId: COMPANY,
        type: 'STOCK_BELOW_MINIMUM',
        severity: 'WARNING',
        severityRank: 2,
        titleEn: 'Item below the minimum',
        titleAr: 'صنف تحت الحد الأدنى',
        dedupeKey: 'stock:below:1',
      },
    });
    notificationId = notification.id;
  });

  afterEach(async () => { await prisma.$disconnect(); });

  it('queues one message per employee who gave a number, and none for a note that is only informational', async () => {
    const service = serviceWith();
    expect(await service.enqueueForNotification(COMPANY, alert('WARNING'))).toBe(2);
    expect(await service.enqueueForNotification(COMPANY, alert('INFO'))).toBe(0);
    const rows = await prisma.whatsAppMessage.findMany({ where: { companyId: COMPANY } });
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.recipientPhone).sort()).toEqual(['201000000001', '201000000002']);
    expect(rows[0].body).toContain('المروه');
    expect(rows[0].body).toContain('المتبقي 3 علب');
  });

  it('never sends the same alert to the same employee twice', async () => {
    const service = serviceWith();
    expect(await service.enqueueForNotification(COMPANY, alert('CRITICAL'))).toBe(2);
    expect(await service.enqueueForNotification(COMPANY, alert('CRITICAL'))).toBe(0);
    expect(await prisma.whatsAppMessage.count({ where: { companyId: COMPANY } })).toBe(2);
  });

  it('delivers through the local provider and records that it did', async () => {
    const service = serviceWith();
    await service.enqueueForNotification(COMPANY, alert('WARNING'));
    const result = await service.deliverPending(COMPANY);
    expect(result).toEqual({ sent: 2, failed: 0, waiting: 0 });
    const rows = await prisma.whatsAppMessage.findMany({ where: { companyId: COMPANY } });
    for (const row of rows) {
      expect(row.status).toBe('SENT');
      expect(row.provider).toBe('local');
      expect(row.providerMessageId).toMatch(/^local-/);
      expect(row.sentAt).not.toBeNull();
      expect(row.attempts).toBe(1);
    }
  });

  it('sends nothing at all while the shop has the feature switched off', async () => {
    const service = serviceWith({ whatsappEmployeeAlertsEnabled: false });
    expect(await service.enqueueForNotification(COMPANY, alert('CRITICAL'))).toBe(0);
    expect(await prisma.whatsAppMessage.count({ where: { companyId: COMPANY } })).toBe(0);
  });

  it('leaves the message pending, with the reason, when the chosen provider is not set up', async () => {
    delete process.env.WHATSAPP_CLOUD_TOKEN;
    const service = serviceWith({ whatsappProvider: 'cloud', whatsappSenderId: null });
    const test = await service.sendTest(COMPANY, '+20 100 000 0009', 'رسالة تجريبية');
    expect(test.queued).toBe(false);
    expect(test.reason).toContain('access token');
    const rows = await prisma.whatsAppMessage.findMany({ where: { companyId: COMPANY } });
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('PENDING');
    expect(rows[0].lastError).toContain('access token');
  });

  it('shows the log newest first', async () => {
    const service = serviceWith();
    await service.enqueueForNotification(COMPANY, alert('WARNING'));
    await service.deliverPending(COMPANY);
    const log = await service.log(COMPANY, 10);
    expect(log.rows).toHaveLength(2);
    expect(log.rows[0].sentAt).not.toBeNull();
  });
});

describe('whatsapp numbers', () => {
  it('keeps the digits of a number written the way a person writes it', () => {
    expect(normalizeWhatsAppNumber('+20 100 000 0001')).toBe('201000000001');
    expect(normalizeWhatsAppNumber('0020-100-000-0001')).toBe('00201000000001');
    expect(normalizeWhatsAppNumber('0100 000 0001')).toBe('01000000001');
  });

  it('refuses what cannot be a number at all', () => {
    expect(normalizeWhatsAppNumber('')).toBeNull();
    expect(normalizeWhatsAppNumber(null)).toBeNull();
    expect(normalizeWhatsAppNumber('12345')).toBeNull();
    expect(normalizeWhatsAppNumber('+1234567890123456')).toBeNull();
  });
});
