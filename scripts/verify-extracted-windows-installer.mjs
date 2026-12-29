import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePem } from './license-build-policy.mjs';

export const REQUIRED_SUFFIXES = [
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
  'backend/node_modules/prisma/build/index.js',
  'backend/node_modules/@prisma/client/package.json',
  'backend/node_modules/@prisma/adapter-pg/package.json',
  'backend/node_modules/@prisma/engines/package.json',
  'backend/node_modules/@prisma/engines/schema-engine-windows.exe',
  'backend/node_modules/pg/package.json',
  'backend/node_modules/argon2/package.json',
  'backend/node_modules/sharp/package.json',
  'backend/node_modules/@img/sharp-win32-x64/package.json',
  'backend/node_modules/.prisma/client/index.js',
  'backend/prisma/schema.prisma',
  'backend/prisma/migrations/migration_lock.toml',
  'backend/scripts/prepare-database.mjs',
  'backend/scripts/database-state.mjs',
  'backend/scripts/migrate-deploy.mjs',
  // The chain is prepare-database -> migrate-deploy -> apply-migrations. This
  // list stopped at the second, which is why the Setup that carried three of
  // the four scripts extracted here and passed: the check that reads the real
  // binary did not know the last one existed. It is the file that actually
  // writes _prisma_migrations.
  'backend/scripts/apply-migrations.mjs',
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
  'LicenseTool.exe',
  'licenses/LICENSE',
  'licenses/PostgreSQL-LICENSE',
];
const FORBIDDEN_NODE_PACKAGE_PATHS = [
  /(^|\/)backend\/node\/node_modules\/(?:npm|corepack)(?:\/|$)/i,
  /(^|\/)backend\/node\/(?:npm|npx|corepack)(?:\.cmd)?$/i,
];
// The key generator signs licences with the operator's private key. It belongs
// on the operator's machine and never inside a package that reaches a shop: a
// delivered build that carried it would hand every customer the ability to
// mint their own licences.
const FORBIDDEN_ISSUER_PATHS = [
  /(^|\/)tools\/license-generator(?:\/|$)/i,
  /(^|\/)kayan-license\.mjs$/i,
];

const REQUIRED_NATIVE_BINDINGS = [
  { description: 'Argon2 Windows native binding', pattern: /(^|\/)backend\/node_modules\/argon2\/.*\.node$/i },
  { description: 'Sharp Windows x64 native binding', pattern: /(^|\/)backend\/node_modules\/@img\/sharp-win32-x64\/.*\.node$/i },
];

// Documentation may quote PEM delimiters around an ellipsis, which is not key
// material. A delimiter followed by a plausible base64 payload is refused even
// if it is truncated or encrypted; do not attempt to print or decode it. Keep
// separate detection for an unarmoured/base64 Ed25519 PKCS#8 key.
const PRIVATE_PEM_MATERIAL = /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----(?:(?:\\r|\\n)|[\r\n\t ]){0,511}(?:[A-Za-z0-9+/](?:(?:\\r|\\n)|[\r\n\t ]){0,511}){32}/;
const AMBIGUOUS_PRIVATE_PEM = /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----(?:(?:\\r|\\n)|[\r\n\t ]){512,}/;
const ED25519_PKCS8_BASE64 = /MC4CAQAwBQYDK2VwBCIEI/;
const ED25519_PKCS8_DER = Buffer.from('302e020100300506032b657004220420', 'hex').toString('latin1');

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function sha256File(path) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}

function normalizePath(value) {
  return value.replaceAll('\\', '/').replace(/^\.\/+/, '').toLowerCase();
}

function hasSuffix(paths, suffix) {
  const wanted = normalizePath(suffix);
  return paths.some((path) => path === wanted || path.endsWith('/' + wanted));
}

async function listFiles(root) {
  const files = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error('Symbolic links are forbidden in the extracted payload.');
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) files.push(full);
      else throw new Error('The extracted payload contains an unsupported filesystem entry.');
    }
  }
  await walk(root);
  return files;
}

export async function scanPrivateMaterialStream(stream) {
  let tail = '';
  for await (const chunk of stream) {
    const text = tail + Buffer.from(chunk).toString('latin1');
    if (PRIVATE_PEM_MATERIAL.test(text)) return 'PEM private-key material';
    // Excessive whitespace makes a header ambiguous. Refuse instead of
    // allowing a long separator to evade the bounded streaming overlap.
    if (AMBIGUOUS_PRIVATE_PEM.test(text)) return 'ambiguous PEM private-key header';
    if (ED25519_PKCS8_BASE64.test(text)) return 'Ed25519 PKCS#8 private-key prefix';
    if (text.includes(ED25519_PKCS8_DER)) return 'Ed25519 PKCS#8 DER private-key prefix';
    // Maximum permitted separation plus 32 base64 symbols fits the overlap,
    // even when each separator is an escaped two-character newline.
    tail = text.slice(-34816);
  }
  return null;
}

