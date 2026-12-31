import { BadRequestException } from '@nestjs/common';

import { ACTIVITY_ADDONS, activityForAddon, addonForActivity, COMPANY_ACTIVITIES } from './company-activity';
import { SetupService } from './setup.service';

const licensingStub = { reserveSeat: jest.fn(), reconcile: jest.fn() } as any;

/// A frame that answers from a hand-made add-on service.
const moduleRef = (plugins: unknown) => ({ get: () => plugins }) as any;

const dto = (overrides: Record<string, unknown> = {}) =>
  ({
    companyCode: 'KAYAN2',
    companyNameAr: 'شركة',
    companyNameEn: 'Company',
    adminUsername: 'admin2',
    adminPassword: 'a-long-enough-password',
    ...overrides,
  }) as any;

/// The database as `createCompany` sees it before the transaction opens: a
/// licensed installation with room for another company.
const prismaBeforeTransaction = (transaction: jest.Mock) =>
  ({
    $queryRaw: jest.fn().mockResolvedValue([{ enabled: true }]),
    licenseKeyRecord: { count: jest.fn().mockResolvedValue(5) },
    company: { count: jest.fn().mockResolvedValue(0) },
    $transaction: transaction,
  }) as any;

describe('company activity: the activity is the add-on', () => {
  it('names the add-on of each activity and none for the program itself', () => {
    expect(addonForActivity('AGRICULTURE')).toBe('agriculture');
    expect(addonForActivity('MANUFACTURING')).toBe('manufacturing');
    expect(addonForActivity('MANUFACTURING_PRO')).toBe('manufacturing-pro');
    expect(addonForActivity('MAINTENANCE')).toBe('maintenance');
    expect(addonForActivity('DAIRY')).toBe('dairy');
    // Contracting is part of the program, and a shop is the program itself.
    expect(addonForActivity('CONTRACTING')).toBeNull();
    expect(addonForActivity('NORMAL')).toBeNull();
    expect(addonForActivity(null)).toBeNull();
    expect(addonForActivity('SOMETHING_ELSE')).toBeNull();
  });

  it('reads the activity back off the add-on a company already runs', () => {
    expect(activityForAddon('agriculture')).toBe('AGRICULTURE');
    expect(activityForAddon('manufacturing-pro')).toBe('MANUFACTURING_PRO');
    expect(activityForAddon('brick')).toBeNull();
    expect(activityForAddon(null)).toBeNull();
  });

  it('offers every activity the database accepts', () => {
    expect([...COMPANY_ACTIVITIES]).toEqual([
      'NORMAL',
      'AGRICULTURE',
      'MANUFACTURING',
      'MANUFACTURING_PRO',
      'MAINTENANCE',
      'DAIRY',
      'CONTRACTING',
    ]);
    expect(Object.keys(ACTIVITY_ADDONS).sort()).toEqual([...COMPANY_ACTIVITIES].sort());
  });
});

