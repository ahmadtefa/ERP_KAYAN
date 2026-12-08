import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { CompanySettingsService } from '../../common/settings/company-settings.module';
import {
  CloudWhatsAppProvider,
  LocalWhatsAppProvider,
  ProviderNotConfiguredError,
  WhatsAppProvider,
  WhatsAppProviderName,
  normalizeWhatsAppNumber,
} from './whatsapp-provider';

/// What the notification centre hands over: the row it just wrote, and the
/// words a person would read.
export interface WhatsAppAlertInput {
  id: string;
  type: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  titleAr: string;
  titleEn: string;
  bodyAr?: string | null;
  bodyEn?: string | null;
}

export interface WhatsAppConfig {
  enabled: boolean;
  provider: WhatsAppProviderName;
  senderId: string | null;
}

/**
 * The alerts that leave the machine, and the record of what was attempted.
 *
 * Every message is written down before it is sent, so the shop can see what
 * went out, to which number, through which provider, and what the provider
 * said when it refused. Which company carries it is a setting: the default
 * provider records the message and sends nothing, and the real one reports
 * itself unready until the shop has put its own account details in.
 */
@Injectable()
export class WhatsappService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly settings?: CompanySettingsService,
  ) {}

  /// The provider the settings name, built with what the machine can supply.
  providerFor(name: WhatsAppProviderName, senderId: string | null): WhatsAppProvider {
    if (name === 'cloud') {
      return new CloudWhatsAppProvider({
        token: process.env.WHATSAPP_CLOUD_TOKEN ?? null,
        phoneNumberId: senderId,
      });
    }
    return new LocalWhatsAppProvider();
  }

  async config(companyId: string): Promise<WhatsAppConfig> {
    const settings = this.settings ? await this.settings.get(companyId) : null;
    const raw = settings as
      | { whatsappEmployeeAlertsEnabled?: boolean; whatsappProvider?: string; whatsappSenderId?: string | null }
      | null;
    const provider: WhatsAppProviderName = raw?.whatsappProvider === 'cloud' ? 'cloud' : 'local';
    return {
      enabled: raw?.whatsappEmployeeAlertsEnabled === true,
      provider,
      senderId: raw?.whatsappSenderId ?? null,
    };
  }

  /// One message per active employee who gave a number, for one alert.
  ///
  /// A note that is merely informational stays in the centre: a phone that
  /// buzzes for everything stops being read. Returns how many were queued.
  async enqueueForNotification(companyId: string, alert: WhatsAppAlertInput): Promise<number> {
    if (alert.severity === 'INFO') return 0;
    const config = await this.config(companyId);
    if (!config.enabled) return 0;
    const employees = await this.employeesWithPhones(companyId);
    if (employees.length === 0) return 0;
    const body = this.body(alert);
    let queued = 0;
    for (const employee of employees) {
      const phone = normalizeWhatsAppNumber(employee.phone);
      if (!phone) continue;
      const created = await this.prisma.whatsAppMessage.createMany({
        data: [
          {
            companyId,
            notificationId: alert.id,
            employeeId: employee.id,
            recipientPhone: phone,
            recipientName: employee.name,
            kind: alert.type,
            body,
            provider: config.provider,
            status: 'PENDING',
          },
        ],
        skipDuplicates: true,
      });
      queued += created.count;
    }
    return queued;
  }

  /// Try every message that is still waiting. A provider that is not set up
  /// leaves its messages pending with the reason beside them, so they go out
  /// the moment the shop finishes setting it up instead of being lost.
  async deliverPending(companyId: string, limit = 50): Promise<{ sent: number; failed: number; waiting: number }> {
    const config = await this.config(companyId);
    const provider = this.providerFor(config.provider, config.senderId);
    const pending = await this.prisma.whatsAppMessage.findMany({
      where: { companyId, status: 'PENDING' },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    let sent = 0;
    let failed = 0;
    let waiting = 0;
    for (const row of pending) {
      try {
        const result = await provider.send({ to: row.recipientPhone, body: row.body });
        await this.prisma.whatsAppMessage.update({
          where: { id: row.id },
          data: {
            status: 'SENT',
            provider: provider.name,
            providerMessageId: result.providerMessageId,
            attempts: row.attempts + 1,
            sentAt: new Date(),
            lastError: null,
          },
        });
        sent += 1;
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown';
        const notConfigured = error instanceof ProviderNotConfiguredError;
        await this.prisma.whatsAppMessage.update({
          where: { id: row.id },
          data: {
            status: notConfigured ? 'PENDING' : 'FAILED',
            provider: provider.name,
            attempts: row.attempts + 1,
            lastError: reason,
          },
        });
        if (notConfigured) waiting += 1;
        else failed += 1;
      }
    }
    return { sent, failed, waiting };
  }

  /// The delivery log, newest first, for the screen that shows what was sent.
  async log(companyId: string, limit = 100) {
    const rows = await this.prisma.whatsAppMessage.findMany({
      where: { companyId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 500),
    });
    return { rows: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString(), sentAt: row.sentAt?.toISOString() ?? null })) };
  }

  /// One message to one number, so the shop can prove the provider works
  /// before trusting it with the day's alerts.
  async sendTest(companyId: string, phone: string, body: string) {
    const config = await this.config(companyId);
    const normalized = normalizeWhatsAppNumber(phone);
    if (!normalized) {
      return { queued: false, reason: 'رقم غير صالح. / The number is not valid.' };
    }
    const row = await this.prisma.whatsAppMessage.create({
      data: {
        companyId,
        notificationId: null,
        employeeId: null,
        recipientPhone: normalized,
        recipientName: null,
        kind: 'TEST',
        body,
        provider: config.provider,
        status: 'PENDING',
      },
    });
    const provider = this.providerFor(config.provider, config.senderId);
    try {
      const result = await provider.send({ to: normalized, body });
      const sent = await this.prisma.whatsAppMessage.update({
        where: { id: row.id },
        data: {
          status: 'SENT',
          providerMessageId: result.providerMessageId,
          attempts: 1,
          sentAt: new Date(),
        },
      });
      return { queued: true, message: sent };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown';
      const updated = await this.prisma.whatsAppMessage.update({
        where: { id: row.id },
        data: {
          status: error instanceof ProviderNotConfiguredError ? 'PENDING' : 'FAILED',
          attempts: 1,
          lastError: reason,
        },
      });
      return { queued: false, reason, message: updated };
    }
  }

  private async employeesWithPhones(companyId: string): Promise<Array<{ id: string; name: string | null; phone: string }>> {
    return this.prisma.$queryRaw<Array<{ id: string; name: string | null; phone: string }>>(Prisma.sql`
      SELECT id,
             COALESCE(NULLIF("nameAr", ''), "nameEn") AS name,
             phone
        FROM hr_employees
       WHERE "companyId" = ${companyId}::uuid
         AND status = 'ACTIVE'
         AND phone IS NOT NULL
    `);
  }

  /// What the employee reads: the alert in Arabic, with its own figures, and
  /// the line that says where it came from.
  private body(alert: WhatsAppAlertInput): string {
    const detail = alert.bodyAr ?? alert.bodyEn ?? '';
    const lines = [alert.titleAr, detail].filter((line) => line.trim().length > 0);
    return `${lines.join('\n')}\n— المروه`;
  }
}