async function scanForPrivateMaterial(file) {
  return scanPrivateMaterialStream(createReadStream(file));
}

export async function verifyExtractedPayload({ artifactPath, root, expectedSourceCommit, mode = 'product' }) {
  if (!['product', 'test-signed'].includes(mode)) throw new Error('Unknown installer inspection mode.');
  const artifact = resolve(artifactPath);
  const payloadRoot = resolve(root);
  if (!expectedSourceCommit || !/^[0-9a-f]{40}$/i.test(expectedSourceCommit)) {
    throw new Error('An exact 40-character source commit is required.');
  }
  const artifactInfo = await stat(artifact);
  if (!artifactInfo.isFile() || artifactInfo.size <= 0) throw new Error('The candidate installer is missing or empty.');
  const artifactHashBefore = await sha256File(artifact);

  const files = await listFiles(payloadRoot);
  if (files.length === 0) throw new Error('The extractor produced an empty payload.');
  const relativePaths = files.map((file) => normalizePath(relative(payloadRoot, file)));
  if (new Set(relativePaths).size !== relativePaths.length) {
    throw new Error('The extracted payload contains case-insensitive path collisions.');
  }
  for (const path of relativePaths) {
    if (path.split('/').some((part) => !part || part === '.' || part === '..' || /[:<>"|?*]|[. ]$/.test(part))) {
      throw new Error('The extracted payload contains an unsafe Windows path.');
    }
  }
  for (const forbidden of relativePaths) {
    if (/(^|\/)(?:private[-_]?key(?:\..*)?|\.env(?:\..*)?|[^/]+\.(?:p12|pfx|jks|keystore))$/i.test(forbidden)) {
      throw new Error('A forbidden private-key or environment filename is present in the extracted payload.');
    }
    if (/(^|\/)demo-company\.json$/i.test(forbidden)) {
      throw new Error('The production installer unexpectedly contains the demo-company backup.');
    }
  }

  for (const path of relativePaths) {
    if (FORBIDDEN_NODE_PACKAGE_PATHS.some((pattern) => pattern.test(path))) {
      throw new Error(`Build-only npm/Corepack files must not be bundled into the runtime: ${path}.`);
    }
    if (FORBIDDEN_ISSUER_PATHS.some((pattern) => pattern.test(path))) {
      throw new Error(`The licence issuer's key generator must never ship in a delivered package: ${path}.`);
    }
  }

  const missing = REQUIRED_SUFFIXES.filter((suffix) => !hasSuffix(relativePaths, suffix));
  if (missing.length) throw new Error('Required runtime payload entries are missing: ' + missing.join(', '));
  // Source maps must never ship. They are a development aid, they roughly
  // double the shipped JavaScript, and they embed absolute paths from the build
  // machine. If one reaches the payload the staging rule stopped working, and
  // the package must be refused rather than silently published.
  const sourceMaps = relativePaths.filter((path) => /\.map$/i.test(path));
  if (sourceMaps.length) {
    throw new Error(`The payload contains ${sourceMaps.length} source map file(s), which production must not ship: ${sourceMaps.slice(0, 5).join(', ')}`);
  }
  if (!relativePaths.some((path) => /(^|\/)backend\/prisma\/migrations\/[^/]+\/migration\.sql$/i.test(path))) {
    throw new Error('The extracted payload contains no actual Prisma migration SQL.');
  }
  if (!relativePaths.some((path) => /(^|\/)backend\/postgres\/lib\/.+/i.test(path))) {
    throw new Error('The extracted payload contains no PostgreSQL runtime libraries.');
  }
  if (!relativePaths.some((path) => /(^|\/)backend\/postgres\/share\/.+/i.test(path))) {
    throw new Error('The extracted payload contains no PostgreSQL shared runtime data.');
  }
  for (const binding of REQUIRED_NATIVE_BINDINGS) {
    if (!relativePaths.some((path) => binding.pattern.test(path))) {
      throw new Error(`Missing native Windows runtime binding: ${binding.description}.`);
    }
  }

  const manifests = files.filter((file) => normalizePath(relative(payloadRoot, file)) === 'runtime-manifest.json'
    || normalizePath(relative(payloadRoot, file)).endsWith('/runtime-manifest.json'));
  if (manifests.length !== 1) throw new Error('The extracted payload has a missing or ambiguous runtime manifest.');
  let manifest;
  try {
    // Windows PowerShell 5.1 writes UTF-8 with a BOM; pwsh 7 does not.
    manifest = JSON.parse((await readFile(manifests[0], 'utf8')).replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('The extracted runtime manifest is unreadable.');
  }
  if (manifest.sourceCommit?.toLowerCase() !== expectedSourceCommit.toLowerCase()) {
    throw new Error('The installer manifest source commit does not match the exact CI checkout.');
  }
  if (manifest.product !== 'KAYAN ERP' || manifest.architecture !== 'x64') {
    throw new Error('The extracted runtime manifest does not identify the expected x64 KAYAN ERP product.');
  }
  if (manifest.licenseBuildKind !== mode || manifest.licenseEnforcement !== 'enforce') {
    throw new Error('The extracted installer does not match the requested licence-enforced build mode.');
  }

  // Inno may contain a temporary pre-install comparison copy as well as the
  // installed key. Scan both, and require identical bytes; only the key next
  // to the single runtime manifest is the installed key.
  const publicKeys = files.filter((file) => basename(file).toLowerCase() === 'public-key.pem');
  const installedKey = join(dirname(manifests[0]), 'public-key.pem');
  if (!publicKeys.includes(installedKey) || publicKeys.length > 2) {
    throw new Error('The extracted payload has a missing or ambiguous installed public key.');
  }
  for (const path of publicKeys) {
    if ((await stat(path)).size > 4096) throw new Error('An embedded public key is too large.');
  }
  const publicKeyBytes = await readFile(installedKey);
  for (const path of publicKeys) {
    if (!(await readFile(path)).equals(publicKeyBytes)) throw new Error('Embedded public-key copies do not match.');
  }
  const publicKeyHash = sha256(publicKeyBytes);
  if (typeof manifest.licensePublicKeySha256 !== 'string'
      || manifest.licensePublicKeySha256.toLowerCase() !== publicKeyHash) {
    throw new Error('The runtime manifest public-key hash does not match the extracted key bytes.');
  }
  const fingerprint = validatePem(publicKeyBytes.toString('utf8'), mode);

  for (const file of files) {
    const marker = await scanForPrivateMaterial(file);
    if (marker) {
      const relativeFile = normalizePath(relative(payloadRoot, file));
      throw new Error(`A supported private-key marker (${marker}) was found in extracted payload file: ${relativeFile}.`);
    }
  }

  const artifactHashAfter = await sha256File(artifact);
  if (artifactHashAfter !== artifactHashBefore) throw new Error('The candidate installer changed during inspection.');

  const totalPayloadBytes = (await Promise.all(files.map(async (file) => (await stat(file)).size)))
    .reduce((sum, size) => sum + size, 0);
  return {
    result: 'payload-inspection-passed-not-install-tested',
    sourceCommit: expectedSourceCommit,
    installer: {
      path: basename(artifact),
      bytes: artifactInfo.size,
      sha256: artifactHashBefore,
    },
    payload: {
      fileCount: files.length,
      uncompressedBytes: totalPayloadBytes,
      requiredEntries: REQUIRED_SUFFIXES.length,
      migrationSqlCount: relativePaths.filter((path) => /(^|\/)backend\/prisma\/migrations\/[^/]+\/migration\.sql$/i.test(path)).length,
      postgresLibraryFiles: relativePaths.filter((path) => /(^|\/)backend\/postgres\/lib\/.+/i.test(path)).length,
      postgresSharedFiles: relativePaths.filter((path) => /(^|\/)backend\/postgres\/share\/.+/i.test(path)).length,
    },
    licensing: {
      buildKind: manifest.licenseBuildKind,
      enforcement: manifest.licenseEnforcement,
      publicKeySha256: publicKeyHash,
      publicKeyFingerprint: fingerprint,
      privateKeyMarkersFound: false,
    },
  };
}

function parseArgs(args) {
  const result = {};
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (!['--artifact', '--root', '--source-commit', '--report'].includes(flag) || !value || value.startsWith('--')) {
      throw new Error('Usage: --artifact <setup.exe> --root <extracted-dir> --source-commit <40-char-sha> [--report <path>]');
    }
    const key = ({ '--artifact': 'artifactPath', '--root': 'root', '--source-commit': 'expectedSourceCommit', '--report': 'reportPath' })[flag];
    if (result[key] !== undefined) throw new Error('Duplicate command-line option.');
    result[key] = value;
  }
  if (!result.artifactPath || !result.root || !result.expectedSourceCommit) {
    throw new Error('Usage: --artifact <setup.exe> --root <extracted-dir> --source-commit <40-char-sha> [--report <path>]');
  }
  return result;
}

async function main(args) {
  const options = parseArgs(args);
  const report = await verifyExtractedPayload(options);
  const json = JSON.stringify(report, null, 2);
  if (options.reportPath) {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(resolve(options.reportPath), json + '\n', { flag: 'wx' });
  }
  console.log(json);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    const safeMessage = String(error.message).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
    if (process.env.GITHUB_ACTIONS === 'true') console.log('::error title=Extracted installer verification refused::' + safeMessage);
    console.error('Extracted installer verification refused: ' + error.message);
    process.exitCode = 1;
  });
}
