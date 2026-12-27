#!/usr/bin/env node
// A company file made by this build, taken out of a program that has run a full
// farm round, then put back - and read afterwards to prove it came back whole.
//
// A shop that receives the program with a sample file needs that file to have
// been through this: a file that was never restored is a guess about what the
// program can read. The three things this build fixed in a farm's own settings
// (the seeds account is an expense account, the farm names the box it pays
// from, a harvest carries the payment it posted) are checked here on the
// restored rows, not on the rows that were written.
//
// Only for the disposable installed-proof runner: it replaces a company's books.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const api = new URL(process.env.KAYAN_API_BASE ?? 'about:blank');
assert(
  process.env.KAYAN_DISPOSABLE_INSTALLED_PROOF === '1' && api.protocol === 'http:' && api.hostname === '127.0.0.1',
  'Use only the disposable installed proof server',
);
const outPath = process.env.KAYAN_DEMO_FILE_OUT;
assert(outPath, 'Missing the path the sample file is written to');
const username = process.env.KAYAN_USERNAME;
const password = process.env.KAYAN_PASSWORD;
assert(username && password, 'Missing disposable proof credentials');

const base = api.href.replace(/\/$/, '');
const lines = [];
const record = (label, value) => lines.push(`  ${label}: ${value}`);
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');
const rows = (answer) => (Array.isArray(answer) ? answer : answer?.items ?? answer?.rows ?? []);
const item = (answer) => (Array.isArray(answer) ? answer[0] : answer?.item ?? answer);

async function call(method, path, { token, body, raw = false } = {}) {
  const multipart = body instanceof FormData;
  const res = await fetch(`${base}${path}`, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(180_000),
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
  if (raw) return buffer;
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    return null;
  }
}

async function signIn() {
  const candidates = `${process.env.KAYAN_COMPANY_CODE ?? ''}`.split(',').map((c) => c.trim()).filter(Boolean);
  let last;
  for (const companyCode of [...candidates, undefined]) {
    try {
      const login = await call('POST', '/auth/login', { body: { username, password, ...(companyCode ? { companyCode } : {}) } });
      if (login?.accessToken) return login.accessToken;
    } catch (error) {
      last = error;
    }
  }
  throw last ?? new Error('the proof could not sign in');
}

