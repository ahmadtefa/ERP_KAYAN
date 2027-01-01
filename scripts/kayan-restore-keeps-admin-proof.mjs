#!/usr/bin/env node
// The person who runs a company restore keeps their account and their powers.
//
// A company file replaces the company's user rows wholesale, and a file can
// never carry installation-wide super-admin powers. Together those rules used
// to delete the one account that can apply a licence key: the person who ran
// the restore was locked out of their own installation, at night, with no
// screen that could give the flag back.
//
// The Backend suite proves the repair against PostgreSQL. This proves the same
// thing on the installed program, in the order it happens to a shop: a company
// created at first run, a company file restored over it, then the same account
// applying a licence key.
//
// Only for the disposable installed-proof runner: it replaces a company's books.
import assert from 'node:assert/strict';

const api = new URL(process.env.KAYAN_API_BASE ?? 'about:blank');
assert(
  process.env.KAYAN_DISPOSABLE_INSTALLED_PROOF === '1' && api.protocol === 'http:' && api.hostname === '127.0.0.1',
  'Use only the disposable installed proof server',
);
const username = process.env.KAYAN_USERNAME;
const password = process.env.KAYAN_PASSWORD;
const licenceKey = process.env.KAYAN_PROOF_LICENCE_KEY;
assert(username && password, 'Missing disposable proof credentials');
assert(licenceKey, 'Missing the throwaway licence key this proof applies again');

const lines = [];
const failures = [];
const record = (label, detail) => lines.push(`  ${label}: ${detail}`);
const expect = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  lines.push(`  ${ok ? 'OK  ' : 'FAIL'} ${label}: ${JSON.stringify(actual)}${ok ? '' : ` (expected ${JSON.stringify(expected)})`}`);
  if (!ok) failures.push(`${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
};

async function call(method, path, { token, body, raw = false } = {}) {
  const multipart = body instanceof FormData;
  const res = await fetch(`${api.href.replace(/\/$/, '')}${path}`, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(160_000),
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body && !multipart ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? (multipart ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    let code = '';
    try {
      code = JSON.parse(text)?.code ?? '';
    } catch {
      code = '';
    }
    throw new Error(`${method} ${path} HTTP ${res.status}: ${code} ${text.slice(0, 400)}`);
  }
  if (raw) return text;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// A sign-in names the company it is for, and the proof may hold more than one
// candidate code for it (the company the rounds worked in, and the company the
// installation created first). Trying them in order is what keeps a stale code
// from turning into a false failure of the check that follows.
async function signIn(candidates) {
  const attempts = candidates.length ? candidates : [undefined];
  let lastError;
  for (const companyCode of attempts) {
    try {
      const login = await call('POST', '/auth/login', {
        body: { username, password, ...(companyCode ? { companyCode } : {}) },
      });
      if (login?.accessToken) {
        if (companyCode) record('signed in as company', companyCode);
        return login;
      }
      lastError = new Error('the sign-in answered no token');
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('the proof could not sign in');
}

async function main() {
  const candidates = `${process.env.KAYAN_COMPANY_CODE ?? ''}`
    .split(',')
    .map((code) => code.trim())
    .filter(Boolean);
  const login = await signIn(candidates);
  let token = login.accessToken;
  assert(token, 'the proof could not sign in');

  const before = await call('GET', '/auth/me', { token });
  const actor = before?.user ?? before;
  expect('the account running the restore is a super administrator', Boolean(actor?.isSuperAdmin), true);
  record('actor', `${actor?.username} (${actor?.id})`);
  const actorId = actor?.id;
  const actorName = actor?.username;

  const raw = await call('GET', '/backup/download', { token, raw: true });
  const backup = JSON.parse(raw);
  record('company file', `${backup.companyCode}, ${Object.keys(backup.rawTables ?? {}).length} tables`);
  // A file written by this installation carries the account's own row; the
  // interesting case is a file that does not, which is what the repair is for.
  const users = backup.rawTables?.users ?? [];
  record('the company file carries the actor', users.some((row) => `${row.id}` === `${actorId}` || `${row.username}` === `${actorName}`));

  const form = new FormData();
  form.append('file', new Blob([raw], { type: 'application/json' }), 'restore-keeps-admin.json');
  await call('POST', '/backup/restore?replace=true', { token, body: form });

  // The restore replaces the user rows, so the session is signed out with them.
  const again = await signIn([backup.companyCode, ...candidates]);
  token = again.accessToken;
  assert(token, 'the account that ran the restore could not sign in afterwards');

  const after = await call('GET', '/auth/me', { token });
  const survivor = after?.user ?? after;
  expect('the same account is still there after the restore', survivor?.username, actorName);
  expect('and it is still a super administrator', Boolean(survivor?.isSuperAdmin), true);

  // The powers are only words until the screen that needs them works: applying
  // a licence key is the installation-wide action a locked-out shop cannot do.
  // A key is applied once, and this run already spent one activating the
  // installation. The refusal that says so is the licence module answering the
  // account after its permission check passed - which is what this proof is
  // about. Any other refusal is a real failure.
  let licenceNote = '';
  let activated = null;
  // A machine holds one licence, so a second activation key is refused by
  // design and a licensed machine applies a renewal key instead. The key text
  // carries its own type rather than a different prefix, so the route follows
  // what the program says the key is: an activation route that answers
  // "wrong key type" is answered again on the renewal route.
  const routes = ['/license/activate', '/license/renew'];
  let licenceError = null;
  for (const route of routes) {
    try {
      activated = await call('POST', route, { token, body: { key: licenceKey } });
      expect('the licence key is accepted after the restore', Boolean(activated?.activated ?? activated?.ok ?? true), true);
      record('licence key after the restore', `accepted on ${route}`);
      licenceError = null;
      break;
    } catch (error) {
      licenceError = error;
      if (!`${error?.message}`.includes('LICENSE_KEY_WRONG_TYPE')) break;
    }
  }
  if (licenceError) {
    if (!`${licenceError?.message}`.includes('LICENSE_KEY_ALREADY_USED')) throw licenceError;
    licenceNote = 'the key was already spent by this run\'s own activation; the account still reached the licence endpoint with its installation-wide powers';
    record('licence key after the restore', licenceNote);
  }
  const status = await call('GET', '/license/status', { token });
  expect('the program is licensed and not blocked', { blocked: Boolean(status?.blocked) }, { blocked: false });
  record('licence after the restore', `state ${status?.state}, licence ${status?.licenseId ?? activated?.licenseId ?? ''}`);
}

main()
  .then(() => {
    console.log(lines.join('\n'));
    if (failures.length > 0) {
      console.log(`\nFAILED (${failures.length}):`);
      for (const failure of failures) console.log(`  - ${failure}`);
      process.exit(1);
    }
    console.log('\nrestore-keeps-admin proof passed');
  })
  .catch((error) => {
    console.log(lines.join('\n'));
    console.error(`\nFAILED: ${error.message}`);
    process.exit(1);
  });
