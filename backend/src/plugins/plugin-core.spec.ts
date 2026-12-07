import { AuthUser } from '../common/decorators/current-user.decorator';
import { PluginCore } from './plugin-core';
import { PluginFailure } from './plugin-runtime';
import { InstalledPlugin } from './plugin-store';

/**
 * The door an add-on comes through when it needs the core.
 *
 * The scenarios that matter: an add-on that did not declare the capability
 * cannot post, a person without the accounting permission cannot post through
 * an add-on, a company whose policy wants approval gets a draft rather than a
 * forced posting, and a role the core does not know is refused instead of
 * silently landing on the wrong account.
 */
const user: AuthUser = {
  userId: 'u1',
  username: 'accountant',
  companyId: 'company-a',
  branchId: 'branch-a',
  isSuperAdmin: false,
  permissions: ['accounting.journal.create'],
};

function pluginWith(capabilities: string[]): InstalledPlugin {
  return {
    id: 'manufacturing',
    nameAr: 'التصنيع',
    nameEn: 'Manufacturing',
    version: '1.0.0',
    pluginApi: 1,
    coreMin: '1.0.0',
    isActive: true,
    installedAt: new Date(),
    companies: [],
    manifest: {
      id: 'manufacturing',
      nameAr: 'التصنيع',
      nameEn: 'Manufacturing',
      version: '1.0.0',
      pluginApi: 1,
      coreMin: '1.0.0',
      permissions: [{ code: 'plugin.manufacturing.orders.manage', nameAr: 'أوامر', nameEn: 'Orders' }],
      requires: [],
      coreCapabilities: capabilities,
      migrations: ['0001_init.sql'],
      screens: [],
    },
  } as InstalledPlugin;
}

function build(options: { postThrows?: { response?: { code?: string } } } = {}) {
  const resolvedRoles: string[] = [];
  const created: unknown[] = [];
  const accounts = {
    resolve: async (_tx: unknown, _companyId: string, keys: string[]) => {
      resolvedRoles.push(...keys);
      return Object.fromEntries(keys.map((key) => [key, `account-${key}`]));
    },
  };
  const journals = {
    create: async (_companyId: string, _branchId: string, _userId: string, dto: unknown) => {
      created.push(dto);
      return {
        id: 'entry-1',
        entryNumber: 'JV-000001',
        totalDebit: '1250.00',
        totalCredit: '1250.00',
      };
    },
    post: async () => {
      if (options.postThrows) throw options.postThrows;
      return { id: 'entry-1', entryNumber: 'JV-000001', totalDebit: '1250.00', totalCredit: '1250.00' };
    },
  };
  const prisma = {
    account: {
      findFirst: async ({ where }: { where: { code: string } }) => ({ id: `account-code-${where.code}` }),
    },
  };
  const core = new PluginCore(prisma as never, journals as never, accounts as never);
  return { core, created, resolvedRoles };
}

const balanced = {
  entryDate: '2026-12-08',
  description: 'أمر إنتاج PO-000001',
  lines: [
    { accountRole: 'finishedGoods', debit: '1250.00', description: 'إنتاج تام' },
    { accountRole: 'workInProgress', credit: '1250.00', description: 'من مواد تحت التشغيل' },
  ],
};

describe('the core door an add-on comes through', () => {
  it('refuses a posting from an add-on that never declared the capability', async () => {
    const { core, created } = build();
    const api = core.apiFor(pluginWith([]), user);

    await expect(api.postJournal(balanced)).rejects.toBeInstanceOf(PluginFailure);
    expect(created).toHaveLength(0);
  });

  it('refuses a posting from a person without the accounting permission', async () => {
    const { core, created } = build();
    const api = core.apiFor(pluginWith(['journal.post']), { ...user, permissions: [] });

    await expect(api.postJournal(balanced)).rejects.toThrow(/صلاحية إنشاء القيود/);
    expect(created).toHaveLength(0);
  });

  it('resolves the roles the add-on named and posts a balanced entry', async () => {
    const { core, created, resolvedRoles } = build();
    const api = core.apiFor(pluginWith(['journal.post']), user);

    const result = await api.postJournal(balanced);

    expect(resolvedRoles.sort()).toEqual(['finishedGoods', 'workInProgress']);
    expect(created).toHaveLength(1);
    expect(result).toEqual({
      id: 'entry-1',
      number: 'JV-000001',
      status: 'posted',
      needsApproval: false,
      totalDebit: '1250.00',
      totalCredit: '1250.00',
    });
  });

  it('leaves the entry as a draft when the company policy wants approval, and says so', async () => {
    const { core } = build({ postThrows: { response: { code: 'JOURNAL_NEEDS_APPROVAL' } } });
    const api = core.apiFor(pluginWith(['journal.post']), user);

    const result = await api.postJournal(balanced);

    expect(result.status).toBe('draft');
    expect(result.needsApproval).toBe(true);
    expect(result.number).toBe('JV-000001');
  });

  it('refuses a role the core does not know instead of guessing an account', async () => {
    const { core, created } = build();
    const api = core.apiFor(pluginWith(['journal.post']), user);

    await expect(
      api.postJournal({
        entryDate: '2026-12-08',
        lines: [
          { accountRole: 'inventedRole', debit: '10.00' },
          { accountRole: 'workInProgress', credit: '10.00' },
        ],
      }),
    ).rejects.toThrow(/inventedRole/);
    expect(created).toHaveLength(0);
  });
});
