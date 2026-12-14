// Imports a full item catalogue in one upload, over real HTTP, against the
// API the CI job has just started on a real PostgreSQL.
//
// The point is not that the importer can read a spreadsheet. It is that a
// catalogue of the size a real company has - hundreds of items - goes in in a
// single request, with no row refused and no size limit in the way. The
// headers are the ones the program's own template writes, and the numbers are
// printed so a failure says which row the server refused and why.
//
// Environment: BASE_URL, ADMIN_USERNAME, ADMIN_PASSWORD, ROWS (default 256).

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3000/api/v1';
const USERNAME = process.env.ADMIN_USERNAME || 'ci-admin';
const PASSWORD = process.env.ADMIN_PASSWORD;
const ROWS = Number(process.env.ROWS || 256);

if (!PASSWORD) {
  console.error('ADMIN_PASSWORD is required.');
  process.exit(1);
}

const login = await fetch(`${BASE}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
});
if (!login.ok) {
  console.error(`login failed: ${login.status} ${(await login.text()).slice(0, 300)}`);
  process.exit(1);
}
const token = (await login.json()).accessToken;
if (!token) {
  console.error('login returned no accessToken');
  process.exit(1);
}

// The template's own English headers, in the template's own order.
const headers = [
  'Code',
  'Name (English)',
  'Name (Arabic)',
  'Unit',
  'Sale price',
  'Purchase price',
  'Category code',
  'Barcode',
  'Reorder level',
];
const lines = [headers.join(',')];
const stamp = Date.now().toString().slice(-6);
for (let index = 0; index < ROWS; index += 1) {
  const n = String(index + 1).padStart(4, '0');
  lines.push(
    [
      `CI-${stamp}-${n}`,
      `CI item ${n}`,
      `صنف اختبار ${n}`,
      'قطعة',
      '10',
      '7',
      '',
      '',
      '5',
    ].join(','),
  );
}
const csv = `${lines.join('\n')}\n`;

const form = new FormData();
form.append('file', new Blob([csv], { type: 'text/csv' }), `kayan-items-${ROWS}.csv`);

const started = Date.now();
const upload = await fetch(`${BASE}/import/items?dryRun=false&mode=insert`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}` },
  body: form,
});
const elapsed = Date.now() - started;
const text = await upload.text();
if (!upload.ok) {
  console.error(`import refused: ${upload.status} ${text.slice(0, 800)}`);
  process.exit(1);
}

const report = JSON.parse(text);
const errors = Array.isArray(report.errors) ? report.errors : [];
const written = Number(report.created || 0) + Number(report.updated || 0);
console.log(
  `PROOF /import/items rows=${ROWS} http=${upload.status} ` +
    `created=${report.created} updated=${report.updated} skipped=${report.skipped} ` +
    `errors=${errors.length} totalRows=${report.totalRows} ms=${elapsed}`,
);
if (errors.length > 0) {
  for (const error of errors.slice(0, 40)) {
    console.error(`row ${error.row} ${error.column}: ${error.message}`);
  }
  console.error(`${errors.length} row(s) were refused; the file must import whole.`);
  process.exit(1);
}
if (written !== ROWS) {
  console.error(`Expected ${ROWS} rows to land, the server reported ${written}.`);
  process.exit(1);
}
console.log(`All ${ROWS} items imported in one request, no row refused.`);
