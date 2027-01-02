#!/usr/bin/env node
// Puts a company restore file into a program and then reads the program back:
// are the boxes and banks positive, does the trial balance balance, did the
// farm come back with its cycles.
//
// The file itself is checked by whoever built it; this checks the other half -
// that the program accepts it and that what it holds afterwards is the books a
// shop can work on. A file that was never restored is a guess.
//
// Only for a disposable proof server: it replaces a company's books.
//
//   KAYAN_API_BASE=http://127.0.0.1:PORT/api/v1 KAYAN_USERNAME=admin \
//   KAYAN_PASSWORD=... KAYAN_RESTORE_FILE=/path/company.json \
//   node scripts/kayan-restore-file-proof.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const api = new URL(process.env.KAYAN_API_BASE ?? 'about:blank');
assert(
  process.env.KAYAN_DISPOSABLE_INSTALLED_PROOF === '1' && api.protocol === 'http:' && api.hostname === '127.0.0.1',
  'Use only the disposable installed proof server',
);
const filePath = process.env.KAYAN_RESTORE_FILE;
assert(filePath, 'Missing KAYAN_RESTORE_FILE');
const username = process.env.KAYAN_USERNAME;
const password = process.env.KAYAN_PASSWORD;
assert(username && password, 'Missing disposable proof credentials');
// The file carries its own users, so the sign-in that reads the restored books
// is the file's own account, not the one the empty program was set up with.
const restoredUser = process.env.KAYAN_RESTORE_USERNAME ?? 'admin';
const restoredPassword = process.env.KAYAN_RESTORE_PASSWORD ?? 'Admin@12345';

const base = api.href.replace(/\/$/, '');
const lines = [];
const record = (label, value) => lines.push(`  ${label}: ${value}`);
const rows = (answer) => (Array.isArray(answer) ? answer : answer?.items ?? answer?.rows ?? answer?.data ?? []);
const money = (value) => Number(value ?? 0);

async function call(method, path, { token, body } = {}) {
  const multipart = body instanceof FormData;
  const res = await fetch(`${base}${path}`, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(300_000),
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body && !multipart ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? (multipart ? body : JSON.stringify(body)) : undefined,
  });
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!res.ok) {
    throw new Error(`${method} ${path} HTTP ${res.status}: ${buffer.toString('utf8').slice(0, 400)}`);
  }
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    return null;
  }
}

async function signIn(as = username, secret = password) {
  const login = await call('POST', '/auth/login', { body: { username: as, password: secret } });
  assert(login?.accessToken, `the proof could not sign in as ${as}`);
  return login.accessToken;
}

async function main() {
  const file = readFileSync(filePath);
  const digest = createHash('sha256').update(file).digest('hex');
  record('file', `${filePath} (${file.length} bytes, sha256 ${digest})`);

  let token = await signIn();

  const form = new FormData();
  form.append('file', new Blob([file], { type: 'application/json' }), 'company.json');
  const started = Date.now();
  await call('POST', '/backup/restore?replace=true', { token, body: form });
  record('restore', `accepted with replace in ${Math.round((Date.now() - started) / 1000)}s`);
  // The restore replaces the company's own user rows, so the session that asked
  // for it is gone with them: every read below is a fresh sign-in.
  token = await signIn(restoredUser, restoredPassword);

  // ── the boxes and the banks ─────────────────────────────────────────────
  const boxes = rows(await call('GET', '/cash/accounts', { token }));
  assert.ok(boxes.length > 0, 'the restored company has no cash box or bank at all');
  const negative = boxes.filter((box) => money(box.balance ?? box.currentBalance) < 0);
  for (const box of boxes) {
    record(`box ${box.code} (${box.nameAr ?? box.nameEn})`, `${money(box.balance ?? box.currentBalance).toFixed(2)}`);
  }
  assert.equal(negative.length, 0, `a cash box or bank came back negative: ${negative.map((b) => `${b.code} ${money(b.balance ?? b.currentBalance).toFixed(2)}`).join(', ')}`);

  // ── the trial balance ───────────────────────────────────────────────────
  const trial = await call('GET', '/reports/trial-balance', { token });
  const trialRows = rows(trial);
  assert.ok(trialRows.length > 0, 'the trial balance came back empty');
  const debit = trialRows.reduce((sum, row) => sum + money(row.debit), 0);
  const credit = trialRows.reduce((sum, row) => sum + money(row.credit), 0);
  record('trial balance', `${debit.toFixed(2)} = ${credit.toFixed(2)} over ${trialRows.length} accounts`);
  assert.ok(Math.abs(debit - credit) < 0.01, `the trial balance does not balance: ${debit.toFixed(2)} vs ${credit.toFixed(2)}`);

  // ── the farm ────────────────────────────────────────────────────────────
  const cycles = rows(await call('GET', '/plugins/agriculture/reports/cycles', { token }));
  const harvests = rows(await call('GET', '/plugins/agriculture/cycles/harvests', { token }));
  record('agriculture', `cycles ${cycles.length}, harvests ${harvests.length}`);
  assert.ok(cycles.length > 0, 'the farm came back with no cycles');
  assert.ok(harvests.length > 0, 'the farm came back with no harvests');
  const harvested = cycles.filter((cycle) => `${cycle.status}`.toUpperCase() === 'HARVESTED');
  assert.equal(harvested.length, cycles.length, 'a cycle came back that the file says was harvested');
  const withoutCost = cycles.filter((cycle) => money(cycle.total_cost ?? cycle.totalCost) <= 0);
  assert.equal(withoutCost.length, 0, 'a cycle came back with no cost on it');

  // ── what the file says the books hold ───────────────────────────────────
  const invoices = rows(await call('GET', '/sales/invoices?limit=1', { token }));
  record('sales invoices', `${invoices.length > 0 ? 'present' : 'none found'}`);

  // ignore: avoid_print
  console.log(['restore proof', ...lines, 'PASS'].join('\n'));
}

main().catch((error) => {
  // ignore: avoid_print
  console.log(['restore proof', ...lines, `FAIL ${error.message}`].join('\n'));
  process.exitCode = 1;
});
