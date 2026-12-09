/**
 * «فاتورة توريد وتركيب» as the page that prints.
 *
 * The page is the document itself, nothing else: a browser page rather than a
 * file, so it prints from the ordinary print dialogue. In lump mode the items
 * carry a quantity and a unit and no money at all, the money is one line for
 * the whole station, and the tax is taken once on that line and not on the
 * items; in itemized mode each line carries its own price and rate, unless the
 * invoice asks for the item prices to stay off the customer's copy.
 */

export interface PrintInvoice {
  invoiceNumber: string;
  invoiceDate: string;
  contractCode: string;
  titleAr: string;
  customerName: string | null;
  pricingMode: string;
  /// Whether the customer's copy prints a price on each item.
  showItemPrices: boolean;
  lumpAmount: string;
  lumpTaxRate: number;
  discountType: string | null;
  discountPercent: number;
  discountAmount: string;
  subTotal: string;
  taxAmount: string;
  totalAmount: string;
  status: string;
  /// The invoice's own note. It prints under the totals, the way the owner
  /// writes it, and only when there is one.
  notes: string | null;
  lines: {
    lineNumber: number;
    description: string | null;
    itemName: string | null;
    quantity: string;
    unitName: string | null;
    unitPrice: string;
    lineTotal: string;
  }[];
}

const escapeHtml = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const qty = (value: string): string => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return escapeHtml(value);
  return parsed.toFixed(2).replace(/\.00$/, '');
};

