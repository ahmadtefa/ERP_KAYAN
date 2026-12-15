/**
 * What a restore removes before it puts the archive back.
 *
 * A restore replaces the whole database, so every schema the archive is going
 * to create has to be gone first. Leaving one behind makes the archive's own
 * `CREATE SCHEMA` collide and `pg_restore --exit-on-error` stops there — which
 * is exactly what a live installation with an activated add-on hit: the
 * archive carried `CREATE SCHEMA plugin_agriculture`, the database already had
 * it, and the restore (and its rollback) failed one second in.
 *
 * The listing below is the shape `pg_restore --list` prints for an archive
 * with an add-on schema.
 */
import { parseDumpSchemas, schemasToDropBeforeRestore } from './pg-support';

const LISTING = `;
; Archive created at 2026-12-15 19:28:09 UTC
;     dbname: erp_kayan
;     TOC Entries: 812
;
; Selected TOC Entries:
;
2; 3079 16385 SCHEMA - public erp_app
2104; 3079 16402 SCHEMA - plugin_agriculture erp_app
2110; 3079 16407 SCHEMA - plugin_maintenance erp_app
2116; 3079 16411 SCHEMA - plugin_manufacturing erp_app
3; 1259 16386 TABLE public company erp_app
2117; 1259 16412 TABLE plugin_agriculture harvest erp_app
2118; 1259 16413 TABLE plugin_agriculture cycle erp_app
2119; 1259 16414 SEQUENCE plugin_agriculture cycle_seq erp_app
`;

describe('the schemas an archive creates', () => {
  it('reads the schema entries and nothing else', () => {
    expect(parseDumpSchemas(LISTING)).toEqual([
      'public',
      'plugin_agriculture',
      'plugin_maintenance',
      'plugin_manufacturing',
    ]);
  });

  it('keeps a quoted name whole and undoes its quoting', () => {
    const listing = [
      '7; 3079 16402 SCHEMA - "my schema" erp_app',
      '8; 3079 16403 SCHEMA - "odd""name" erp_app',
    ].join('\n');
    expect(parseDumpSchemas(listing)).toEqual(['my schema', 'odd"name']);
  });

  it('finds no schema in a listing that has none', () => {
    expect(parseDumpSchemas('; only a comment\n')).toEqual([]);
  });
});

describe('the schemas a restore drops first', () => {
  it('drops every schema the archive recreates, the add-on schemas included', () => {
    expect(schemasToDropBeforeRestore(parseDumpSchemas(LISTING))).toEqual([
      'public',
      'plugin_agriculture',
      'plugin_maintenance',
      'plugin_manufacturing',
    ]);
  });

  it('never drops PostgreSQL own schemas or the restore control schema', () => {
    const drop = schemasToDropBeforeRestore([
      'pg_catalog',
      'information_schema',
      'pg_toast',
      'pg_temp_3',
      'pg_toast_temp_3',
      'kayan_restore_control',
      'public',
    ]);
    expect(drop).toEqual(['public']);
  });

  it('drops the public schema even when the archive does not name it', () => {
    // A dump of a database whose public schema is the default one carries no
    // schema entry, and the tables still have to land in an empty schema.
    expect(schemasToDropBeforeRestore([])).toEqual(['public']);
    expect(schemasToDropBeforeRestore(['plugin_agriculture'])).toEqual(['public', 'plugin_agriculture']);
  });

  it('drops each schema once and refuses an empty name', () => {
    expect(schemasToDropBeforeRestore(['public', '', 'public', 'plugin_cash'])).toEqual([
      'public',
      'plugin_cash',
    ]);
  });
});
