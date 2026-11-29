import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { ListAuditLogsDto } from './dto/audit-log.dto';

/**
 * Reads the audit trail written by AuditService.
 *
 * The trail is append-only: nothing here creates, edits or deletes a record,
 * and it is scoped to the reader's own company.
 */
@Injectable()
export class AuditLogsService {
  constructor(private readonly prisma: PrismaService) {}

  /// The UTC instant at which the given calendar day starts in the given time zone.
  private zonedDayStart(day: string, timeZone: string): Date {
    const [y, m, d] = day.split('-').map(Number);
    const guess = Date.UTC(y, m - 1, d);
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    }).formatToParts(new Date(guess));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const asLocal = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
    return new Date(guess - (asLocal - guess));
  }

  private nextDay(day: string): string {
    const [y, m, d] = day.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  }

  private validZone(zone: string | null | undefined): string {
    if (!zone) return 'Africa/Cairo';
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: zone });
      return zone;
    } catch {
      return 'Africa/Cairo';
    }
  }

  private async companyZone(companyId: string): Promise<string> {
    try {
      const row = await this.prisma.company.findFirst({ where: { id: companyId }, select: { timezone: true } });
      return this.validZone(row?.timezone);
    } catch (error) {
      // The audit trail must still open when the company row cannot be read; the default zone is Cairo.
      console.warn('audit log: company time zone unavailable, using Africa/Cairo', error instanceof Error ? error.message : error);
      return 'Africa/Cairo';
    }
  }

  async list(companyId: string, query: ListAuditLogsDto) {
    const zone = await this.companyZone(companyId);
    const dayOnly = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 50;

    const where: Prisma.AuditLogWhereInput = {
      companyId,
      ...(query.action ? { action: query.action } : {}),
      ...(query.entity ? { entity: query.entity } : {}),
      ...(query.entityId ? { entityId: query.entityId } : {}),
      ...(query.userId ? { userId: query.userId } : {}),
      ...(query.from || query.to
        ? {
            createdAt: {
              ...(query.from ? { gte: dayOnly(query.from) ? this.zonedDayStart(query.from, zone) : new Date(query.from) } : {}),
              // A bare date means "through that whole day" in the company's time zone.
              ...(query.to
                ? {
                    lt: dayOnly(query.to)
                      ? this.zonedDayStart(this.nextDay(query.to), zone)
                      : new Date(query.to),
                  }
                : {}),
            },
          }
        : {}),
    };

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { user: { select: { username: true, fullNameEn: true } } },
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return {
      items: rows.map((row) => ({
        id: row.id,
        createdAt: row.createdAt,
        action: row.action,
        entity: row.entity,
        entityId: row.entityId,
        userId: row.userId,
        username: row.user?.username ?? null,
        userFullName: row.user?.fullNameEn ?? null,
        before: row.beforeJson ?? null,
        after: row.afterJson ?? null,
        ipAddress: row.ipAddress,
      })),
      total,
      page,
      pageSize,
    };
  }
}
