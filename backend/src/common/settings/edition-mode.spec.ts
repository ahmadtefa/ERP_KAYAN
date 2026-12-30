import { ForbiddenException } from '@nestjs/common';

import { EditionGuard, EditionModeService, agricultureOnlyAllows, apiPathOf, contractingOnlyAllows, warehouseOnlyAllows } from './edition-mode';

function contextFor(url: string, companyId: string | null = 'c1') {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ url, originalUrl: url, user: companyId ? { companyId } : undefined }),
    }),
  } as never;
}

function guardWith(mode: 'FULL' | 'WAREHOUSE_ONLY' | 'CONTRACTING_ONLY' | 'AGRICULTURE_ONLY' | null) {
  const findUnique = jest.fn().mockResolvedValue(mode ? { editionMode: mode } : null);
  const service = new EditionModeService({ companySetting: { findUnique } } as never);
  return { guard: new EditionGuard(service), findUnique, service };
}

describe('warehouse-only edition: which routes stay open', () => {
  const open = [
    '/auth/login', '/health', '/setup/status', '/license/status', '/backup/restore',
    '/inventory/items', '/inventory/stock-documents/vouchers/abc', '/inventory/reports/valuation',
    '/serials', '/parties/suppliers', '/parties/suppliers/x', '/admin/users', '/company/profile',
    '/companies/my-edition', '/notifications', '/accounting/settings', '/exports/lists/items/download',
    '/exports/lists/stock-ledger/pdf', '/exports/documents/stock-voucher/abc/pdf', '/exports/capabilities',
    '/import/items', '/import/templates/suppliers', '/currencies',
  ];
  const closed = [
    '/sales/invoices', '/sales/invoices/abc/post', '/purchases/invoices', '/purchases/orders', '/returns/sales',
    '/accounting/journal-entries', '/accounting/chart-of-accounts', '/accounting/opening-balances', '/cash/vouchers',
    '/cheques', '/hr/payroll', '/installments', '/commissions', '/contracts', '/withholding', '/fixed-assets',
    '/parties/customers', '/dashboard/summary', '/reports/trial-balance', '/search',
    '/exports/lists/sales-invoices/download', '/exports/documents/sales-invoice/abc/pdf', '/exports/trial-balance/download',
    '/import/customers', '/import/templates/opening-balances', '/import', '/exports/lists/journal-entries/pdf',
    '/inventoryx', '/accounting/settingsx',
  ];
  it.each(open)('allows %s', (path) => expect(warehouseOnlyAllows(path)).toBe(true));
  it.each(closed)('refuses %s', (path) => expect(warehouseOnlyAllows(path)).toBe(false));

  it('sees the path the way the router does: prefix, query, case, double slashes, escapes', () => {
    expect(apiPathOf('/api/v1/sales/invoices?x=1')).toBe('/sales/invoices');
    expect(warehouseOnlyAllows(apiPathOf('/api/v1//sales//invoices'))).toBe(false);
    expect(warehouseOnlyAllows(apiPathOf('/api/v1/%73ales/invoices'))).toBe(false);
    expect(warehouseOnlyAllows(apiPathOf('/api/v1/SALES/invoices'))).toBe(false);
    expect(warehouseOnlyAllows(apiPathOf('/api/v1/inventory/'))).toBe(true);
    expect(warehouseOnlyAllows(apiPathOf('/api/v1/inventory/../sales/invoices'))).toBe(false);
  });
});

describe('contracting edition: which routes stay open', () => {
  const open = [
    '/auth/login', '/health', '/setup/status', '/license/status', '/backup/restore',
    '/contracting/overview', '/contracting/contracts', '/contracting/invoices/i-1',
    '/inventory/items', '/inventory/stock-documents/vouchers/abc', '/serials',
    '/parties/customers', '/parties/suppliers', '/accounting/journal-entries',
    '/accounting/chart-of-accounts', '/accounting/settings', '/cash/vouchers', '/cheques',
    '/purchases/invoices', '/reports/trial-balance', '/currencies', '/admin/users',
    '/company/profile', '/companies/my-edition', '/exports/lists/journal-entries/download',
    '/import/items',
  ];
  const closed = [
    '/sales/invoices', '/sales/invoices/abc/post', '/quotations', '/orders/sales',
    '/returns/sales', '/hr/payroll', '/installments', '/commissions', '/withholding',
    '/fixed-assets', '/pos/sales', '/pos/devices', '/dashboard/summary', '/search',
    '/contractingx', '/partiesx/customers',
  ];
  it.each(open)('allows %s', (path) => expect(contractingOnlyAllows(path)).toBe(true));
  it.each(closed)('refuses %s', (path) => expect(contractingOnlyAllows(path)).toBe(false));

  it('is read the way the router reads it', () => {
    expect(contractingOnlyAllows(apiPathOf('/api/v1//contracting//overview'))).toBe(true);
    expect(contractingOnlyAllows(apiPathOf('/api/v1/inventory/../sales/invoices'))).toBe(false);
    expect(contractingOnlyAllows(apiPathOf('/api/v1/SALES/invoices'))).toBe(false);
  });
});

