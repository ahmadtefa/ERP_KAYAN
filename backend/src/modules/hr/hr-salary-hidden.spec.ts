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
