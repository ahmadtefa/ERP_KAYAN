import { ForbiddenException } from '@nestjs/common';
import { BackupService } from './backup.service';

describe('restored accounts take licence seats', () => {
  // The first findMany answers the survivor cleanup (all accounts, any
  // state); the second answers the active-account seating loop.
  const tx = (seated: string[]) => ({
    user: { findMany: jest.fn(async (args?: { select?: unknown }) => (args?.select ? [{ id: 'u1' }, { id: 'u2' }] : [{ id: 'u1', username: 'a' }, { id: 'u2', username: 'b' }])) },
    licenseSeatUsage: {
      findFirst: jest.fn(async ({ where }: { where: { userId: string } }) => (seated.includes(where.userId) ? { id: 's' } : null)),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
  });
  const make = (reserveSeat: jest.Mock) =>
    Object.assign(Object.create(BackupService.prototype), { licensing: { reserveSeat } }) as unknown as {
      seatRestoredAccounts(t: unknown, c: string): Promise<void>;
    };

  it('reserves a seat only for accounts that never held one', async () => {
    const reserve = jest.fn(async () => ({ reserved: true }));
    await make(reserve).seatRestoredAccounts(tx(['u1']), 'c');
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(reserve).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: 'u2', reason: 'RESTORE_USER' }));
  });

  it('refuses the whole restore when the licence has no seat left', async () => {
    const reserve = jest.fn(async () => {
      throw new ForbiddenException({ code: 'LICENSE_SEATS_EXHAUSTED', detail: 'full' });
    });
    await expect(make(reserve).seatRestoredAccounts(tx([]), 'c')).rejects.toMatchObject({
      response: { code: 'BACKUP_RESTORE_SEATS_EXCEEDED' },
    });
  });

  it('frees the seats of accounts the restore wiped before seating the file', async () => {
    const reserve = jest.fn(async () => ({ reserved: true }));
    const txo = tx([]);
    await make(reserve).seatRestoredAccounts(txo, 'c');
    expect(txo.licenseSeatUsage.deleteMany).toHaveBeenCalledWith({
      where: { userId: { not: null, notIn: ['u1', 'u2'] } },
    });
    // A move at the seat limit: the wiped setup administrator's row is gone,
    // so every account in the file seats cleanly.
    expect(reserve).toHaveBeenCalledTimes(2);
    const deleteOrder = txo.licenseSeatUsage.deleteMany.mock.invocationCallOrder[0];
    const reserveOrder = reserve.mock.invocationCallOrder[0];
    expect(deleteOrder).toBeLessThan(reserveOrder);
  });

  it('a repeated restore seats nothing twice', async () => {
    const reserve = jest.fn(async () => ({ reserved: true }));
    await make(reserve).seatRestoredAccounts(tx(['u1', 'u2']), 'c');
    expect(reserve).not.toHaveBeenCalled();
  });

  it('says exactly what to do when this company has no activation key', async () => {
    const reserve = jest.fn(async () => {
      throw new ForbiddenException({ code: 'LICENSE_NOT_FOUND_FOR_COMPANY', detail: 'none' });
    });
    await expect(make(reserve).seatRestoredAccounts(tx([]), 'c')).rejects.toMatchObject({
      response: { code: 'BACKUP_RESTORE_COMPANY_NOT_LICENSED' },
    });
  });

  it('names the number of users in the file when the seats run out', async () => {
    const reserve = jest.fn(async () => {
      throw new ForbiddenException({ code: 'LICENSE_SEATS_EXHAUSTED', detail: 'full', license: { limit: 1, used: 1, available: 0 } });
    });
    await expect(make(reserve).seatRestoredAccounts(tx([]), 'c')).rejects.toMatchObject({
      response: { code: 'BACKUP_RESTORE_SEATS_EXCEEDED', license: { usersInFile: 2, limit: 1 } },
    });
  });
});
