import { HrController } from './hr.controller';

describe('payroll run lines are salaries', () => {
  const run = { id: 'r1', totalNet: '100.0000', lines: [{ code: 'E1', net: '100.0000' }] };
  const payroll = { getRun: jest.fn(async () => run) };
  const controller = new HrController({} as never, payroll as never, {} as never);

  it('hides per-employee lines from a user without hr.salary.read', async () => {
    const out: any = await controller.run({ companyId: 'c1', permissions: ['payroll.run.read'], isSuperAdmin: false } as never, 'r1');
    expect(out.lines).toEqual([]);
    expect(out.linesHidden).toBe(true);
    expect(out.totalNet).toBe('100.0000');
  });

  it('keeps them for a user who may read salaries', async () => {
    const out: any = await controller.run({ companyId: 'c1', permissions: ['payroll.run.read', 'hr.salary.read'], isSuperAdmin: false } as never, 'r1');
    expect(out.lines).toHaveLength(1);
  });
});

describe('payslip is one employee pay', () => {
  const slip = { employeeId: 'e1', net: '100.0000' };
  const payroll = { payslip: jest.fn(async () => slip) };
  const controller = new HrController({} as never, payroll as never, {} as never);
  const user = (permissions: string[]) => ({ companyId: 'c', userId: 'u', isSuperAdmin: false, permissions }) as never;

  it('refuses a user who may print payslips but not read salaries', () => {
    expect(() => controller.payslip(user(['payroll.payslip.print']), 'r', 'e')).toThrow(
      expect.objectContaining({ response: expect.objectContaining({ code: 'HR_SALARY_READ_REQUIRED' }) }),
    );
    expect(payroll.payslip).not.toHaveBeenCalled();
  });
  it('gives it to a user who may read salaries', async () => {
    await expect(controller.payslip(user(['payroll.payslip.print', 'hr.salary.read']), 'r', 'e')).resolves.toBe(slip);
  });
});

describe('employee create/update answers follow the personal-data rule', () => {
  const service = { createEmployee: jest.fn(async () => ({})), updateEmployee: jest.fn(async () => ({})) };
  const controller = new HrController(service as never, {} as never, {} as never);
  const user = (permissions: string[]) => ({ companyId: 'c', userId: 'u', isSuperAdmin: false, permissions }) as never;

  it('asks for masked personal data when the user cannot read salaries', async () => {
    await controller.createEmployee(user(['hr.employee.manage']), {} as never);
    await controller.updateEmployee(user(['hr.employee.manage']), 'id', {} as never);
    expect(service.createEmployee).toHaveBeenLastCalledWith('c', 'u', {}, false);
    expect(service.updateEmployee).toHaveBeenLastCalledWith('c', 'u', 'id', {}, false);
  });

  it('shows personal data to a user with hr.salary.read', async () => {
    await controller.createEmployee(user(['hr.employee.manage', 'hr.salary.read']), {} as never);
    expect(service.createEmployee).toHaveBeenLastCalledWith('c', 'u', {}, true);
  });
});
