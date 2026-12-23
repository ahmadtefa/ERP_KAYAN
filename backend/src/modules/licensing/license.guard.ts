import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';

import { LicensingService } from './licensing.service';

/**
 * What an expired or suspended licence stops, and what it must not stop.
 *
 * It stops business writes: invoices, vouchers, journals, stock - everything
 * that turns into the customer's books. When the licence is merely EXPIRED, reads
 * (GET) stay open so records, reports and exports can still be viewed; every
 * other blocked state stops reads too. It never stops:
 *
 *  * signing in, because the licence screen is behind the login;
 *  * the licence routes themselves, because that is where a renewal key is
 *    entered;
 *  * health, so the desktop shell can still see whether the server is up;
 *  * first-run setup, so a fresh installation can be prepared;
 *  * **backups and restores**, because turning an expired licence into a
 *    reason that the customer cannot save their data would be a much worse
 *    failure than the expiry itself.
 *
 * Only `LICENSE_ENFORCEMENT=enforce` blocks anything. `warn` reports the state
 * and lets the program run, which is what development and the test suites use;
 * `off` does not even report.
 */
@Injectable()
export class LicenseGuard implements CanActivate {
  /** Paths that stay reachable whatever the licence says. */
  private static readonly alwaysAllowed = [
    '/auth',
    '/license',
    '/health',
    '/setup',
    '/backup',
  ];

  constructor(private readonly licensing: LicensingService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.licensing.isEnforced()) return true;

    const request = context.switchToHttp().getRequest<{
      path?: string;
      url?: string;
      route?: { path?: string };
      method?: string;
      user?: { companyId?: string };
    }>();
    const raw = request.route?.path ?? request.path ?? request.url ?? '';
    const rawPath = raw.split('?')[0];

    // Express/Nest can expose either the controller path (/health) or the
    // fully prefixed URL (/api/v1/health), depending on which request property
    // is populated. Normalize the known API prefix before checking the escape
    // routes. Otherwise the health probe can enter licence-status/database
    // work before the controller runs, defeating the repair tool's liveness
    // check when the database or licence store is slow.
    const path = rawPath.replace(/^\/api\/v1(?=\/|$)/, '') || '/';

    if (
      LicenseGuard.alwaysAllowed.some(
        (prefix) => path === prefix || path.startsWith(`${prefix}/`),
      )
    ) {
      return true;
    }

    // Use the same observation for the decision and the error, avoiding a
    // second filesystem read and inconsistent diagnostics during a repair.
    // The licence that decides is the signed-in company's own: an expired
    // licence stops that company, not the companies beside it. Routes without
    // a company (sign-in, health, licence screen) keep the installation's.
    const status = await this.licensing.status({ companyId: request.user?.companyId });
    if (!status.blocked) return true;
    // An expired licence stops writing, not reading: the customer can still open,
    // print and export their own records (and take a backup) while they renew.
    // Only EXPIRED gets this; a revoked, wrong-machine, not-yet-valid, clock or
    // missing-key state still blocks everything, as before.
    const method = String(request.method ?? '').toUpperCase();
    if (
      status.configured !== false &&
      status.state === 'EXPIRED' &&
      (method === 'GET' || method === 'HEAD' || method === 'OPTIONS')
    ) {
      return true;
    }
    throw new ForbiddenException({
      detail: status.configured === false
        ? 'تعذّر التحقق من مفتاح الترخيص العام. احتفظ بالبيانات وتواصل مع الدعم لاستعادة المفتاح المعتمد. / The licence verification key is unavailable or does not match this installation. Preserve the data and contact support to restore the approved key.'
        : licenceMessage(status.state),
      code:
        status.configured === false
          ? 'LICENSE_PUBLIC_KEY_MISSING'
          : status.state === 'WRONG_MACHINE'
          ? 'LICENSE_WRONG_MACHINE'
          : status.state === 'REVOKED'
          ? 'LICENSE_REVOKED'
          : status.state === 'INVALID_STATUS'
          ? 'LICENSE_STATUS_INVALID'
          : status.state === 'NOT_YET_VALID'
          ? 'LICENSE_NOT_YET_VALID'
          : status.state === 'EXPIRED'
          ? 'LICENSE_EXPIRED'
          : status.state === 'SUSPENDED'
            ? 'LICENSE_CLOCK_TAMPERED'
            : 'LICENSE_REQUIRED',
      license: {
        state: status.state,
        expiresAt: status.expiresAt,
        perpetual: status.perpetual,
      },
    });
  }
}

export function licenceMessage(state: string): string {
  if (state === 'REVOKED' || state === 'INVALID_STATUS') {
    return (
      'حالة الترخيص غير صالحة: إما إنه ملغى، أو إن الصف اللي في قاعدة البيانات مش متحقق منه بمفتاح موقّع من المورّد. ' +
      'البيانات محفوظة كما هي. افتح شاشة الترخيص وأدخل مفتاح الترخيص تاني (ده بيسجّل الإثبات)، أو تواصل مع المورّد لو المفتاح مش معاك. ' +
      '/ The licence is revoked, or the stored row is not proven by a vendor-signed key. All data is intact; open the licence screen and enter the licence key again (that stores the proof), or contact the supplier.'
    );
  }
  if (state === 'NOT_YET_VALID') {
    return 'لم يبدأ سريان الترخيص بعد. تحقق من تاريخ الجهاز وتواصل مع المورّد. / This licence is not yet valid. Check the system date and contact the supplier.';
  }
  if (state === 'WRONG_MACHINE') {
    return 'الترخيص مخصص لجهاز آخر. البيانات محفوظة؛ تواصل مع المورّد لطلب نقل معتمد. / This licence belongs to another computer. Preserve the data and request an authorised transfer.';
  }
  if (state === 'EXPIRED') {
    return (
      'انتهت صلاحية ترخيص هذا البرنامج. البيانات محفوظة كما هي ولم يُحذف منها شيء. ' +
      'افتح شاشة الترخيص وأدخل مفتاح التجديد لمواصلة العمل. ' +
      '/ The licence for this program has expired. All data is intact; open the licence screen and enter a renewal key.'
    );
  }
  if (state === 'SUSPENDED') {
    return (
      'أوقف البرنامج العمل لأن تاريخ الجهاز يسبق آخر تشغيل مسجّل بفارق كبير، وهو ما يحدث عند إرجاع التاريخ للالتفاف على انتهاء الترخيص. ' +
      'صحّح التاريخ والوقت في ويندوز ثم أكّد الحالة من شاشة الترخيص. ' +
      '/ The program is suspended because the system date is earlier than the last recorded run. Correct the date and time in Windows, then confirm on the licence screen.'
    );
  }
  return (
    'هذا البرنامج غير مرخّص على هذا الجهاز بعد. افتح شاشة الترخيص وأدخل مفتاح التفعيل. ' +
    '/ This program is not licensed on this computer yet. Open the licence screen and enter an activation key.'
  );
}