async function main() {
  let token = await signIn();
  const farm = (method, path, body) => call(method, `/plugins/agriculture${path}`, { token, body });
  const dairy = (method, path, body) => call(method, `/plugins/dairy${path}`, { token, body });

  // ── the file, as this build writes it ────────────────────────────────────
  const file = await call('GET', '/backup/download', { token, raw: true });
  const archive = JSON.parse(file.toString('utf8'));
  assert.equal(archive.format, 'kayan-backup', 'the file is not a company file');
  writeFileSync(outPath, file);
  const digest = sha256(file);
  record('file', `${outPath} (${file.length} bytes, sha256 ${digest})`);

  const harvestsInFile = archive.rawTables?.['plugin_agriculture.cycle_harvests_all'] ?? [];
  const paidHarvests = harvestsInFile.filter((row) => row.labor_payment_journal_id || row.equipment_payment_journal_id);
  record('harvests in the file', `${harvestsInFile.length}, of them carrying a payment journal: ${paidHarvests.length}`);
  assert.ok(harvestsInFile.length > 0, 'the file carries no harvest rows - the round did not run');
  assert.equal(paidHarvests.length, harvestsInFile.length, 'a harvest in the file was saved without posting its payment');

  const cyclesBefore = rows(await farm('GET', '/reports/cycles')).length;
  const harvestsBefore = rows(await farm('GET', '/cycles/harvests')).length;
  const animalsBefore = rows(await dairy('GET', '/animals')).length;
  const milkingsBefore = rows(await dairy('GET', '/milkings')).length;
  record('before the restore', `cycles ${cyclesBefore}, harvests ${harvestsBefore}, animals ${animalsBefore}, milkings ${milkingsBefore}`);

  // ── put it back ─────────────────────────────────────────────────────────
  const form = new FormData();
  form.append('file', new Blob([file], { type: 'application/json' }), 'demo-company.json');
  await call('POST', '/backup/restore?replace=true', { token, body: form });
  record('restore', 'accepted with replace');
  // The restore replaced the company's user rows, so the session that asked for
  // it is gone with them. Every read below is a fresh sign-in.
  token = await signIn();

  const cyclesAfter = rows(await farm('GET', '/reports/cycles')).length;
  const harvestsAfter = rows(await farm('GET', '/cycles/harvests')).length;
  const animalsAfter = rows(await dairy('GET', '/animals')).length;
  const milkingsAfter = rows(await dairy('GET', '/milkings')).length;
  record('after the restore', `cycles ${cyclesAfter}, harvests ${harvestsAfter}, animals ${animalsAfter}, milkings ${milkingsAfter}`);
  assert.equal(cyclesAfter, cyclesBefore, 'the cycles did not come back');
  assert.equal(harvestsAfter, harvestsBefore, 'the harvests did not come back');
  assert.equal(animalsAfter, animalsBefore, 'the herd did not come back');
  assert.equal(milkingsAfter, milkingsBefore, 'the milkings did not come back');

  // ── the three things this build fixed, read off the restored rows ───────
  const chart = rows(await call('GET', '/accounting/chart-of-accounts', { token }));
  const byId = new Map(chart.map((row) => [`${row.id}`, row]));
  const byCode = new Map(chart.map((row) => [`${row.code}`, row]));
  const resolve = (value) => byId.get(`${value}`) ?? byCode.get(`${value}`) ?? null;

  // The farm's own settings screen lists the accounts it posts to, each with
  // its code. Reading that list is what tells a restored farm whose seeds
  // account is an expense account from one that still posts seeds to stock.
  const posted = rows(await farm('GET', '/settings/accounts'));
  const lineFor = (word) => posted.find((row) => `${row.account ?? ''}`.includes(word));
  const seedsLine = lineFor('التقاوي') ?? lineFor('تقاوي');
  const cashLine = lineFor('الدفع') ?? lineFor('النقدية');
  const seeds = resolve(seedsLine?.code);
  const cash = resolve(cashLine?.code);
  record('seeds account', `${seedsLine?.code ?? 'none'} ${seeds?.nameAr ?? ''} (${seeds?.type ?? 'not in the chart'})`);
  record('farm cash account', `${cashLine?.code ?? 'none'} ${cash?.nameAr ?? ''}`);
  assert.ok(seeds, 'the restored farm settings name a seeds account that is not in the chart');
  assert.equal(
    `${seeds.type}`.toUpperCase(),
    'EXPENSE',
    'the restored farm pays for seeds out of a non-expense account',
  );
  assert.ok(cash, 'the restored farm settings name no cash account');

  const boxes = rows(await call('GET', '/cash/accounts', { token }));
  const boundBox = boxes.find((box) => `${box.accountId}` === `${cash.id}`);
  record('the farm box', boundBox ? `${boundBox.code ?? boundBox.id}` : 'none bound to the cash account');
  assert.ok(boundBox, 'the cash account the farm pays from has no box bound to it');

  // A restored harvest must still be readable with its payment beside it.
  const restoredHarvest = rows(await farm('GET', '/cycles/harvests'))[0] ?? {};
  record('a restored harvest', `${restoredHarvest.cycleNumber ?? restoredHarvest.cycle_number} on ${restoredHarvest.harvestDate ?? restoredHarvest.harvest_date}`);

  const second = await call('GET', '/backup/download', { token, raw: true });
  const secondArchive = JSON.parse(second.toString('utf8'));
  const harvestsSecond = secondArchive.rawTables?.['plugin_agriculture.cycle_harvests_all'] ?? [];
  const paidSecond = harvestsSecond.filter((row) => row.labor_payment_journal_id || row.equipment_payment_journal_id);
  record('harvests after the restore', `${harvestsSecond.length}, carrying a payment journal: ${paidSecond.length}`);
  assert.equal(paidSecond.length, harvestsSecond.length, 'the payment journals did not survive the restore');

  const summary = {
    path: outPath,
    bytes: file.length,
    sha256: digest,
    cycles: cyclesAfter,
    harvests: harvestsAfter,
    animals: animalsAfter,
    milkings: milkingsAfter,
    seedsAccount: `${seeds.code}`,
    cashAccount: `${cash.code}`,
    box: `${boundBox.code ?? boundBox.id}`,
  };
  console.log(lines.join('\n'));
  console.log(`DEMO_FILE_PASS ${JSON.stringify(summary)}`);
}

main().catch((error) => {
  console.log(lines.join('\n'));
  console.error(`DEMO_FILE_FAIL ${error?.message ?? error}`);
  process.exit(1);
});
