import { createHash } from 'crypto';

/// The invoice, as an XML file the Egyptian Tax Authority's own format expects.
///
/// This is the file, not the connection. Registering a company with the
/// authority, holding its signing keys and sending documents to it are steps
/// nobody can take on the shop's behalf, so this builds the document and stops
/// there: the file can be saved, printed, kept with the invoice and handed over
/// when the company is registered. Nothing here needs credentials and nothing
/// here talks to the authority.
///
/// The shape follows the published UBL 2.1 profile the authority accepts: the
/// document type code, the seller and buyer parties with their tax registration
/// numbers, one tax subtotal per rate, the monetary totals, and one line per
/// sold row. A reader can tell an invoice from a credit note by the root
/// element and the type code, which is why both are built here rather than only
/// the invoice.

/// The two documents the authority knows for a sale: the invoice, and the
/// credit note a return is reported as.
export type EtaDocumentKind = 'invoice' | 'credit-note';

export interface EtaParty {
  /// The registered name, exactly as the tax registration carries it.
  name: string;
  /// The tax registration number. The seller's is required: a document
  /// without it is not one the authority can accept, so the caller refuses
  /// rather than producing a file that looks finished and is not.
  taxId: string | null;
  /// Free-form street address, as the company or customer profile holds it.
  address?: string | null;
  /// The governorate or city name. The authority splits the address into
  /// parts; when the profile only holds one free-form line, it is written as
  /// the street and the country is fixed to EG.
  city?: string | null;
  phone?: string | null;
}

export interface EtaInvoiceLine {
  lineNumber: number;
  description: string;
  /// The item code as the shop knows it. Printed as the seller's item
  /// identification, which is what the buyer matches against their own records.
  itemCode?: string | null;
  quantity: string;
  unitName?: string | null;
  unitPrice: string;
  /// The line's value before tax, after every discount.
  lineNet: string;
  taxRate: string;
  taxAmount: string;
}

export interface EtaInvoiceSource {
  kind: EtaDocumentKind;
  invoiceNumber: string;
  /// Stable identity of the document. The same invoice exported twice must
  /// carry the same UUID: the authority treats a resent document with a new
  /// identity as a second document.
  documentId: string;
  issueDate: string;
  issueTime: string;
  currency: string;
  seller: EtaParty;
  buyer: EtaParty;
  /// Why the document exists, when it is a credit note: the invoice it gives
  /// back.
  originalInvoiceNumber?: string | null;
  lines: EtaInvoiceLine[];
  totals: {
    /// Sum of the lines before tax.
    taxExclusive: string;
    /// The whole tax on the document.
    taxAmount: string;
    /// What the buyer pays.
    taxInclusive: string;
  };
}

/// One tax subtotal per rate. The authority wants the tax grouped by rate, not
/// only the total, so a document that mixes 14% and 5% lines still reports each
/// rate's own share.
interface TaxGroup {
  rate: string;
  taxable: number;
  tax: number;
}

const NS_UBL = 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2';
const NS_UBL_CREDIT = 'urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2';
const NS_CAC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2';
const NS_CBC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2';

/// The internal code the authority uses for a sale, in its own numbering:
/// the invoice and the credit note that gives it back.
const TYPE_CODE: Record<EtaDocumentKind, string> = {
  invoice: 'I',
  'credit-note': 'C',
};

/// The invoice type flags. `0100000` is the ordinary invoice the authority
/// issues for a sale, and the same flags are used for a credit note because the
/// root element and the type code already say which document it is.
const TYPE_FLAGS = '0100000';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function tag(name: string, value: string | null | undefined, attributes = ''): string {
  if (value === null || value === undefined || value === '') return '';
  return `<${name}${attributes ? ` ${attributes}` : ''}>${escapeXml(value)}</${name}>`;
}

/// Money the way the authority reads it: two decimals, no thousands separators.
/// The ledger keeps four, and a tax split out of a tax-inclusive price can land
/// on a fraction of a piaster, so the rounding is done once here and the same
/// number is printed in every place it appears.
function money(value: string | number): string {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) return '0.00';
  return (Math.round(number * 100) / 100).toFixed(2);
}

/// A tax rate as the authority's own examples write it: 14, not 14.00.
function percent(value: string | number): string {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) return '0';
  return String(Number(number.toFixed(4)));
}

/// A quantity with up to four decimals, without trailing zeros: "3" and
/// "1.5" are what a person reads, not "3.0000".
function quantity(value: string): string {
  const number = Number(value);
  if (!Number.isFinite(number)) return '0';
  return String(Number(number.toFixed(4)));
}

/// A UUID that depends only on the document's own identity, so the same invoice
/// exported twice carries the same one. Version 5 (name-based, SHA-1) is what
/// that shape is for; the namespace is fixed in this file and never changes,
/// because changing it would give every already-exported invoice a new identity.
const UUID_NAMESPACE = Buffer.from('6f1b6f9e2f5b4a1d8f0c2d3e4a5b6c7d', 'hex');

