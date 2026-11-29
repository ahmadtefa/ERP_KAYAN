import { of, lastValueFrom } from 'rxjs';
import {
  CompanyAggregateVisibilityInterceptor,
  mayReadCompanyAggregates,
    redactCompanyAggregates,
} from './company-aggregate-visibility';

describe('company aggregate visibility', () => {
  it('grants company-wide aggregates to whoever holds the totals permission, whatever the role is called', () => {
    expect(mayReadCompanyAggregates({ roles: ['SALES_MANAGER'], permissions: ['reports.read'] })).toBe(false);
    expect(mayReadCompanyAggregates({ roles: ['FINANCE_MANAGER'] })).toBe(false);
    expect(mayReadCompanyAggregates({ roles: ['MY_CUSTOM_ROLE'], permissions: ['company.totals.read'] })).toBe(true);
    expect(mayReadCompanyAggregates({ roles: ['ADMIN'], permissions: ['company.totals.read'] })).toBe(true);
    // A super admin bypasses every permission guard, so company totals are not hidden from one either.
    expect(mayReadCompanyAggregates({ isSuperAdmin: true })).toBe(true);
  });

  it('removes aggregate totals and statistics recursively, preserving permitted detail rows', () => {
    expect(redactCompanyAggregates({
      totals: { revenue: '100' },
      total: 3,
      rows: [{ account: 'A', debit: '50', totalAmount: '50', totals: { debit: '50' } }],
      drillDown: { summary: { balance: '50' }, accountId: 'A' },
    })).toEqual({
      rows: [{ account: 'A', debit: '50', totalAmount: '50' }],
      drillDown: { accountId: 'A' },
    });
  });

  it('preserves scalar value objects while filtering surrounding aggregate objects', () => {
    class PreciseAmount {
      constructor(readonly value: string) {}
      toString() { return this.value; }
    }
    const amount = new PreciseAmount('12.3400');
    const filtered = redactCompanyAggregates({ total: '3', rows: [{ amount }] });
    expect(filtered.rows[0].amount).toBe(amount);
    expect(filtered.rows[0].amount.toString()).toBe('12.3400');
  });

  it('applies API redaction at the response boundary but preserves manager responses', async () => {
    const interceptor = new CompanyAggregateVisibilityInterceptor();
    const response = { totals: { net: '10' }, rows: [{ id: 'row-1' }] };
    const next = { handle: () => of(response) };
    const context = (permissions: string[]) => ({
      switchToHttp: () => ({ getRequest: () => ({ user: { permissions } }) }),
    });
    await expect(lastValueFrom(interceptor.intercept(context(['reports.read']) as never, next)))
      .resolves.toEqual({ rows: [{ id: 'row-1' }] });
    await expect(lastValueFrom(interceptor.intercept(context(['company.totals.read']) as never, next)))
      .resolves.toBe(response);
  });
});
