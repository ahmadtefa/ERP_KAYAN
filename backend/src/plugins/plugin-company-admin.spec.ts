import { AuthUser } from '../common/decorators/current-user.decorator';
import { PluginController } from './plugin.controller';
import { PluginService } from './plugin.service';

/**
 * Who may turn an add-on on for a company.
 *
 * The defect this guards: a company created after the first one has its own
 * administrator, deliberately not a program administrator. Requiring the
 * owner's flag for the add-ons screen meant that in every company but the
 * first there was no screen and no way to enter a key - the add-ons looked
 * like they existed in one company only.
 *
 * The rule now: the administrator of a company may see the installed add-ons
 * and turn one on for their own company; installing software, and acting on
 * another company, stay the program owner's decisions.
 */
const owner: AuthUser = {
  userId: 'u-owner',
  username: 'owner',
  companyId: 'company-a',
  branchId: null,
  isSuperAdmin: true,
  permissions: [],
};

const companyAdminB: AuthUser = {
  userId: 'u-admin-b',
  username: 'admin-b',
  companyId: 'company-b',
  branchId: null,
  isSuperAdmin: false,
  permissions: ['admin.company.manage'],
};

const clerk: AuthUser = {
  userId: 'u-clerk',
  username: 'clerk',
  companyId: 'company-b',
  branchId: null,
  isSuperAdmin: false,
  permissions: ['sales.invoices.read'],
};

function controllerWith(overrides: Partial<Record<keyof PluginService, unknown>> = {}) {
  const service = {
    list: async () => [
      {
        id: 'maintenance',
        nameAr: 'الصيانة',
        nameEn: 'Maintenance',
        version: '1.3.0',
        coreMin: '0.1.0',
        isActive: true,
        installedAt: '2026-12-01T00:00:00.000Z',
        requires: [],
        screens: 4,
        companies: [
          { companyId: 'company-a', enabled: true, expiresAt: null },
          { companyId: 'company-b', enabled: false, expiresAt: null },
        ],
      },
    ],
    activate: async () => ({ enabled: true }),
    deactivate: async () => ({ enabled: false }),
    install: async () => ({ id: 'x', version: '1', applied: [], skipped: [], rolesCreated: 0 }),
    inspect: async () => ({}),
    reconcileInbox: async () => ({ installed: [], skipped: [] }),
    screensForCompany: async () => [],
    ...overrides,
  } as unknown as PluginService;
  return new PluginController(service, {} as never, {} as never);
}

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return (error as { getResponse?: () => unknown }).getResponse
      ? JSON.stringify((error as { getResponse: () => unknown }).getResponse())
      : String(error);
  }
  throw new Error('expected a refusal, the call succeeded');
}

describe('who may turn an add-on on for a company', () => {
  it('a company administrator sees the installed add-ons and only their own company state', async () => {
    const controller = controllerWith();
    const { items } = await controller.list(companyAdminB);
    expect(items).toHaveLength(1);
    expect(items[0].companies).toEqual([
      { companyId: 'company-b', enabled: false, expiresAt: null },
    ]);
  });

  it('the program owner still sees every company state', async () => {
    const controller = controllerWith();
    const { items } = await controller.list(owner);
    expect(items[0].companies).toHaveLength(2);
  });

  it('a company administrator turns an add-on on for their own company', async () => {
    const activate = jest.fn(async () => ({ enabled: true }));
    const controller = controllerWith({ activate } as never);
    await controller.activate(companyAdminB, 'maintenance', {
      companyId: 'company-b',
      key: 'KYNP1.payload.signature',
    });
    expect(activate).toHaveBeenCalledWith(
      'maintenance',
      'company-b',
      'KYNP1.payload.signature',
      'admin-b',
    );
  });

  it('a company administrator cannot turn it on for another company', async () => {
    const activate = jest.fn(async () => ({ enabled: true }));
    const controller = controllerWith({ activate } as never);
    const message = await refusal(() =>
      controller.activate(companyAdminB, 'maintenance', {
        companyId: 'company-a',
        key: 'KYNP1.payload.signature',
      }),
    );
    expect(message).toContain('PLUGIN_OTHER_COMPANY');
    expect(activate).not.toHaveBeenCalled();
  });

  it('someone without the company-admin permission is refused, and told where to go', async () => {
    const controller = controllerWith();
    const message = await refusal(() => controller.list(clerk));
    expect(message).toContain('PLUGIN_COMPANY_ADMIN_ONLY');
  });

  it('installing software on the installation stays the owner’s decision', async () => {
    const install = jest.fn(async () => ({ id: 'x', version: '1', applied: [], skipped: [], rolesCreated: 0 }));
    const controller = controllerWith({ install } as never);
    const message = await refusal(() => controller.install(companyAdminB, { packageBase64: 'AAAA' }));
    expect(message).toContain('PLUGIN_OWNER_ONLY');
    expect(install).not.toHaveBeenCalled();
  });
});
