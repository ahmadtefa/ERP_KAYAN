import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
const pg = new EmbeddedPostgres({
  databaseDir: '/tmp/pgdata', user: 'kayan', password: 'kayan', port: 5544, persistent: true,
});
if (!existsSync('/tmp/pgdata/PG_VERSION')) await pg.initialise();
await pg.start();
console.log('postgres up on 5544');
