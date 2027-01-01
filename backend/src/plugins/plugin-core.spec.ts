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

/** A workshop user: may move stock and raise the customer's invoice. */
const storeUser: AuthUser = {
  ...user,
  permissions: ['inventory.stock.adjust', 'sales.invoices.create', 'sales.invoices.post'],
};

function pluginWith(capabilities: string[]): InstalledPlugin {
  return {
    id: 'manufacturing',
    unsigned: false,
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

function build(
  options: {
    postThrows?: { response?: { code?: string } };
    accountRow?: { id: string; code: string; nameAr: string; type: string; isPostable: boolean };
  } = {},
) {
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
      findFirst: async ({ where }: { where: { code: string } }) =>
        options.accountRow
          ? { ...options.accountRow, code: where.code }
          : { id: `account-code-${where.code}` },
    },
    // An issue that names no store leaves the branch's own store, and the
    // document is refused without one, so the frame reads the warehouse table.
    warehouse: {
      findFirst: async () => ({ id: 'warehouse-main' }),
    },
  };
  const stockCreated: Record<string, unknown>[] = [];
  const stockDocuments = {
    create: async (_companyId: string, _branchId: string, _userId: string, dto: Record<string, unknown>) => {
      stockCreated.push(dto);
      return { id: 'doc-1', documentNumber: 'ADJ-000001' };
    },
    post: async () => undefined,
    postActivityIssue: async () => ({ posted: true, awaitingApproval: false, documentNumber: 'ADJ-000001' }),
    findOne: async () => ({
      id: 'doc-1',
      documentNumber: 'ADJ-000001',
      lines: [{ itemId: 'item-a', unitCost: '250.0000', totalCost: '250.0000' }],
    }),
  };
  const invoicesCreated: Record<string, unknown>[] = [];
  const invoices = {
    create: async (_companyId: string, _branchId: string, _userId: string, dto: Record<string, unknown>) => {
      invoicesCreated.push(dto);
      return { id: 'inv-1' };
    },
    post: async () => undefined,
    findOne: async () => ({
      id: 'inv-1',
      invoiceNumber: 'INV-000001',
      subTotal: '460.0000',
      taxAmount: '64.4000',
      totalAmount: '524.4000',
    }),
  };
  const core = new PluginCore(
    prisma as never,
    journals as never,
    accounts as never,
    stockDocuments as never,
    invoices as never,
  );
  return { core, created, resolvedRoles, stockCreated, invoicesCreated };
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

  it('lets the person who owns an add-on\'s settings pick its account, and nobody else', async () => {
    // The picker on «إعدادات الزراعة» has to list the chart, and the role that
    // owns that screen does not hold the chart-of-accounts permission. Reading
    // one account is what it needs; everything else stays where it was.
    const { core } = build({
      accountRow: {
        id: 'account-1',
        code: '05020123',
        nameAr: 'تقاوي وأسمدة',
        type: 'EXPENSE',
        isPostable: true,
      },
    });
    const settingsKeeper = core.apiFor(pluginWith(['masterdata.read']), {
      ...user,
      permissions: ['plugin.agriculture.settings.manage'],
    });
    const found = await settingsKeeper.findAccount('05020123');
    expect(found).toMatchObject({ code: '05020123', nameAr: 'تقاوي وأسمدة', isPostable: true });

    // A person with neither the chart permission nor an add-on's settings is
    // still refused, and the sentence names the permission to ask for.
    const outsider = core.apiFor(pluginWith(['masterdata.read']), { ...user, permissions: ['sales.invoices.create'] });
    await expect(outsider.findAccount('05020123')).rejects.toThrow(/دليل الحسابات/);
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

describe('the frame doors an add-on uses for stock and invoices', () => {
  const issueRequest = {
    documentDate: '2026-12-12',
    reason: 'صرف قطع غيار لأمر صيانة SP-2026-00001',
    lines: [{ itemId: 'item-a', quantity: '-1.0000' }],
  };

  it('refuses stock from an add-on that never declared the capability', async () => {
    const { core, stockCreated } = build();
    const api = core.apiFor(pluginWith(['journal.post']), storeUser);

    await expect(api.adjustStock(issueRequest)).rejects.toBeInstanceOf(PluginFailure);
    expect(stockCreated).toHaveLength(0);
  });

  it('refuses stock from a person without the stock permission', async () => {
    const { core, stockCreated } = build();
    const api = core.apiFor(pluginWith(['stock.adjust']), user);

    await expect(api.adjustStock(issueRequest)).rejects.toThrow(/تسوية المخزون/);
    expect(stockCreated).toHaveLength(0);
  });

  it('moves the goods through the program, then takes their value to work in progress', async () => {
    const { core, stockCreated, created } = build();
    const api = core.apiFor(pluginWith(['stock.adjust']), storeUser);

    const result = await api.adjustStock(issueRequest);

    // The stock movement is the program's own document, with the quantity the
    // add-on asked for and the reason a reader will see.
    expect(stockCreated).toHaveLength(1);
    // What the activity records is an issue voucher, not an adjustment: the
    // accountant reads it in the issue list, and the issue workflow governs it.
    expect(stockCreated[0]).toMatchObject({
      kind: 'ADJUSTMENT',
      voucherKind: 'ISSUE',
      reason: issueRequest.reason,
      counterpartyName: issueRequest.reason,
      lines: [{ itemId: 'item-a', quantity: '-1.0000' }],
    });
    // The reclass entry is balanced and moves the real cost, not a guess.
    expect(created).toHaveLength(1);
    expect((created[0] as { lines: unknown[] }).lines).toEqual([
      expect.objectContaining({ accountId: 'account-workInProgress', debit: '250.0000' }),
      expect.objectContaining({ accountId: 'account-inventoryDifference', credit: '250.0000' }),
    ]);
    expect(result.value).toBe('250.0000');
    expect(result.reclassStatus).toBe('posted');
  });

  it('records a movement into stock without an issue voucher', async () => {
    const { core, stockCreated } = build();
    const api = core.apiFor(pluginWith(['stock.adjust']), storeUser);

    await api.adjustStock({
      documentDate: '2026-12-12',
      reason: 'رجوع مستلزمات من الدورة',
      warehouseId: 'warehouse-a',
      reclass: 'none',
      lines: [{ itemId: 'item-a', quantity: '2.0000' }],
    });

    // A return is not an issue: it carries no voucher kind and needs no review.
    expect(stockCreated[0]).toMatchObject({ kind: 'ADJUSTMENT' });
    expect((stockCreated[0] as Record<string, unknown>).voucherKind).toBeUndefined();
    expect((stockCreated[0] as Record<string, unknown>).counterpartyName).toBeUndefined();
  });

  it('refuses a movement that mixes a return and an issue in one document', async () => {
    const { core, stockCreated } = build();
    const api = core.apiFor(pluginWith(['stock.adjust']), storeUser);

    await expect(
      api.adjustStock({
        documentDate: '2026-12-12',
        reason: 'مختلط',
        lines: [
          { itemId: 'item-a', quantity: '-1.0000' },
          { itemId: 'item-b', quantity: '1.0000' },
        ],
      }),
    ).rejects.toThrow(/كلها صرف|كلها رجوع/);
    expect(stockCreated).toHaveLength(0);
  });

  it('refuses an invoice from an add-on that never declared the capability', async () => {
    const { core, invoicesCreated } = build();
    const api = core.apiFor(pluginWith(['stock.adjust']), storeUser);

    await expect(
      api.createInvoice({
        invoiceDate: '2026-12-12',
        customerId: 'customer-a',
        lines: [{ description: 'أجرة صيانة', amount: '460.0000', taxRate: '14' }],
      }),
    ).rejects.toBeInstanceOf(PluginFailure);
    expect(invoicesCreated).toHaveLength(0);
  });

  it('raises the invoice as a sales invoice and takes the work in progress onto cost', async () => {
    const { core, invoicesCreated, created } = build();
    const api = core.apiFor(pluginWith(['sales.invoice.create']), storeUser);

    const result = await api.createInvoice({
      invoiceDate: '2026-12-12',
      customerId: 'customer-a',
      lines: [{ description: 'أجرة صيانة', amount: '460.0000', taxRate: '14' }],
      partsCost: '250.0000',
    });

    // The line is a charge, not an item: the goods left the store when they
    // were issued, and the invoice must not take them out a second time.
    const dto = invoicesCreated[0] as { lines: Record<string, unknown>[] };
    expect(dto.lines).toEqual([
      expect.objectContaining({
        isAdditionalCharge: true,
        description: 'أجرة صيانة',
        quantity: '1',
        unitPrice: '460.0000',
        taxRate: '14',
      }),
    ]);
    expect(created).toHaveLength(1);
    expect((created[0] as { lines: unknown[] }).lines).toEqual([
      expect.objectContaining({ accountId: 'account-costOfGoodsSold', debit: '250.0000' }),
      expect.objectContaining({ accountId: 'account-workInProgress', credit: '250.0000' }),
    ]);
    expect(result.invoiceNumber).toBe('INV-000001');
    expect(result.totalAmount).toBe('524.4000');
    expect(result.costJournalStatus).toBe('posted');
  });
});
