import { canReadPurchasePrice } from '../../common/auth/cost-visibility';
import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ArgumentsHost, Catch, ExceptionFilter, PayloadTooLargeException, UseFilters } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';

import { AllowQueryToken } from '../../common/decorators/allow-query-token.decorator';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { IMPORT_KINDS, ImportKind, ImportService } from './import.service';

/// What the upload arrives as. Declared here rather than pulled from
/// @types/multer, because that is the only thing this file needs from it.
interface UploadedSpreadsheet {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/// Which permission each import needs.
///
/// It is the permission to create that kind of record by hand. Anybody who may
/// add a customer one at a time may add a hundred from a file; nobody else may.
/// The check is written out here rather than declared with @RequirePermissions
/// because the required permission depends on the kind in the path, and that
/// decorator takes a fixed list.
const PERMISSION: Record<ImportKind, string> = {
  customers: 'parties.customers.create',
  suppliers: 'parties.suppliers.create',
  items: 'inventory.items.create',
  'chart-of-accounts': 'accounting.accounts.create',
  'opening-balances': 'accounting.openingbalances.manage',
  // The same grant the limits screen asks for before it saves a threshold.
  'item-thresholds': 'inventory.warehouses.manage',
};

/// Downloading a blank template writes nothing, so for opening balances it is
/// a read: a viewer who may see the opening figures may also see which columns
/// the importer expects. Uploading stays with `manage` above, because that is
/// what actually posts figures. Every other kind keeps one permission for both
/// halves of the workflow.
const TEMPLATE_PERMISSION: Record<ImportKind, string> = {
  ...PERMISSION,
  'opening-balances': 'accounting.openingbalances.read',
};

export const IMPORT_PERMISSIONS = PERMISSION;
export const IMPORT_TEMPLATE_PERMISSIONS = TEMPLATE_PERMISSION;

/// The largest spreadsheet the import will read. A catalogue of a thousand
/// items is a few hundred kilobytes, so this is not a working limit; it is
/// there to refuse a file that is not the file the person meant to send
/// without making them wonder why their real catalogue was rejected.
export const IMPORT_MAX_FILE_BYTES = 100 * 1024 * 1024;

/// The size a person is told about, in the same units the refusal uses.
export const IMPORT_MAX_FILE_MEGABYTES = IMPORT_MAX_FILE_BYTES / (1024 * 1024);

/// Multer refuses an oversized upload before the handler runs, with a bare
/// English "File too large". This turns that into the same kind of answer the
/// rest of the import gives: what the limit is, and what to do about it.
@Catch(PayloadTooLargeException)
export class ImportFileTooLargeFilter implements ExceptionFilter {
  catch(_exception: PayloadTooLargeException, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<{ status: (code: number) => { json: (body: unknown) => void } }>();
    response.status(413).json({
      code: 'IMPORT_FILE_TOO_LARGE',
      message:
        `حجم الملف أكبر من المسموح (${IMPORT_MAX_FILE_MEGABYTES} ميجابايت). ` +
        'اقسم الملف إلى أجزاء أصغر أو احذف الأعمدة غير المستخدمة ثم أعد المحاولة. ' +
        `/ The file is larger than the ${IMPORT_MAX_FILE_MEGABYTES} MB limit.`,
      params: { maxMegabytes: String(IMPORT_MAX_FILE_MEGABYTES) },
    });
  }
}

@Controller('import')
export class ImportController {
  constructor(private readonly service: ImportService) {}

