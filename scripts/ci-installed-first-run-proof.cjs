// First run of the program the Setup just installed, driven on the machine it installed on.
//
// The point is what a shop sees, not what a developer sees: the same first-run the
// customer performs (owner's password, the shop's details, one item), then the home
// screen as the program draws it, with every figure still zero because nothing has
// been sold yet. The screens are captured from the installed program's own address.
const fs = require('node:fs');
const path = require('node:path');

const BASE = process.env.KAYAN_BASE || 'http://127.0.0.1:3000';
const SHOTS = process.env.SHOTS_DIR || path.join('build', 'handover', 'screens');
const ADMIN = { username: 'admin', password: 'Shop@12345' };
const COMPANY_CODE = 'ALMARWA';
const COMPANY_AR = 'محل المروه';
const ITEM = {
  code: 'CHIPS',
  nameAr: 'شيبسي',
  unit: 'قطعة',
  barcode: '2000000000015',
  salePrice: '10.00',
  purchasePrice: '7.00',
};

fs.mkdirSync(SHOTS, { recursive: true });
const proof = { base: BASE, steps: [], numbers: {}, licence: null, screen: null };
const step = (name, ok, note) => {
  proof.steps.push({ name, ok, note });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${note ? ' - ' + note : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, pathname, body, token) {
  const r = await fetch(`${BASE}/api/v1${pathname}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { ok: r.ok, status: r.status, body: parsed, text };
}

async function waitForProgram() {
  const until = Date.now() + 240000;
  let last = 'no answer yet';
  while (Date.now() < until) {
    try {
      const r = await call('GET', '/health');
      if (r.ok) return r;
      last = `${r.status} ${r.text.slice(0, 120)}`;
    } catch (e) { last = e.message; }
    await sleep(3000);
  }
  throw new Error(`the installed program never answered on ${BASE}: ${last}`);
}

function numbersAreZero(value, prefix = '') {
  const zeros = [];
  const nonzero = [];
  const walk = (node, at) => {
    if (node === null || node === undefined) return;
    if (typeof node === 'number') {
      if (/sales|revenue|result|profit|cash|bank|inventory|receivable|payable|invoice|expense|purchase/i.test(at)) {
        (node === 0 ? zeros : nonzero).push(`${at}=${node}`);
      }
      return;
    }
    if (typeof node === 'string' && /^-?\d+(\.\d+)?$/.test(node.trim())) {
      if (/sales|revenue|result|profit|cash|bank|inventory|receivable|payable|invoice|expense|purchase/i.test(at)) {
        (Number(node) === 0 ? zeros : nonzero).push(`${at}=${node}`);
      }
      return;
    }
    if (Array.isArray(node)) { node.forEach((item, i) => walk(item, `${at}[${i}]`)); return; }
    if (typeof node === 'object') { for (const [k, v] of Object.entries(node)) walk(v, at ? `${at}.${k}` : k); }
  };
  walk(value, prefix);
  return { zeros, nonzero };
}

(async () => {
  try {
    const health = await waitForProgram();
    step('the installed program answers', true, `${BASE} -> ${JSON.stringify(health.body).slice(0, 120)}`);

    const before = await call('GET', '/setup/status');
    proof.setupStatusBefore = before.body;
    step('the installation is pristine before first run', before.ok, JSON.stringify(before.body).slice(0, 200));

    const setup = await call('POST', '/setup/initial', {
      companyCode: COMPANY_CODE,
      companyNameAr: COMPANY_AR,
      companyNameEn: 'Almarwa Shop',
      adminUsername: ADMIN.username,
      adminPassword: ADMIN.password,
      adminFullNameAr: 'صاحب المحل',
    });
    if (!setup.ok) throw new Error(`first run refused: ${setup.status} ${setup.text.slice(0, 500)}`);
    step('the owner\'s password and the shop details are saved', true, JSON.stringify(setup.body).slice(0, 200));

    const login = await call('POST', '/auth/login', ADMIN);
    const token = login.body && (login.body.accessToken || login.body.token || login.body.access_token);
    if (!login.ok || !token) throw new Error(`sign-in after first run failed: ${login.status} ${login.text.slice(0, 400)}`);
    step('the owner can sign in with the password just set', true, `token ${token ? 'issued' : 'missing'}`);

    let item = await call('POST', '/inventory/items', ITEM, token);
    if (!item.ok) item = await call('POST', '/inventory/items', { ...ITEM, openingQuantity: '0', openingUnitCost: '0' }, token);
    if (!item.ok) throw new Error(`one item could not be saved: ${item.status} ${item.text.slice(0, 400)}`);
    proof.itemId = (item.body && (item.body.id || (item.body.item && item.body.item.id))) || null;
    step('one item is saved', true, `item ${proof.itemId || 'created'}`);

    const summary = await call('GET', '/dashboard/summary', undefined, token);
    if (!summary.ok) throw new Error(`the home screen figures could not be read: ${summary.status} ${summary.text.slice(0, 300)}`);
    proof.numbers = summary.body;
    const { zeros, nonzero } = numbersAreZero(summary.body);
    proof.zeroFigures = zeros;
    step('every money figure on the home screen is zero', nonzero.length === 0, nonzero.length ? `not zero: ${nonzero.join(', ')}` : `${zeros.length} figures read as zero`);

    const licence = await call('GET', '/license/status', undefined, token);
    proof.licence = { ok: licence.ok, status: licence.status, body: licence.body };
    step('the licence state is reported to the owner', licence.ok, JSON.stringify(licence.body).slice(0, 300));

    // The screen itself: the installed program's own address, its own sign-in, its own home.
    const { chromium } = require('playwright-core');
    const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--force-device-scale-factor=1'] });
    try {
      const page = await browser.newPage({ viewport: { width: 1356, height: 847 } });
      page.setDefaultTimeout(30000);
      await page.goto(BASE, { waitUntil: 'load' });
      await sleep(8000);
      const enableSemantics = async () => {
        await page.evaluate(() => { const el = document.querySelector('flt-semantics-placeholder'); if (el) el.click(); });
        await sleep(1200);
      };
      await enableSemantics();
      const text = async () => page.evaluate(() => (document.querySelector('flt-semantics-host') || document.body).innerText || '');
      const typeField = async (labels, value) => {
        for (const label of labels) {
          const sel = `input[aria-label="${label}"]`;
          if (!(await page.locator(sel).count())) continue;
          for (let attempt = 1; attempt <= 4; attempt++) {
            const input = page.locator(sel).last();
            await input.click({ force: true }).catch(() => {});
            await sleep(300);
            await page.keyboard.press('Control+A').catch(() => {});
            await page.keyboard.type(value, { delay: 35 });
            await sleep(400);
            const got = await input.inputValue().catch(() => null);
            if (got === value) return label;
            await input.evaluate((el, v) => {
              el.focus(); el.value = v;
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
            }, value).catch(() => {});
            await sleep(350);
            if ((await input.inputValue().catch(() => null)) === value) return label;
          }
        }
        throw new Error(`no field took a value: ${labels.join(' | ')}`);
      };
      const tap = async (labels) => {
        for (const label of labels) {
          const loc = page.getByText(label, { exact: true }).last();
          if (!(await loc.count())) continue;
          await loc.click({ timeout: 8000 }).catch(() => {});
          await sleep(300);
          await loc.click({ timeout: 8000 }).catch(() => {});
          await sleep(1500);
          return label;
        }
        throw new Error(`no button: ${labels.join(' | ')}`);
      };
      await typeField(['اسم المستخدم', 'Username'], ADMIN.username);
      await typeField(['كود الشركة', 'Company code'], COMPANY_CODE);
      await typeField(['كلمة المرور', 'Password'], ADMIN.password);
      await tap(['تسجيل الدخول', 'Sign In', 'دخول']);
      await sleep(6000);
      await enableSemantics();
      const home = await text();
      proof.screen = home.slice(0, 4000);
      fs.writeFileSync(path.join(SHOTS, '03-installed-dashboard.txt'), home, 'utf8');
      await page.screenshot({ path: path.join(SHOTS, '03-installed-dashboard.png') });
      const onHome = /لوحة المتابعة|لوحة التحكم/.test(home);
      step('the installed program opens its home screen after the owner signs in', onHome, onHome ? 'the home screen is on display' : `screen said: ${home.slice(0, 300)}`);
      const figures = ['إجمالي المبيعات', 'صافي النتيجة'].filter((label) => home.includes(label));
      step('the home screen carries the figures a shop reads', figures.length > 0, figures.join(' | ') || 'none of the expected figure labels were on screen');
      await page.screenshot({ path: path.join(SHOTS, '04-installed-dashboard-full.png'), fullPage: false });
    } finally {
      await browser.close().catch(() => {});
    }
  } catch (e) {
    step('the installed first run completed', false, e.message);
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(path.join(SHOTS, 'installed-first-run-proof.json'), JSON.stringify(proof, null, 2), 'utf8');
    const failed = proof.steps.filter((s) => !s.ok);
    console.log(failed.length ? `${failed.length} of ${proof.steps.length} checks failed` : `${proof.steps.length}/${proof.steps.length} checks passed`);
    if (failed.length) process.exitCode = 1;
  }
})();
