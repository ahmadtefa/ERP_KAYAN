import { PluginService } from './plugin.service';
import { PluginStore } from './plugin-store';

/**
 * A company that runs more than one activity keeps every one of them.
 *
 * The activity recorded on a company is one value - the activity it was made
 * with - and a company can go on and switch a second activity on. That second
 * one is a row in `plugin_companies`, and the screens the shell draws come from
 * exactly those rows, never from the activity column. So recording one activity
 * cannot take another away: the question this spec answers is the one a customer
 * asks before an upgrade - "do I lose the add-on I am running?" - and the answer
 * is read off the code that decides it.
 */
const company = 'company-a';

const plugin = (id: string, nameAr: string, screens: number, enabled: boolean) => ({
  id,
  nameAr,
  nameEn: id,
  version: '1.0.0',
  pluginApi: 1,
  coreMin: '0.1.0',
  manifest: {
    id,
    nameAr,
    nameEn: id,
    version: '1.0.0',
    pluginApi: 1,
    coreMin: '0.1.0',
    screens: Array.from({ length: screens }, (_, index) => ({
      id: `${id}-screen-${index + 1}`,
      titleAr: `شاشة ${index + 1}`,
      type: 'list',
      endpoint: `list-${index + 1}`,
      permission: `plugin.${id}.read`,
      columns: [],
    })),
  },
  isActive: true,
  unsigned: false,
  installedAt: new Date(),
  companies: [{ companyId: company, enabled, activatedAt: new Date(), expiresAt: null }],
});

const storeWith = (rows: unknown[]) => {
  const prisma = { plugin: { findMany: jest.fn().mockResolvedValue(rows) } };
  return new PluginStore(prisma as never);
};

describe('a company that runs two activities', () => {
  it('keeps both of them enabled, whatever single activity is recorded on the company', async () => {
    // The company was made with agriculture and switched dairy on afterwards; the
    // activity column says AGRICULTURE, which is what an upgrade records for a
    // company that already ran both.
    const store = storeWith([plugin('agriculture', 'الزراعة', 3, true), plugin('dairy', 'مزرعة الحلاب', 4, true)]);

    const enabled = await store.enabledForCompany(company);
    expect(enabled.map((row) => row.id).sort()).toEqual(['agriculture', 'dairy']);
    expect(await store.isEnabledForCompany('dairy', company)).toBe(true);
  });

  it('draws the screens of both, not of the recorded activity alone', async () => {
    const store = storeWith([plugin('agriculture', 'الزراعة', 3, true), plugin('dairy', 'مزرعة الحلاب', 4, true)]);
    const service = new PluginService(store, {} as never, {} as never, {} as never, {} as never);

    const screens = await service.screensForCompany(company);
    // 3 + 4: every screen of both activities is offered to the shell, which puts
    // each one inside the program's own section. Nothing here reads the company's
    // activity, so no activity can hide another one's screens.
    expect(screens).toHaveLength(7);
    expect(new Set(screens.map((screen) => screen.pluginId))).toEqual(new Set(['agriculture', 'dairy']));
  });

  it('leaves an add-on that is switched off out, and only that one', async () => {
    const store = storeWith([plugin('agriculture', 'الزراعة', 3, true), plugin('dairy', 'مزرعة الحلاب', 4, false)]);

    const screens = await new PluginService(store, {} as never, {} as never, {} as never, {} as never).screensForCompany(
      company,
    );
    expect(screens.every((screen) => screen.pluginId === 'agriculture')).toBe(true);
    expect(await store.isEnabledForCompany('dairy', company)).toBe(false);
  });
});