export function contractingInvoiceHtml(invoice: PrintInvoice, lang: 'ar' | 'en', auto: boolean): string {
  const ar = lang === 'ar';
  const t = {
    title: ar ? 'فاتورة توريد وتركيب' : 'Supply and installation invoice',
    number: ar ? 'رقم الفاتورة' : 'Invoice number',
    date: ar ? 'التاريخ' : 'Date',
    contract: ar ? 'العقد' : 'Contract',
    customer: ar ? 'العميل' : 'Customer',
    item: ar ? 'البند' : 'Item',
    quantity: ar ? 'الكمية' : 'Quantity',
    unit: ar ? 'الوحدة' : 'Unit',
    price: ar ? 'السعر' : 'Price',
    lineTotal: ar ? 'الإجمالي' : 'Total',
    lumpTotal: ar ? 'إجمالي أعمال التوريد والتركيب' : 'Total supply and installation work',
    subTotal: ar ? 'الإجمالي قبل الضريبة' : 'Subtotal',
    discount: ar ? 'الخصم' : 'Discount',
    tax: ar ? 'ضريبة القيمة المضافة' : 'VAT',
    total: ar ? 'الإجمالي' : 'Total',
    signature: ar ? 'توقيع المستلم' : 'Received by',
    draft: ar ? 'مسودة - لم تُرحّل' : 'Draft - not posted',
    notes: ar ? 'ملاحظات' : 'Notes',
  };

  const itemized = invoice.pricingMode === 'ITEMIZED';
  // Money on the paper is the invoice's own choice: an itemized invoice can
  // still print its items with a quantity and a unit and no price, and then the
  // customer sees the total without a price per line.
  const showMoney = itemized && invoice.showItemPrices === true;
  const rows = invoice.lines
    .map((line) => {
      const name = line.description ?? line.itemName ?? '';
      const money = showMoney
        ? `<td class="num">${escapeHtml(line.unitPrice)}</td><td class="num">${escapeHtml(line.lineTotal)}</td>`
        : '';
      return `<tr>
        <td class="num">${line.lineNumber}</td>
        <td>${escapeHtml(name)}</td>
        <td class="num">${qty(line.quantity)}</td>
        <td>${escapeHtml(line.unitName ?? '')}</td>
        ${money}
      </tr>`;
    })
    .join('\n');

  const head = showMoney
    ? `<th>${t.item}</th><th>${t.quantity}</th><th>${t.unit}</th><th>${t.price}</th><th>${t.lineTotal}</th>`
    : `<th>${t.item}</th><th>${t.quantity}</th><th>${t.unit}</th>`;
  const firstHead = `<th>#</th>`;

  const discountLine = invoice.discountType
    ? `<tr><td>${t.discount}${invoice.discountType === 'PERCENT' ? ` (${invoice.discountPercent}%)` : ''}</td><td class="num">${escapeHtml(invoice.discountAmount)}</td></tr>`
    : '';
  const taxRate = invoice.lumpTaxRate ? ` (${invoice.lumpTaxRate}%)` : '';

  const totals = itemized
    ? `<tr><td>${t.subTotal}</td><td class="num">${escapeHtml(invoice.subTotal)}</td></tr>
       ${discountLine}
       <tr><td>${t.tax}${taxRate}</td><td class="num">${escapeHtml(invoice.taxAmount)}</td></tr>
       <tr class="grand"><td>${t.total}</td><td class="num">${escapeHtml(invoice.totalAmount)}</td></tr>`
    : `<tr class="grand"><td>${t.lumpTotal}</td><td class="num">${escapeHtml(invoice.subTotal)}</td></tr>
       ${discountLine}
       <tr><td>${t.tax}${taxRate}</td><td class="num">${escapeHtml(invoice.taxAmount)}</td></tr>
       <tr class="grand"><td>${t.total}</td><td class="num">${escapeHtml(invoice.totalAmount)}</td></tr>`;

  const note = (invoice.notes ?? '').trim();
  const notesBlock = note ? `<div class="notes"><h2>${t.notes}</h2><p>${escapeHtml(note)}</p></div>` : '';

  return `<!doctype html>
<html lang="${ar ? 'ar' : 'en'}" dir="${ar ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(invoice.invoiceNumber)}</title>
<style>
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; }
  body { font-family: "Cairo", "Segoe UI", "Tahoma", Arial, sans-serif; color: #111; margin: 0; font-size: 12pt; }
  h1 { font-size: 18pt; margin: 0 0 4mm; }
  .meta { display: flex; flex-wrap: wrap; gap: 6mm; margin-bottom: 6mm; font-size: 11pt; }
  .meta div span { color: #555; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #bbb; padding: 2mm 2.5mm; text-align: start; vertical-align: top; }
  th { background: #f0f0f0; font-weight: 600; }
  td.num, th.num { text-align: end; white-space: nowrap; }
  .totals { width: 70mm; margin-inline-start: auto; margin-top: 4mm; }
  .totals td { border: none; padding: 1.5mm 2mm; }
  .totals .grand td { font-weight: 700; border-top: 1px solid #999; }
  .draft { margin-top: 6mm; color: #a00; font-weight: 700; }
  .notes { margin-top: 6mm; }
  .notes h2 { font-size: 12pt; margin: 0 0 1.5mm; }
  .notes p { margin: 0; white-space: pre-wrap; }
  .sign { margin-top: 14mm; display: flex; justify-content: space-between; font-size: 11pt; }
  .sign div { border-top: 1px solid #777; padding-top: 2mm; width: 60mm; }
  @media print { .no-print { display: none; } }
</style>
</head>
<body${auto ? ' onload="window.print()"' : ''}>
  <h1>${t.title}</h1>
  <div class="meta">
    <div><span>${t.number}:</span> ${escapeHtml(invoice.invoiceNumber)}</div>
    <div><span>${t.date}:</span> ${escapeHtml(invoice.invoiceDate)}</div>
    <div><span>${t.contract}:</span> ${escapeHtml(invoice.contractCode)} - ${escapeHtml(invoice.titleAr)}</div>
    <div><span>${t.customer}:</span> ${escapeHtml(invoice.customerName ?? '')}</div>
  </div>
  <table>
    <thead><tr>${firstHead}${head}</tr></thead>
    <tbody>
${rows}
    </tbody>
  </table>
  <table class="totals">
    <tbody>
      ${totals}
    </tbody>
  </table>
  ${invoice.status === 'DRAFT' ? `<div class="draft">${t.draft}</div>` : ''}
  ${notesBlock}
  <div class="sign"><div>${t.signature}</div><div></div></div>
</body>
</html>`;
}
