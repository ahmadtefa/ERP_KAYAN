import { ForbiddenException } from '@nestjs/common';
import { BackupService } from './backup.service';

describe('restored accounts take licence seats', () => {
  const tx = (seated: string[]) => ({
    user: { findMany: jest.fn(async () => [{ id: 'u1', username: 'a' }, { id: 'u2', username: 'b' }]) },
    licenseSeatUsage: { findFirst: jest.fn(async ({ where }: { where: { userId: string } }) => (seated.includes(where.userId) ? { id: 's' } : null)) },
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
});
