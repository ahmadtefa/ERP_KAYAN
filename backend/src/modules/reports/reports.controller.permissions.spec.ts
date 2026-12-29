import { ForbiddenException } from '@nestjs/common';

import { AuthUser } from '../../common/decorators/current-user.decorator';
import { ReportsController } from './reports.controller';

describe('company-wide budget report access', () => {
  const budgetService = { report: jest.fn(() => ({ totals: { budget: '100' } })) };
  const controller = new ReportsController(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    budgetService as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  const user = (roles: string[], totals = false): AuthUser => ({
    userId: 'user-1',
    username: 'test',
    companyId: 'company-1',
    branchId: null,
    isSuperAdmin: false,
    roles,
    permissions: totals ? ['accounting.budgets.read', 'company.totals.read'] : ['accounting.budgets.read'],
  });

  beforeEach(() => jest.clearAllMocks());

  it('keeps company-wide budgets away from anyone without the totals permission, whatever the role', () => {
    expect(() => controller.budgetReport(user(['ACCOUNTANT']), {} as never)).toThrow(ForbiddenException);
    expect(() => controller.budgetReport(user(['REPORT_USER']), {} as never)).toThrow(ForbiddenException);
    expect(() => controller.budgetReport(user(['ADMIN']), {} as never)).toThrow(ForbiddenException);
    expect(() => controller.budgetReport({ ...user([]), isSuperAdmin: true }, {} as never)).toThrow(ForbiddenException);
    expect(budgetService.report).not.toHaveBeenCalled();
  });

  it.each(['GENERAL_MANAGER', 'FINANCE_MANAGER', 'MY_CUSTOM_ROLE'])(
    'allows %s to read company-wide budgets when it holds the totals permission',
    (role) => {
      expect(controller.budgetReport(user([role], true), {} as never)).toEqual({ totals: { budget: '100' } });
      expect(budgetService.report).toHaveBeenCalledWith('company-1', {});
    },
  );
});
