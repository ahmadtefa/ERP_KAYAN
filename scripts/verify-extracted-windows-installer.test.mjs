import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { Readable } from 'node:stream';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  REQUIRED_SUFFIXES,
  scanPrivateMaterialStream,
  verifyExtractedPayload,
} from './verify-extracted-windows-installer.mjs';

const sourceCommit = '0123456789abcdef0123456789abcdef01234567';
const required = [
  'erp_kayan.exe',
  'flutter_windows.dll',
  'data/icudtl.dat',
  'data/flutter_assets/AssetManifest.bin',
  'build/web/index.html',
  'backend/dist/src/main.js',
  'backend/dist/prisma/seed.js',
  'backend/node/node.exe',
  'backend/postgres/bin/initdb.exe',
  'backend/postgres/bin/postgres.exe',
  'backend/postgres/bin/libpq.dll',
  'backend/postgres/bin/pg_ctl.exe',
  'backend/postgres/bin/pg_isready.exe',
  'backend/postgres/bin/psql.exe',
  'backend/postgres/bin/pg_dump.exe',
  'backend/postgres/bin/pg_restore.exe',
  'backend/postgres/lib/plpgsql.dll',
  'backend/node_modules/prisma/build/index.js',
  'backend/node_modules/@prisma/client/package.json',
  'backend/node_modules/@prisma/adapter-pg/package.json',
  'backend/node_modules/@prisma/engines/package.json',
  'backend/node_modules/@prisma/engines/schema-engine-windows.exe',
  'backend/node_modules/pg/package.json',
  'backend/node_modules/argon2/package.json',
  'backend/node_modules/argon2/argon2.node',
  'backend/node_modules/sharp/package.json',
  'backend/node_modules/@img/sharp-win32-x64/package.json',
  'backend/node_modules/@img/sharp-win32-x64/sharp-win32-x64.node',
  'backend/node_modules/.prisma/client/index.js',
  'backend/prisma/schema.prisma',
  'backend/prisma/migrations/migration_lock.toml',
  'backend/prisma/migrations/20261029000000_test/migration.sql',
  'backend/scripts/prepare-database.mjs',
  'backend/scripts/database-state.mjs',
  'backend/scripts/migrate-deploy.mjs',
  'backend/scripts/apply-migrations.mjs',
  'backend/postgres/share/extension/plpgsql.control',
  'prerequisites/vc_redist.x64.exe',
  'runtime-manifest.json',
  'public-key.pem',
  'install-runtime.ps1',
  'repair-runtime.ps1',
  'remove-runtime.ps1',
  'remove-everything.ps1',
  'repair-kayan.bat',
  'database-control.ps1',
  'UnelevatedProcess.cs',
  'RepairTool.exe',
  // The payload contract requires the licence report tool, because the Setup
  // ships it and the Start-menu entry points at it. The fixture was not updated
  // with it, so every payload test failed on a file the build really produces.
  'LicenseTool.exe',
  'licenses/LICENSE',
  'licenses/PostgreSQL-LICENSE',
];

async function fixture(files = required) {
  const base = await mkdtemp(join(tmpdir(), 'kayan-payload-verify-'));
  const root = join(base, 'extracted');
  await mkdir(root, { recursive: true });
  const artifact = join(base, 'candidate.exe');
  await writeFile(artifact, 'candidate executable fixture');
  for (const relative of files) {
    const path = join(root, ...relative.split('/'));
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, 'fixture payload file');
  }
  const key = await readFile('distribution/windows/public-key.pem');
  await writeFile(join(root, 'public-key.pem'), key);
  const manifest = {
    product: 'KAYAN ERP',
    productVersion: '0.2.0',
    architecture: 'x64',
    sourceCommit,
    licenseBuildKind: 'product',
    licenseEnforcement: 'enforce',
    licensePublicKeySha256: createHash('sha256').update(key).digest('hex'),
  };
  await writeFile(join(root, 'runtime-manifest.json'), JSON.stringify(manifest));
  return { base, root, artifactPath: artifact };
}

