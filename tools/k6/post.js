// CONCURRENT POSTING test: many users create and POST sales invoices at the same time, all on the
// same few items and customers, so the ledger, the numbering and the stock locks are contended.
// Writes synthetic invoices (notes "k6 concurrent posting"). Use a TEST copy only.
// Env: VUS=20 DURATION=40s ITEMS_SHARED=3 (how many items every invoice draws from)
import { Trend, Counter } from 'k6/metrics';
import { sleep } from 'k6';
import { login, get, post, firstIds, expect2xx, standardThresholds } from './lib/common.js';

const postTime = new Trend('kayan_post_invoice_duration', true);
const posted = new Counter('kayan_invoices_posted');

export const options = {
  scenarios: {
    posting: { executor: 'constant-vus', vus: Number(__ENV.VUS || 20), duration: __ENV.DURATION || '40s' },
  },
  thresholds: { ...standardThresholds(Number(__ENV.P95_MS || 3000)), kayan_http_5xx: ['count==0'] },
};

export function setup() {
  const token = login();
  const customers = firstIds(get(token, '/parties/customers?page=1&pageSize=10', '/parties/customers'));
  const items = firstIds(get(token, '/inventory/items?page=1&pageSize=25', '/inventory/items'));
  if (!customers.length || !items.length) throw new Error('Run gen-data.mjs with SEED=1 first: no customers or items to invoice.');
  return { token, customers, items: items.slice(0, Number(__ENV.ITEMS_SHARED || 3)) };
}

export default function (data) {
  const today = new Date().toISOString().slice(0, 10);
  const lines = data.items.map((itemId) => ({ itemId, quantity: '1', unitPrice: '10' }));
  const created = post(data.token, '/sales/invoices', {
    invoiceDate: today,
    customerId: data.customers[(__VU + __ITER) % data.customers.length],
    notes: 'k6 concurrent posting',
    lines,
  }, '/sales/invoices');
  if (!expect2xx(created, 'invoice draft create')) return;
  const id = created.json('id');
  const res = post(data.token, `/sales/invoices/${id}/post`, {}, '/sales/invoices/:id/post');
  postTime.add(res.timings.duration);
  if (expect2xx(res, 'invoice post')) posted.add(1);
  sleep(0.2 + Math.random());
}