export function etaDocumentUuid(documentId: string): string {
  const hash = createHash('sha1').update(UUID_NAMESPACE).update(documentId, 'utf8').digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/// The UN/ECE unit codes the authority accepts, for the units a shop here uses.
/// An unknown unit falls back to EA (each), which is what an unbarcoded row is
/// counted in; the line still carries the shop's own unit name in its text.
const UNIT_CODES: Record<string, string> = {
  '': 'EA',
  'حبة': 'EA',
  'قطعة': 'EA',
  'عدد': 'EA',
  'كرتونة': 'CT',
  'كرتون': 'CT',
  'علبة': 'BX',
  'كيلو': 'KGM',
  'كجم': 'KGM',
  'كيلوجرام': 'KGM',
  'طن': 'TNE',
  'لتر': 'LTR',
  'متر': 'MTR',
  'متر مربع': 'MTK',
  'متر مكعب': 'MTK',
  'شيكارة': 'BG',
  'كيس': 'BG',
  'باكو': 'BG',
  'لفة': 'RO',
  'ساعة': 'HUR',
  'يوم': 'DAY',
  'خدمة': 'EA',
  ea: 'EA',
  pcs: 'EA',
  pc: 'EA',
  ct: 'CT',
  box: 'BX',
  kg: 'KGM',
  ton: 'TNE',
  l: 'LTR',
  ltr: 'LTR',
  m: 'MTR',
};

export function etaUnitCode(unitName: string | null | undefined): string {
  const key = (unitName ?? '').trim();
  if (key === '') return 'EA';
  return UNIT_CODES[key] ?? UNIT_CODES[key.toLowerCase()] ?? 'EA';
}

function taxGroups(lines: EtaInvoiceLine[]): TaxGroup[] {
  const groups = new Map<string, TaxGroup>();
  for (const line of lines) {
    const rate = Number(line.taxRate) || 0;
    const key = money(rate);
    const group = groups.get(key) ?? { rate: key, taxable: 0, tax: 0 };
    group.taxable += Number(line.lineNet) || 0;
    group.tax += Number(line.taxAmount) || 0;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => Number(b.rate) - Number(a.rate));
}

/// The seller's tax registration number is what makes the document acceptable,
/// so a profile without one is a refusal with a sentence a person can act on,
/// not an empty element in a file that would be rejected later.
export class EtaSellerTaxIdMissing extends Error {
  constructor() {
    super(
      'This company has no tax registration number, so an electronic invoice file cannot be built. ' +
        'Fill in the tax registration number in the company profile, then export the invoice again.',
    );
    this.name = 'EtaSellerTaxIdMissing';
  }
}

function party(role: 'seller' | 'buyer', who: EtaParty): string {
  const wrapper = role === 'seller' ? 'AccountingSupplierParty' : 'AccountingCustomerParty';
  const taxId = (who.taxId ?? '').trim();
  const address = [
    tag('cbc:StreetName', (who.address ?? '').trim() || null),
    tag('cbc:CityName', (who.city ?? '').trim() || null),
    `<cbc:Country>${tag('cbc:IdentificationCode', 'EG')}</cbc:Country>`,
  ].join('');
  return [
    `<cac:${wrapper}><cac:Party>`,
    taxId ? `<cac:PartyIdentification>${tag('cbc:ID', taxId, 'schemeID="TXID"')}</cac:PartyIdentification>` : '',
    address ? `<cac:PostalAddress>${address}</cac:PostalAddress>` : '',
    taxId
      ? `<cac:PartyTaxScheme>${tag('cbc:CompanyID', taxId)}<cac:TaxScheme>${tag('cbc:ID', 'VAT')}</cac:TaxScheme></cac:PartyTaxScheme>`
      : '',
    `<cac:PartyLegalEntity>${tag('cbc:RegistrationName', who.name)}</cac:PartyLegalEntity>`,
    `</cac:Party></cac:${wrapper}>`,
  ].join('');
}

function lineXml(kind: EtaDocumentKind, line: EtaInvoiceLine): string {
  const quantityElement = kind === 'credit-note' ? 'cbc:CreditedQuantity' : 'cbc:InvoicedQuantity';
  const lineElement = kind === 'credit-note' ? 'cac:CreditNoteLine' : 'cac:InvoiceLine';
  const rate = money(Number(line.taxRate) || 0);
  const item = [
    '<cac:Item>',
    tag('cbc:Name', line.description),
    line.itemCode ? `<cac:SellersItemIdentification>${tag('cbc:ID', line.itemCode)}</cac:SellersItemIdentification>` : '',
    '<cac:TaxCategory>',
    tag('cbc:ID', 'S', 'schemeID="UN/ECE 5305" schemeAgencyID="6"'),
    tag('cbc:Percent', percent(rate)),
    `<cac:TaxScheme>${tag('cbc:ID', 'VAT', 'schemeID="UN/ECE 5153" schemeAgencyID="6"')}</cac:TaxScheme>`,
    '</cac:TaxCategory>',
    '</cac:Item>',
  ].join('');
  return [
    `<${lineElement}>`,
    tag('cbc:ID', String(line.lineNumber)),
    tag(quantityElement, quantity(line.quantity), `unitCode="${etaUnitCode(line.unitName)}"`),
    tag('cbc:LineExtensionAmount', money(line.lineNet), 'currencyID="EGP"'),
    '<cac:TaxTotal>',
    tag('cbc:TaxAmount', money(line.taxAmount), 'currencyID="EGP"'),
    tag('cbc:RoundingAmount', money(Number(line.lineNet) + Number(line.taxAmount)), 'currencyID="EGP"'),
    '</cac:TaxTotal>',
    item,
    `<cac:Price>${tag('cbc:PriceAmount', money(line.unitPrice), 'currencyID="EGP"')}</cac:Price>`,
    `</${lineElement}>`,
  ].join('');
}

/// The whole document as text, ready to be written to a file with a .xml name.
///
/// Throws `EtaSellerTaxIdMissing` when the seller has no tax registration
/// number: every element below depends on it, and a document the authority
/// would reject is worse than a sentence that says what to fill in.
export function buildEtaInvoiceXml(source: EtaInvoiceSource): string {
  const sellerTaxId = (source.seller.taxId ?? '').trim();
  if (!sellerTaxId) throw new EtaSellerTaxIdMissing();

  const kind = source.kind;
  const root = kind === 'credit-note' ? 'CreditNote' : 'Invoice';
  const typeCodeElement = kind === 'credit-note' ? 'cbc:CreditNoteTypeCode' : 'cbc:InvoiceTypeCode';
  const groups = taxGroups(source.lines);
  const lines = source.lines.map((line) => lineXml(kind, line)).join('');

  const header = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<${root} xmlns="${kind === 'credit-note' ? NS_UBL_CREDIT : NS_UBL}" xmlns:cac="${NS_CAC}" xmlns:cbc="${NS_CBC}">`,
    tag('cbc:ProfileID', 'reporting:1.0'),
    tag('cbc:ID', source.invoiceNumber),
    tag('cbc:UUID', etaDocumentUuid(source.documentId)),
    tag('cbc:IssueDate', source.issueDate),
    tag('cbc:IssueTime', source.issueTime),
    tag(typeCodeElement, TYPE_CODE[kind], `name="${TYPE_FLAGS}"`),
    // A return has to say which invoice it gives back; without it the credit
    // note cannot be matched to the sale it cancels.
    kind === 'credit-note' && source.originalInvoiceNumber
      ? `<cac:BillingReference><cac:InvoiceDocumentReference>${tag('cbc:ID', source.originalInvoiceNumber)}</cac:InvoiceDocumentReference></cac:BillingReference>`
      : '',
    tag('cbc:DocumentCurrencyCode', source.currency || 'EGP'),
    tag('cbc:TaxCurrencyCode', source.currency || 'EGP'),
  ].join('');

  const parties = party('seller', source.seller) + party('buyer', source.buyer);

  const taxTotal = [
    '<cac:TaxTotal>',
    tag('cbc:TaxAmount', money(source.totals.taxAmount), `currencyID="${source.currency || 'EGP'}"`),
    ...groups.map((group) =>
      [
        '<cac:TaxSubtotal>',
        tag('cbc:TaxableAmount', money(group.taxable), `currencyID="${source.currency || 'EGP'}"`),
        tag('cbc:TaxAmount', money(group.tax), `currencyID="${source.currency || 'EGP'}"`),
        '<cac:TaxCategory>',
        tag('cbc:ID', 'S', 'schemeID="UN/ECE 5305" schemeAgencyID="6"'),
        tag('cbc:Percent', percent(group.rate)),
        `<cac:TaxScheme>${tag('cbc:ID', 'VAT', 'schemeID="UN/ECE 5153" schemeAgencyID="6"')}</cac:TaxScheme>`,
        '</cac:TaxCategory>',
        '</cac:TaxSubtotal>',
      ].join(''),
    ),
    '</cac:TaxTotal>',
  ].join('');

  const monetary = [
    '<cac:LegalMonetaryTotal>',
    tag('cbc:LineExtensionAmount', money(source.totals.taxExclusive), `currencyID="${source.currency || 'EGP'}"`),
    tag('cbc:TaxExclusiveAmount', money(source.totals.taxExclusive), `currencyID="${source.currency || 'EGP'}"`),
    tag('cbc:TaxInclusiveAmount', money(source.totals.taxInclusive), `currencyID="${source.currency || 'EGP'}"`),
    tag('cbc:PayableAmount', money(source.totals.taxInclusive), `currencyID="${source.currency || 'EGP'}"`),
    '</cac:LegalMonetaryTotal>',
  ].join('');

  return `${header}${parties}${taxTotal}${monetary}${lines}</${root}>`;
}

/// The name the file is saved under: the invoice number first, because that is
/// what a person looks for, and the document's own id only when the number
/// carries characters a file name cannot hold.
export function etaInvoiceFileName(invoiceNumber: string, documentId: string): string {
  const safe = (invoiceNumber || '').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '');
  return `eta-${safe || documentId}.xml`;
}