describe('creating a company with an activity', () => {
  it('leaves the add-on frame alone for a shop', async () => {
    const transaction = jest.fn();
    const plugins = { isInstalled: jest.fn(), prepareRoles: jest.fn(), activate: jest.fn(), checkKey: jest.fn() };
    const service = new SetupService(prismaBeforeTransaction(transaction), {} as any, licensingStub, moduleRef(plugins));

    // The transaction is the boundary: it is never reached here, because the
    // frame is not asked about an activity that brings no add-on.
    transaction.mockRejectedValue(new Error('transaction reached'));
    await expect(service.createCompany(dto({ activity: 'NORMAL' }), { userId: 'u', companyId: 'c' })).rejects.toThrow(
      'transaction reached',
    );
    expect(plugins.checkKey).not.toHaveBeenCalled();
    expect(plugins.prepareRoles).not.toHaveBeenCalled();
    expect(plugins.activate).not.toHaveBeenCalled();
  });

  it('reads the activity key against the company id before the company exists', async () => {
    const transaction = jest.fn();
    const plugins = {
      isInstalled: jest.fn().mockResolvedValue(true),
      checkKey: jest.fn(() => {
        throw new BadRequestException({ code: 'PLUGIN_KEY_WRONG_COMPANY', message: 'wrong company' });
      }),
      prepareRoles: jest.fn(),
      activate: jest.fn(),
    };
    const service = new SetupService(prismaBeforeTransaction(transaction), {} as any, licensingStub, moduleRef(plugins));

    await expect(
      service.createCompany(dto({ activity: 'AGRICULTURE', pluginKey: ' KYNP1.abc.def ' }), { userId: 'u', companyId: 'c' }),
    ).rejects.toMatchObject({ response: { code: 'PLUGIN_KEY_WRONG_COMPANY' } });

    // The key was trimmed and checked against a company id that was made for
    // this request - and nothing was written, so there is no half-made company.
    expect(plugins.checkKey).toHaveBeenCalledTimes(1);
    const [addonId, companyId, key] = plugins.checkKey.mock.calls[0] as unknown as [string, string, string];
    expect(addonId).toBe('agriculture');
    expect(companyId).toMatch(/^[0-9a-f-]{36}$/);
    expect(key).toBe('KYNP1.abc.def');
    expect(transaction).not.toHaveBeenCalled();
  });

  it('refuses a key when the add-on is not on the program at all', async () => {
    const transaction = jest.fn();
    const plugins = { isInstalled: jest.fn().mockResolvedValue(false), checkKey: jest.fn() };
    const service = new SetupService(prismaBeforeTransaction(transaction), {} as any, licensingStub, moduleRef(plugins));

    await expect(
      service.createCompany(dto({ activity: 'DAIRY', pluginKey: 'KYNP1.abc.def' }), { userId: 'u', companyId: 'c' }),
    ).rejects.toMatchObject({ response: { code: 'PLUGIN_NOT_INSTALLED' } });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('prepares the activity roles, and switches nothing on without a key', async () => {
    const plugins = {
      isInstalled: jest.fn().mockResolvedValue(true),
      checkKey: jest.fn(),
      prepareRoles: jest.fn().mockResolvedValue(['MAINTENANCE_ENGINEER']),
      activate: jest.fn(),
    };
    const service = new SetupService(prismaBeforeTransaction(jest.fn()), {} as any, licensingStub, moduleRef(plugins));

    const settled = await (service as any).settleActivityAddon('maintenance', 'company-1', '', 'actor');
    expect(settled).toEqual({ id: 'maintenance', activated: false, problem: null });
    expect(plugins.prepareRoles).toHaveBeenCalledWith('maintenance', 'company-1');
    // The key is what switches it on. Preparing roles is not activating.
    expect(plugins.activate).not.toHaveBeenCalled();
  });

  it('switches the activity on when the key came with the request', async () => {
    const plugins = {
      isInstalled: jest.fn().mockResolvedValue(true),
      checkKey: jest.fn(),
      prepareRoles: jest.fn().mockResolvedValue([]),
      activate: jest.fn().mockResolvedValue({ id: 'agriculture', companyId: 'company-1', roles: [] }),
    };
    const service = new SetupService(prismaBeforeTransaction(jest.fn()), {} as any, licensingStub, moduleRef(plugins));

    const settled = await (service as any).settleActivityAddon('agriculture', 'company-1', 'KYNP1.abc.def', 'actor');
    expect(settled).toEqual({ id: 'agriculture', activated: true, problem: null });
    expect(plugins.activate).toHaveBeenCalledWith('agriculture', 'company-1', 'KYNP1.abc.def', 'actor');
  });

  it('keeps the company when the add-on itself cannot be switched on, and says why', async () => {
    const plugins = {
      isInstalled: jest.fn().mockResolvedValue(true),
      checkKey: jest.fn(),
      prepareRoles: jest.fn().mockResolvedValue([]),
      activate: jest
        .fn()
        .mockRejectedValue(new BadRequestException({ code: 'PLUGIN_CODE_UNAVAILABLE', message: 'code will not load' })),
    };
    const service = new SetupService(prismaBeforeTransaction(jest.fn()), {} as any, licensingStub, moduleRef(plugins));

    const settled = await (service as any).settleActivityAddon('agriculture', 'company-1', 'KYNP1.abc.def', 'actor');
    // A company that exists is not undone by an add-on that would not start.
    expect(settled).toMatchObject({ id: 'agriculture', activated: false });
    expect(settled.problem).toContain('code will not load');
  });

  it('makes a company with no add-on frame at all', async () => {
    const service = new SetupService(prismaBeforeTransaction(jest.fn()), {} as any, licensingStub, undefined);
    const settled = await (service as any).settleActivityAddon('agriculture', 'company-1', '', 'actor');
    expect(settled.activated).toBe(false);
    expect(settled.problem).toBeTruthy();
  });
});