test('accepts a complete product payload with the pinned production public key', async () => {
  const f = await fixture();
  try {
    const result = await verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit });
    assert.equal(result.result, 'payload-inspection-passed-not-install-tested');
    assert.equal(result.licensing.privateKeyMarkersFound, false);
    assert.ok(result.payload.fileCount >= required.length);
    assert.equal(result.installer.sha256, createHash('sha256').update(await readFile(f.artifactPath)).digest('hex'));
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('refuses a missing native Windows runtime binding', async () => {
  const f = await fixture();
  try {
    const { rm: removeFile } = await import('node:fs/promises');
    await removeFile(join(f.root, 'backend/node_modules/argon2/argon2.node'));
    await assert.rejects(
      verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit }),
      /Missing native Windows runtime binding: Argon2 Windows native binding/,
    );
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('refuses a missing PostgreSQL runtime executable', async () => {
  const f = await fixture();
  try {
    const { rm: removeFile } = await import('node:fs/promises');
    await removeFile(join(f.root, 'backend/postgres/bin/pg_dump.exe'));
    await assert.rejects(
      verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit }),
      /Required runtime payload entries are missing/,
    );
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('allows a documentation placeholder without key material', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.root, 'backend/dist/readme.txt'), 'Example: -----BEGIN PRIVATE KEY-----\\n...\\n-----END PRIVATE KEY-----');
    const result = await verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit });
    assert.equal(result.licensing.privateKeyMarkersFound, false);
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('refuses synthetic private-key material without writing it to disk', async () => {
  const { privateKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const der = privateKey.export({ type: 'pkcs8', format: 'der' });
  // Deliberately split across tiny chunks, including in the PEM delimiter.
  const chunks = Array.from(pem, (char) => Buffer.from(char));
  assert.ok(await scanPrivateMaterialStream(Readable.from(chunks)));
  assert.ok(await scanPrivateMaterialStream(Readable.from([der.subarray(0, 8), der.subarray(8)])));
  const encoded = der.toString('base64');
  assert.ok(await scanPrivateMaterialStream(Readable.from([encoded.slice(0, 12), encoded.slice(12)])));
});

test('refuses wrapped and ambiguous private key data even across chunk boundaries', async () => {
  const header = '-----BEGIN RSA PRIVATE KEY-----';
  const wrapped = header + '\\n' + 'A'.repeat(16) + '\\n' + 'B'.repeat(16);
  assert.ok(await scanPrivateMaterialStream(Readable.from([wrapped.slice(0, 15), wrapped.slice(15)])));
  assert.ok(await scanPrivateMaterialStream(Readable.from([header, ' '.repeat(512)])));
});

test('refuses build-only npm/Corepack files in the bundled Node runtime', async () => {
  const f = await fixture();
  try {
    const path = join(f.root, 'backend/node/node_modules/npm/docs/content/using-npm/config.md');
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, 'npm documentation only; no runtime dependency');
    await assert.rejects(
      verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit }),
      /Build-only npm\/Corepack files.*backend\/node\/node_modules\/npm/,
    );
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('refuses a payload manifest from a different commit', async () => {
  const f = await fixture();
  try {
    await assert.rejects(
      verifyExtractedPayload({ ...f, expectedSourceCommit: 'fedcba9876543210fedcba9876543210fedcba98' }),
      /source commit does not match/,
    );
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('checks every pre-install public-key copy without ignoring temporary payload files', async () => {
  const f = await fixture();
  try {
    const extra = join(f.root, 'tmp', 'public-key.pem');
    await mkdir(join(f.root, 'tmp'));
    await writeFile(extra, await readFile(join(f.root, 'public-key.pem')));
    assert.equal((await verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit })).result, 'payload-inspection-passed-not-install-tested');
    await writeFile(extra, 'different public key');
    await assert.rejects(verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit }), /copies do not match/);
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('an explicit test-signed mode cannot be mistaken for a product payload', async () => {
  const f = await fixture();
  try {
    await assert.rejects(verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit, mode: 'test-signed' }), /does not match/);
    await assert.rejects(verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit, mode: 'unknown' }), /Unknown installer inspection mode/);
    const key = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
    const manifest = JSON.parse(await readFile(join(f.root, 'runtime-manifest.json'), 'utf8'));
    manifest.licenseBuildKind = 'test-signed';
    manifest.licensePublicKeySha256 = createHash('sha256').update(key).digest('hex');
    await writeFile(join(f.root, 'public-key.pem'), key);
    await writeFile(join(f.root, 'runtime-manifest.json'), JSON.stringify(manifest));
    assert.equal((await verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit, mode: 'test-signed' })).licensing.buildKind, 'test-signed');
    await assert.rejects(verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit }), /does not match/);
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('temporary entries are subject to forbidden filename and key-material checks', async () => {
  const f = await fixture();
  try {
    const temp = join(f.root, 'tmp');
    await mkdir(temp);
    const banned = join(temp, '.env');
    await writeFile(banned, 'synthetic fixture');
    await assert.rejects(verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit }), /forbidden private-key or environment filename/);
    await rm(banned);
    // A marker-shaped dummy, not an actual private key.
    await writeFile(join(temp, 'opaque.bin'), '-----BEGIN PRIVATE KEY-----\n' + 'A'.repeat(64));
    await assert.rejects(verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit }), /private-key material/);
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('refuses case-insensitive collisions for Windows', { skip: process.platform === 'win32' }, async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.root, 'ERP_KAYAN.exe'), 'fixture');
    await assert.rejects(verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit }), /case-insensitive path collisions/);
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('accepts the UTF-8 BOM emitted by Windows PowerShell 5.1 manifests', async () => {
  const f = await fixture();
  try {
    const path = join(f.root, 'runtime-manifest.json');
    await writeFile(path, '\uFEFF' + await readFile(path, 'utf8'));
    assert.equal((await verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit })).result, 'payload-inspection-passed-not-install-tested');
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('the real requirement list includes every script in the migration chain', async () => {
  // The fixture above is its own list, so it can pass while the production list
  // is wrong - and that is exactly how a Setup carrying three of the four
  // scripts was extracted here and accepted. This test reads the production
  // list and builds a payload from it, so the list itself is under test.
  for (const name of [
    'backend/scripts/prepare-database.mjs',
    'backend/scripts/database-state.mjs',
    'backend/scripts/migrate-deploy.mjs',
    'backend/scripts/apply-migrations.mjs',
  ]) {
    assert.ok(
      REQUIRED_SUFFIXES.includes(name),
      `${name} must be required: prepare-database -> migrate-deploy -> apply-migrations is the chain that creates the schema`,
    );
  }

  // A payload built from the production list, minus the runner, must be
  // refused. This is the failure that shipped, reproduced.
  const files = [...required, 'backend/scripts/apply-migrations.mjs'];
  const f = await fixture(files);
  try {
    const { rm: removeFile } = await import('node:fs/promises');
    await removeFile(join(f.root, 'backend/scripts/apply-migrations.mjs'));
    await assert.rejects(
      verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit }),
      /backend\/scripts\/apply-migrations\.mjs/,
      'an installer without the migration runner must be refused',
    );
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('refuses a payload that ships JavaScript source maps', async () => {
  // Regression: 411 tsc source maps were staged into the product payload, a
  // third of backend/dist by size, carrying build-machine paths into a release.
  // The staging rule now skips them; this asserts the inspection refuses them
  // anyway, so a regression cannot reach a published installer unnoticed.
  const f = await fixture([...required, 'backend/dist/src/main.js.map']);
  try {
    await assert.rejects(
      () => verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit }),
      /source map/i,
      'a payload carrying source maps must be refused',
    );
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('refuses source maps anywhere in the payload, not only under backend/dist', async () => {
  const f = await fixture([...required, 'build/web/main.dart.js.map']);
  try {
    await assert.rejects(
      () => verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit }),
      /source map/i,
    );
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});

test('the staging rule in build-installer.ps1 skips source maps and keeps sources', async () => {
  // The inspection is the second line of defence. This is the first: prove the
  // packaging script actually skips .map, and prove it did so without turning
  // off source maps for development or deleting the sources.
  const packaging = await readFile('distribution/windows/build-installer.ps1', 'utf8');
  assert.match(packaging, /\.Extension -eq '\.map'/, 'packaging must skip .map while copying dist and prisma');
  // Excluding dist is not enough: npm ci writes source maps into node_modules
  // after the copy loop has already run, and 3830 of them reached the payload
  // on run 42895714241. The dependency tree must be swept after it is installed.
  assert.match(packaging, /Remove source maps from the staged dependency tree/,
    'packaging must sweep source maps from the staged tree after npm ci');
  const sweepAt = packaging.indexOf('Remove source maps from the staged dependency tree');
  const npmAt = packaging.indexOf("'ci','--omit=dev'");
  const prismaAt = packaging.indexOf("'generate')", packaging.indexOf('node_modules\prisma\build\index.js'));
  assert.ok(npmAt > 0 && prismaAt > npmAt, 'the sweep must follow npm ci and prisma generate');
  assert.ok(sweepAt > prismaAt, 'the sweep must run after the dependency tree is fully written');
  assert.match(packaging, /Get-ChildItem[^\n]*-Filter '\*\.map'/,
    'the sweep must find .map files at any depth, not only under dist');
  // The sweep deletes from the staged copy; it must never repoint at the
  // developer working tree.
  const sweep = packaging.slice(sweepAt, packaging.indexOf('[3/8]'));
  assert.doesNotMatch(sweep, /\$backend/, 'the sweep must not touch the original node_modules');
  assert.match(sweep, /\$app/, 'the sweep must operate on the staged package only');
  const tsconfig = JSON.parse(await readFile('backend/tsconfig.json', 'utf8'));
  assert.equal(tsconfig.compilerOptions.sourceMap, true,
    'source maps must stay enabled for development; the payload excludes them, it does not disable them');
  // The sources themselves are still checked in and still build: excluding them
  // from the payload must not mean deleting them from the repository.
  const sources = await readdir('backend/src', { recursive: true });
  assert.ok(sources.some((name) => name.endsWith('main.ts')), 'backend sources must remain in the repository');
});

test('reintroducing a source map anywhere makes the inspection fail', async () => {
  // The inverse test the packaging fix needs: prove that if the sweep is
  // removed or misses a path, the inspection still refuses the package. The
  // paths below are the ones that actually failed run 42895714241.
  const offenders = [
    'app/backend/node_modules/@fast-csv/format/build/src/formatter/rowformatter.js.map',
    'backend/node_modules/.prisma/client/index.js.map',
    'backend/postgres/share/timezone.js.map',
  ];
  for (const offender of offenders) {
    const f = await fixture([...required, offender]);
    try {
      await assert.rejects(
        () => verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit }),
        /source map/i,
        `${offender} must make the inspection fail`,
      );
    } finally {
      await rm(f.base, { recursive: true, force: true });
    }
  }
});

test('the payload inspection reports how many source maps it rejected', async () => {
  const maps = Array.from({ length: 7 }, (_, i) => `backend/node_modules/pkg/deep/dir/file${i}.js.map`);
  const f = await fixture([...required, ...maps]);
  try {
    await assert.rejects(
      () => verifyExtractedPayload({ ...f, expectedSourceCommit: sourceCommit }),
      /contains 7 source map/i,
      'the rejection must count the offenders so a regression is measurable',
    );
  } finally {
    await rm(f.base, { recursive: true, force: true });
  }
});
