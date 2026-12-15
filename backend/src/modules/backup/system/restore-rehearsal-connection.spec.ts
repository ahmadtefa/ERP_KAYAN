/**
 * Which account a restore talks to.
 *
 * The rehearsal database is created by the isolated restore-rehearsal account,
 * so the archive has to be put back by that same account: the application login
 * owns nothing there and PostgreSQL answers "permission denied for database".
 * The live database keeps the runtime connection, and the rehearsal credential
 * must never reach it.
 */
import { restoreTargetConnection } from './pg-support';

const RUNTIME = 'postgresql://erp_app:runtime-secret@127.0.0.1:5432/erp_kayan?schema=public';
const REHEARSAL = 'postgresql://kayan_restore_admin:rehearsal-secret@127.0.0.1:5432/postgres';
const SCRATCH = 'kayan_restore_check_1797356898706';

describe('the restore target connection', () => {
  const saved = { ...process.env };

  beforeEach(() => {
    process.env.DATABASE_URL = RUNTIME;
    process.env.KAYAN_RESTORE_ADMIN_DATABASE_URL = REHEARSAL;
    delete process.env.KAYAN_RESTORE_ADMIN_FILE;
  });

  afterEach(() => {
    process.env = { ...saved };
  });

  it('uses the rehearsal account for the scratch database it created', async () => {
    const target = await restoreTargetConnection(SCRATCH);
    expect(target).toContain(SCRATCH);
    expect(target).toContain('kayan_restore_admin');
    expect(target).not.toContain('erp_app');
    expect(target).not.toContain('runtime-secret');
  });

  it('keeps the runtime connection and the rehearsal credential apart for the live database', async () => {
    const target = await restoreTargetConnection('erp_kayan');
    expect(target).toContain('erp_app');
    expect(target).not.toContain('kayan_restore_admin');
    expect(target).not.toContain('rehearsal-secret');
  });

  it('never borrows the rehearsal account for another database name', async () => {
    const target = await restoreTargetConnection('erp_kayan_cycle');
    expect(target).toContain('erp_kayan_cycle');
    expect(target).not.toContain('kayan_restore_admin');
  });
});
