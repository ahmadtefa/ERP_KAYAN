import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';

import { AllowQueryToken } from '../../common/decorators/allow-query-token.decorator';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { BackupFile, BackupService } from './backup.service';

interface UploadedBackup {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/// Taking a copy of the books, and putting one back.
///
/// Both operations need `admin.backup`. Taking a copy is harmless but contains
/// everything; putting one back replaces everything. Neither is a thing an
/// accountant doing their day's work should be able to do by accident.
@Controller('backup')
@RequirePermissions('admin.backup')
export class BackupController {
  constructor(
    private readonly service: BackupService,
    private readonly audit: AuditService,
  ) {}

  /// What a backup would contain right now, for the screen to show.
  @Get('summary')
  async summary(@CurrentUser() user: AuthUser) {
    const file = await this.service.summary(user.companyId);
    return {
      companyName: file.companyName,
      companyCode: file.companyCode,
      contains: file.counts,
      total: Object.values(file.counts).reduce((sum, count) => sum + count, 0),
    };
  }

  /// The guided sample data is an explicit download, not a hidden restore
  /// path. A person still reviews the JSON restore preview before replacing
  /// their current company.
  @Get('demo/download')
  @AllowQueryToken()
  async demoDownload(@Res() response: Response): Promise<void> {
    const body = await this.service.demoBackup();
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      'attachment; filename="kayan-company-backup-demo.json"',
    );
    response.setHeader('Content-Length', String(body.length));
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.end(body);
  }

  /// The backup itself, as a download.
  @Get('download')
  @AllowQueryToken()
  async download(
    @CurrentUser() user: AuthUser,
    @Res() response: Response,
  ): Promise<void> {
    const file = await this.service.create(user.companyId);
    // The company backup carries `backupRun`, whose `sizeBytes` is the
    // schema's only BigInt. Plain JSON.stringify throws on it, which failed
    // the whole download rather than one number. Write it as an exact decimal
    // string, the same way the reset safety backup does.
    const body = Buffer.from(
      JSON.stringify(
        file,
        (_key, value: unknown) =>
          typeof value === 'bigint' ? value.toString() : value,
        2,
      ),
      'utf8',
    );
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');

    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="kayan-backup-${file.companyCode}-${stamp}.json"`,
    );
    response.setHeader('Content-Length', String(body.length));
    response.setHeader('Cache-Control', 'no-store');
    response.end(body);

    // Who took a copy of the whole company, and when. This is the one event in
    // the audit trail that is worth recording even though nothing changed.
    await this.audit.record({
      companyId: user.companyId,
      userId: user.userId,
      action: 'BACKUP',
      entity: 'backup',
      entityId: null,
      after: { contains: file.counts, total: Object.values(file.counts).reduce((s, c) => s + c, 0) },
    });
  }

  /// Reads a backup file without touching anything, so the screen can say what
  /// is inside it and what it would replace.
  @Post('inspect')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 64 * 1024 * 1024 } }),
  )
  async inspect(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: UploadedBackup | undefined,
  ) {
    const parsed = this.parse(file);
    return this.service.inspect(parsed, user.companyId);
  }

  /// Puts a backup back.
  ///
  /// `replace=true` is required when the company already holds data: a restore
  /// never merges, because merging two sets of books produces a third set that
  /// never existed.
  // Replacing the books is more than taking a copy: it needs its own permission on top of admin.backup.
  @Post('restore')
  @RequirePermissions('admin.backup', 'admin.backup.restore')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 64 * 1024 * 1024 } }),
  )
  async restore(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: UploadedBackup | undefined,
    @Query() query: { replace?: string },
    @Body() body: { replace?: boolean },
    @Req() request: Request,
  ) {
    const parsed = this.parse(file);
    // The identity and the address travel into the transaction: a restore is
    // destructive enough that the audit trail has to name who did it and from
    // where, and the record is written inside the same transaction so it
    // cannot survive a restore that failed.
    return this.service.restore(parsed, user.companyId, {
      replace: query.replace === 'true' || body?.replace === true,
      actorUserId: user.userId,
      authority: user,
      ipAddress: request.ip ?? null,
      userAgent: request.headers['user-agent'] ?? null,
    });
  }

  private parse(file: UploadedBackup | undefined): BackupFile {
    if (!file?.buffer?.length) {
      throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'No file was uploaded.' });
    }
    if (file.size > 64 * 1024 * 1024) {
      throw new BadRequestException({ code: 'BACKUP_TOO_LARGE', message: 'ملف نسخة الشركة أكبر من 64 ميجابايت، وهو حد هذا المسار. استخدم النسخة الكاملة (.kayanbackup) من شاشة النسخ الاحتياطي فهي لا تخضع لهذا الحد. / ' +
          'The company backup file is over the 64 MB limit of this route. Use the complete backup (.kayanbackup) from the backup screen instead; it is not limited this way.' });
    }
    if (
      file.buffer.subarray(0, 5).toString('latin1') === 'PGDMP' ||
      file.originalname.toLowerCase().endsWith('.dump')
    ) {
      throw new BadRequestException({ code: 'BACKUP_PARSE_E038', message: 'هذا الملف هو أرشيف قاعدة بيانات PostgreSQL (.dump) وليس ملف نسخة احتياطية لبيانات الشركة بصيغة JSON. ' +
          'الملف يحتوي قاعدة البيانات فقط ولا يشمل الملفات والترخيص؛ الاستعادة الكاملة متوقفة حاليًا لحماية البيانات. احتفظ بالأرشيف وتواصل مع الدعم.' });
    }
    try {
      return JSON.parse(file.buffer.toString('utf8')) as BackupFile;
    } catch {
      throw new BadRequestException({ code: 'BACKUP_NOT_JSON', message: 'The file is not readable as a JSON company backup. It may be incomplete or invalid JSON.' });
    }
  }
}
