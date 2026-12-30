import {
  All,
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpException,
  Logger,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';

import { AuthUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { PluginFailure, PluginRuntime } from './plugin-runtime';
import { PluginService } from './plugin.service';
import { PluginStore } from './plugin-store';

/**
 * The frame's own routes, and the door every add-on route comes through.
 *
 * Add-on routes are not Nest controllers: they are dispatched from here so
 * that they pass the same guards as everything else - sign-in, the licence,
 * the edition, the rate limit - before a single line of add-on code runs. Two
 * checks are this file's own, because no core guard knows about add-ons: is
 * the add-on enabled for the company making the request, and does the person
 * hold the permission the route declares.
 */
/**
 * Grants a newer package renamed, and the permission that opened the screen
 * before the rename.
 *
 * The agriculture package moved its supplies issue and return forms from
 * `expenses.manage` to `supplies.issue` / `supplies.return`, which is right: a
 * form that moves stock needs the stock grant, not the expenses one. But the
 * person who was given the old grant had a working screen, and a rename that
 * silently takes it away is a regression he can only report, not fix. The old
 * grant keeps opening the screen; the new one is what a new grant uses.
 */
const RENAMED_GRANTS: Record<string, string[]> = {
  'plugin.agriculture.supplies.issue': ['plugin.agriculture.expenses.manage'],
  'plugin.agriculture.supplies.return': ['plugin.agriculture.expenses.manage'],
};

@Controller('plugins')
export class PluginController {
  private readonly logger = new Logger('Plugins');

  constructor(
    private readonly service: PluginService,
    private readonly store: PluginStore,
    private readonly runtime: PluginRuntime,
  ) {}

  /** Installing software on the installation is the owner's decision, not a company permission. */
  private requireOwner(user: AuthUser): void {
    if (!user?.isSuperAdmin) {
      throw new ForbiddenException({
        code: 'PLUGIN_OWNER_ONLY',
        message:
          'تركيب الإضافات أو إزالتها من صلاحيات صاحب البرنامج فقط. ' +
          'الإصلاح: اطلب من مدير النظام الأعلى تنفيذ الإجراء.',
      });
    }
  }

  /// Turning an add-on on is the decision of the administrator of the company
  /// it is turned on for, not only of the program's owner.
  ///
  /// A company created after the first one has its own administrator, and that
  /// person is deliberately not a program administrator: they administer their
  /// company and nothing else. Requiring the owner's flag here meant the
  /// add-ons screen - and the only place a key can be entered - was closed to
  /// every company but the first. Adding code to the installation stays the
  /// owner's decision ([requireOwner]); switching on what is already installed
  /// belongs to the company it runs in.
  private requireCompanyAdmin(user: AuthUser): void {
    const allowed =
      user?.isSuperAdmin === true || (user?.permissions ?? []).includes('admin.company.manage');
    if (!allowed) {
      throw new ForbiddenException({
        code: 'PLUGIN_COMPANY_ADMIN_ONLY',
        message:
          'تفعيل الإضافة للشركة من صلاحيات مدير الشركة. ' +
          'الإصلاح: اطلب من مدير الشركة تفعيلها، أو من صاحب البرنامج إن لم يكن لها مدير.',
      });
    }
  }

  /// A company administrator acts on their own company only; the program owner
  /// may act on any of them.
  private assertOwnCompany(user: AuthUser, companyId: string): void {
    if (user?.isSuperAdmin) return;
    if (user?.companyId !== companyId) {
      throw new ForbiddenException({
        code: 'PLUGIN_OTHER_COMPANY',
        message:
          'مينفعش تفعّل إضافة لشركة غير شركتك. ' +
          'الإصلاح: سجّل الدخول على الشركة المطلوبة وفعّلها من حساب مديرها.',
      });
    }
  }

  @Get()
  async list(@CurrentUser() user: AuthUser) {
    this.requireCompanyAdmin(user);
    const items = await this.service.list();
    if (user?.isSuperAdmin) return { items };
    // A company administrator sees the add-ons installed on the machine and
    // the state of their own company only: the other companies' states are
    // not theirs to read.
    return {
      items: items.map((item) => ({
        ...item,
        companies: item.companies.filter((company) => company.companyId === user?.companyId),
      })),
    };
  }

  /** What the shell may draw for this company. */
  @Get('screens')
  async screens(@CurrentUser() user: AuthUser) {
    const companyId = user?.companyId;
    if (!companyId) return { items: [] };
    return { items: await this.service.screensForCompany(companyId) };
  }

  @Post('inspect')
  async inspect(@CurrentUser() user: AuthUser, @Body() body: { packageBase64?: string }) {
    this.requireOwner(user);
    return this.service.inspect(this.decode(body?.packageBase64));
  }

  @Post('install')
  async install(
    @CurrentUser() user: AuthUser,
    @Body() body: { packageBase64?: string; confirmedUnsigned?: boolean },
  ) {
    this.requireOwner(user);
    // `confirmedUnsigned` is the owner's explicit acceptance of a package with no
    // vendor signature. It is the only way an unsigned package is installed, and
    // the answer says when it happened.
    return this.service.install(this.decode(body?.packageBase64), user.username ?? user.userId, {
      allowUnsigned: body?.confirmedUnsigned === true,
    });
  }

  /**
   * Installs what an add-on's Setup left for the program, without a restart:
   * the add-ons screen asks for this when it opens, so a package installed
   * while the program was running shows up without closing it.
   */
  /** The packages the inbox refused, and which of them the owner may accept (see the service). */
  @Get('inbox')
  inbox(@CurrentUser() user: AuthUser) {
    this.requireOwner(user);
    return { refused: this.service.refusedInbox() };
  }

  /** The owner accepting a package the inbox refused only for want of a signature. */
  @Post('inbox/accept')
  acceptRefused(@CurrentUser() user: AuthUser, @Body() body: { file?: string }) {
    this.requireOwner(user);
    return this.service.acceptRefused(String(body?.file ?? ''), user.username ?? user.userId);
  }

  @Post('reconcile')
  async reconcile(@CurrentUser() user: AuthUser) {
    this.requireOwner(user);
    return this.service.reconcileInbox(user.username ?? user.userId);
  }

  @Post(':id/activate')
  async activate(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { companyId?: string; key?: string },
  ) {
    this.requireCompanyAdmin(user);
    const companyId = String(body?.companyId ?? '').trim();
    const key = String(body?.key ?? '').trim();
    if (!companyId) {
      throw new BadRequestException({
        code: 'PLUGIN_COMPANY_REQUIRED',
        message: 'اختر الشركة اللي هتتفعّل عليها الإضافة. الإصلاح: افتح شاشة الشركات وانسخ رقم الشركة ثم أعد المحاولة.',
      });
    }
    if (!key) {
      throw new BadRequestException({
        code: 'PLUGIN_KEY_REQUIRED',
        message: 'مفتاح التفعيل مطلوب. الإصلاح: الصق مفتاح الإضافة اللي وصلك من المورّد.',
      });
    }
    this.assertOwnCompany(user, companyId);
    return this.service.activate(id, companyId, key, user.username ?? user.userId);
  }

  @Post(':id/deactivate')
  async deactivate(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: { companyId?: string }) {
    this.requireCompanyAdmin(user);
    const companyId = String(body?.companyId ?? '').trim();
    if (!companyId) {
      throw new BadRequestException({ code: 'PLUGIN_COMPANY_REQUIRED', message: 'اختر الشركة المطلوب إيقاف الإضافة عليها.' });
    }
    this.assertOwnCompany(user, companyId);
    return this.service.deactivate(id, companyId, user.username ?? user.userId);
  }

  @Delete(':id')
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('dropData') dropData?: string,
  ) {
    this.requireOwner(user);
    return this.service.remove(id, { dropData: String(dropData ?? '').toLowerCase() === 'true' }, user.username ?? user.userId);
  }

  /**
   * Every add-on request lands here.
   *
   * Declared last on purpose: the frame's own routes above must match first, so
   * an add-on can never claim `/plugins/screens`.
   */
  @All(':pluginId/*path')
  async dispatch(
    @CurrentUser() user: AuthUser,
    @Param('pluginId') pluginId: string,
    @Param('path') path: string | string[],
    @Req() request: { method?: string },
    @Query() query: Record<string, string>,
    @Body() body: unknown,
  ): Promise<unknown> {
    const companyId = user?.companyId;
    if (!companyId) {
      throw new ForbiddenException({
        code: 'PLUGIN_NO_COMPANY',
        message: 'الجلسة الحالية مش مرتبطة بشركة، فمش ممكن استخدام إضافة.',
      });
    }
    if (!(await this.store.isEnabledForCompany(pluginId, companyId))) {
      throw new ForbiddenException({
        code: 'PLUGIN_NOT_ENABLED',
        message:
          `الإضافة «${pluginId}» مش مفعّلة للشركة الحالية. ` +
          'الإصلاح: فعّل الإضافة لهذه الشركة من شاشة الإضافات بمفتاح التفعيل الخاص بها.',
      });
    }

    const segments = (Array.isArray(path) ? path.join('/') : String(path ?? '')).split('/').filter(Boolean);
    const matched = this.runtime.match(pluginId, request?.method ?? 'GET', segments);
    if (!matched) {
      throw new HttpException(
        { code: 'PLUGIN_ROUTE_NOT_FOUND', message: `الإضافة «${pluginId}» مفيش فيها مسار بالشكل المطلوب.` },
        404,
      );
    }

    const held = user.permissions ?? [];
    // A picker route is readable by whoever may open the form it fills: an
    // empty dropdown on a screen the person may open is not a permission they
    // can fix, it is a screen that cannot be used.
    const alsoAllowed = [
      ...(RENAMED_GRANTS[matched.route.permission] ?? []),
      ...this.runtime.pickerPermissionsFor(pluginId, matched.route.path),
    ];
    const allowed =
      held.includes(matched.route.permission) || alsoAllowed.some((code) => held.includes(code));
    if (!user.isSuperAdmin && !allowed) {
      throw new ForbiddenException({
        code: 'PLUGIN_PERMISSION_REQUIRED',
        message:
          'ليس لديك صلاحية تنفيذ هذا الإجراء داخل الإضافة. ' +
          'اطلب من مدير النظام منح هذه الصلاحية لدورك من شاشة الأدوار والصلاحيات.',
      });
    }

    try {
      return await this.runtime.invoke(pluginId, matched.route, {
        user,
        companyId,
        params: matched.params,
        query: query ?? {},
        body,
      });
    } catch (error) {
      if (error instanceof PluginFailure) {
        throw new HttpException({ code: 'PLUGIN_REFUSED', message: error.message }, error.status);
      }
      this.logger.error(`Add-on ${pluginId} failed on ${request?.method} ${segments.join('/')}: ${(error as Error).message}`);
      throw new HttpException(
        {
          code: 'PLUGIN_FAILED',
          message: 'حصل خطأ داخل الإضافة ولم يتم تنفيذ العملية. الإصلاح: أعد المحاولة، ولو تكرر الخطأ راجع سجل البرنامج.',
        },
        500,
      );
    }
  }

  private decode(value: string | undefined): Buffer {
    const text = String(value ?? '').trim();
    if (!text) {
      throw new BadRequestException({
        code: 'PLUGIN_PACKAGE_REQUIRED',
        message: 'ملف الإضافة مطلوب. الإصلاح: اختر ملف .kplugin ثم أعد المحاولة.',
      });
    }
    const buffer = Buffer.from(text, 'base64');
    if (buffer.length === 0) {
      throw new BadRequestException({
        code: 'PLUGIN_PACKAGE_UNREADABLE',
        message: 'ملف الإضافة غير مقروء. الإصلاح: اختر ملف .kplugin سليم وأعد المحاولة.',
      });
    }
    return buffer;
  }
}