describe('EditionGuard', () => {
  it('lets everything through for the full edition and for a company with no settings row', async () => {
    for (const mode of ['FULL', null] as const) {
      const { guard } = guardWith(mode);
      await expect(guard.canActivate(contextFor('/api/v1/sales/invoices'))).resolves.toBe(true);
    }
  });

  it('refuses a closed route with a stable code in the warehouse-only edition', async () => {
    const { guard } = guardWith('WAREHOUSE_ONLY');
    const error = await guard.canActivate(contextFor('/api/v1/sales/invoices')).catch((e) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({ code: 'EDITION_MODULE_DISABLED' });
  });

  it('keeps open routes open without reading the setting at all', async () => {
    const { guard, findUnique } = guardWith('WAREHOUSE_ONLY');
    await expect(guard.canActivate(contextFor('/api/v1/inventory/items'))).resolves.toBe(true);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('does not decide anything for a request with no signed-in company', async () => {
    const { guard } = guardWith('WAREHOUSE_ONLY');
    await expect(guard.canActivate(contextFor('/api/v1/sales/invoices', null))).resolves.toBe(true);
  });

  it('caches the answer briefly and forgets it when the setting changes', async () => {
    const { guard, findUnique, service } = guardWith('WAREHOUSE_ONLY');
    await guard.canActivate(contextFor('/api/v1/sales/invoices')).catch(() => undefined);
    await guard.canActivate(contextFor('/api/v1/sales/invoices')).catch(() => undefined);
    expect(findUnique).toHaveBeenCalledTimes(1);
    service.forget('c1');
    await guard.canActivate(contextFor('/api/v1/sales/invoices')).catch(() => undefined);
    expect(findUnique).toHaveBeenCalledTimes(2);
  });

  it('closes a trading route in the contracting edition and opens the contracting ones', async () => {
    const { guard } = guardWith('CONTRACTING_ONLY');
    await expect(guard.canActivate(contextFor('/api/v1/contracting/overview'))).resolves.toBe(true);
    await expect(guard.canActivate(contextFor('/api/v1/accounting/journal-entries'))).resolves.toBe(true);
    const error = await guard.canActivate(contextFor('/api/v1/sales/invoices')).catch((e) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({ code: 'EDITION_MODULE_DISABLED' });
  });

  it('is per company: one company in warehouse mode does not close another', async () => {
    const findUnique = jest.fn(async ({ where }: { where: { companyId: string } }) =>
      ({ editionMode: where.companyId === 'w' ? 'WAREHOUSE_ONLY' : 'FULL' }));
    const guard = new EditionGuard(new EditionModeService({ companySetting: { findUnique } } as never));
    await expect(guard.canActivate(contextFor('/api/v1/sales/invoices', 'f'))).resolves.toBe(true);
    await expect(guard.canActivate(contextFor('/api/v1/sales/invoices', 'w'))).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('agriculture edition: which routes stay open', () => {
  const open = [
    '/auth/login', '/health', '/setup/status', '/license/status', '/backup/restore',
    '/inventory/items', '/inventory/stock-documents/vouchers/abc', '/serials',
    '/parties/customers', '/parties/suppliers', '/purchases/invoices',
    '/purchases/returns', '/sales/invoices', '/sales/invoices/abc/post', '/sales/returns',
    '/cash/vouchers', '/cheques', '/accounting/journal-entries',
    '/accounting/chart-of-accounts', '/accounting/settings', '/reports/trial-balance',
    '/currencies', '/admin/users', '/company/profile', '/companies/my-edition',
    '/exports/lists/journal-entries/download', '/import/items',
    // The farm program carries its own add-on: its screens and its data are
    // open, the registry that installs and removes add-ons is not.
    '/plugins/screens', '/plugins/agriculture/cycles', '/plugins/agriculture/lands',
    '/plugins/agriculture/cycles/expenses', '/plugins/agriculture/reports/cycles',
  ];
  const closed = [
    '/pos/sales', '/pos/devices', '/hr/payroll', '/installments', '/commissions',
    '/contracting/overview', '/contracts', '/withholding', '/fixed-assets',
    '/dashboard/summary', '/search', '/quotations', '/orders/sales',
    '/sales/quotations', '/sales/orders', '/purchases/orders',
    '/plugins', '/plugins/install', '/plugins/maintenance/lands',
    '/plugins/agriculturex/lands', '/pluginsx/screens',
  ];
  it.each(open)('allows %s', (path) => expect(agricultureOnlyAllows(path)).toBe(true));
  it.each(closed)('refuses %s', (path) => expect(agricultureOnlyAllows(path)).toBe(false));

  it('is read the way the router reads it', () => {
    expect(agricultureOnlyAllows(apiPathOf('/api/v1//plugins//agriculture//cycles'))).toBe(true);
    expect(agricultureOnlyAllows(apiPathOf('/api/v1/inventory/../pos/sales'))).toBe(false);
    expect(agricultureOnlyAllows(apiPathOf('/api/v1/PLUGINS/agriculture/lands'))).toBe(true);
    expect(agricultureOnlyAllows(apiPathOf('/api/v1/plugins'))).toBe(false);
  });

  it('closes the trading screens and opens the farm ones in the guard', async () => {
    const { guard } = guardWith('AGRICULTURE_ONLY');
    await expect(guard.canActivate(contextFor('/api/v1/plugins/agriculture/cycles'))).resolves.toBe(true);
    await expect(guard.canActivate(contextFor('/api/v1/inventory/items'))).resolves.toBe(true);
    const error = await guard.canActivate(contextFor('/api/v1/pos/sales')).catch((e) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({ code: 'EDITION_MODULE_DISABLED' });
  });
});