  /// The spreadsheet to fill in, with the right columns and an example row.
  @Get('templates/:kind')
  @AllowQueryToken()
  async template(
    @CurrentUser() user: AuthUser,
    @Param('kind') kind: string,
    @Res() response: Response,
  ): Promise<void> {
    const slug = this.kind(kind);
    // Either the read grant or the manage grant may fetch the blank sheet.
    this.allowed(user, [TEMPLATE_PERMISSION[slug], PERMISSION[slug]]);

    const body = await this.service.template(slug, user.companyId, {
      mayWritePurchasePrice: canReadPurchasePrice(user),
    });
    response.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="kayan-import-${slug}.xlsx"`,
    );
    response.setHeader('Cache-Control', 'no-store');
    response.end(body);
  }

  /// Reads the uploaded file.
  ///
  /// `dryRun=true` reports what would happen and writes nothing, which is what
  /// the screen shows first. `mode=insert` leaves records that already exist
  /// alone and counts them as skipped; `mode=upsert` updates them instead.
  @Post(':kind')
  @UseFilters(ImportFileTooLargeFilter)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: IMPORT_MAX_FILE_BYTES } }),
  )
  async upload(
    @CurrentUser() user: AuthUser,
    @Param('kind') kind: string,
    @UploadedFile() file: UploadedSpreadsheet | undefined,
    @Query() query: { dryRun?: string; mode?: string; clearBlankTaxRates?: string },
  ) {
    const slug = this.kind(kind);
    this.allowed(user, [PERMISSION[slug]]);
    // Upsert can modify existing master records; create-only users must not
    // bypass the update permission by uploading a spreadsheet.
    if (!user.isSuperAdmin && query.mode === 'upsert') {
      const updatePermission: Partial<Record<ImportKind, string>> = {
        customers: 'parties.customers.update',
        suppliers: 'parties.suppliers.update',
        items: 'inventory.items.update',
        'item-thresholds': 'inventory.warehouses.manage',
      };
      const needed = updatePermission[slug];
      if (needed && !user.permissions.includes(needed)) {
        throw new ForbiddenException({ code: 'IMPORT_UPLOAD_E116', message: `ليس لديك صلاحية تعديل السجلات الموجودة بالاستيراد (${needed}). ` +
            'اطلب من مدير النظام منح هذه الصلاحية لدورك من شاشة الأدوار والصلاحيات. ' +
            `/ Missing permission: ${needed}. Ask an administrator to grant it to your role.`, params: { permission: needed } });
      }
    }

    if (!file) {
      throw new BadRequestException({ code: 'IMPORT_NO_FILE', message: 'No file arrived. Choose a .xlsx or .csv file and try again.' });
    }

    return this.service.run(slug, user.companyId, user.userId, file, {
      dryRun: query.dryRun === 'true' || query.dryRun === '1',
      mode: query.mode === 'upsert' ? 'upsert' : 'insert',
      // Off unless the file's owner asks for it: a blank cell means "leave the rate
      // that is there", never "set it to zero". A file exported and re-imported
      // used to zero every rate it did not carry, and nobody saw it until a tax
      // report did.
      clearBlankTaxRates: slug === 'items' && query.clearBlankTaxRates === 'true',
      // The same grant the item screen asks for before it shows what the goods
      // cost the company.
      mayWritePurchasePrice: canReadPurchasePrice(user),
    }, user.branchId, user.isSuperAdmin);
  }

  private kind(value: string): ImportKind {
    if (!IMPORT_KINDS.includes(value as ImportKind)) {
      throw new BadRequestException({ code: 'IMPORT_KIND_UNKNOWN', message: `Unknown import "${value}". Known imports: ${IMPORT_KINDS.join(', ')}.` });
    }
    return value as ImportKind;
  }

  private allowed(user: AuthUser, needed: readonly string[]): void {
    if (user.isSuperAdmin) return;
    if (needed.some((code) => user.permissions.includes(code))) return;
    throw new ForbiddenException({ code: 'IMPORT_ALLOWED_E117', message: `ليس لديك صلاحية استخدام هذا الاستيراد (${needed.join(' or ')}). ` +
        'اطلب من مدير النظام منح هذه الصلاحية لدورك من شاشة الأدوار والصلاحيات، ثم أعد المحاولة. ' +
        `/ Missing permission: ${needed.join(' or ')}. Ask an administrator to grant it to your role, then try again.`, params: { permission: needed.join(' or ') } });
  }
}
