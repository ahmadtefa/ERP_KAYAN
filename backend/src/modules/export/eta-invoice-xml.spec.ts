import {
  buildEtaInvoiceXml,
  EtaInvoiceSource,
  EtaSellerTaxIdMissing,
  etaDocumentUuid,
  etaInvoiceFileName,
  etaUnitCode,
} from './eta-invoice-xml';

/// A sale of two rows at the same rate and one at another, which is the shape
/// that catches a tax total that only sums the first rate.
function source(overrides: Partial<EtaInvoiceSource> = {}): EtaInvoiceSource {
  return {
    kind: 'invoice',
    invoiceNumber: 'INV-2026-0007',
    documentId: '9c1f0f6e-1111-4a2b-8c3d-000000000001',
    issueDate: '2026-12-24',
    issueTime: '10:15:00',
    currency: 'EGP',
    seller: { name: 'شركة كيان للتجارة', taxId: '123-456-789', address: '١٢ شارع الجمهورية', city: 'المنيا' },
    buyer: { name: 'مؤسسة النور', taxId: '987-654-321', address: 'شارع بورسعيد', city: 'ملوي' },
    lines: [
      { lineNumber: 1, description: 'أسمنت', itemCode: 'CEM-01', quantity: '10', unitName: 'شيكارة', unitPrice: '100', lineNet: '1000', taxRate: '14', taxAmount: '140' },
      { lineNumber: 2, description: 'رمل', itemCode: 'SND-01', quantity: '2.5', unitName: 'متر مكعب', unitPrice: '200', lineNet: '500', taxRate: '14', taxAmount: '70' },
      { lineNumber: 3, description: 'نقل', itemCode: null, quantity: '1', unitName: 'خدمة', unitPrice: '100', lineNet: '100', taxRate: '5', taxAmount: '5' },
    ],
    totals: { taxExclusive: '1600', taxAmount: '215', taxInclusive: '1815' },
    ...overrides,
  };
}

describe('the electronic invoice file', () => {
  it('is one invoice document in the authority shape, with both parties registered', () => {
    const xml = buildEtaInvoiceXml(source());
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('urn:oasis:names:specification:ubl:schema:xsd:Invoice-2');
    expect(xml).toContain('<cbc:InvoiceTypeCode name="0100000">I</cbc:InvoiceTypeCode>');
    expect(xml).toContain('<cbc:ProfileID>reporting:1.0</cbc:ProfileID>');
    expect(xml).toContain('<cbc:ID>INV-2026-0007</cbc:ID>');
    // The seller's registration number appears as the party identification and
    // as the tax scheme's company id; the buyer's only as its own.
    expect(xml).toContain('<cbc:ID schemeID="TXID">123-456-789</cbc:ID>');
    expect(xml).toContain('<cbc:ID schemeID="TXID">987-654-321</cbc:ID>');
    expect(xml).toContain('<cbc:RegistrationName>شركة كيان للتجارة</cbc:RegistrationName>');
    expect(xml).toContain('<cbc:RegistrationName>مؤسسة النور</cbc:RegistrationName>');
    expect(xml.endsWith('</Invoice>')).toBe(true);
  });

  it('groups the tax by rate, so a second rate is not lost', () => {
    const xml = buildEtaInvoiceXml(source());
    // Two subtotals: 14% on 1500 with 210 tax, 5% on 100 with 5 tax.
    const subtotals = xml.split('<cac:TaxSubtotal>').slice(1);
    expect(subtotals).toHaveLength(2);
    expect(xml).toContain('<cbc:TaxableAmount currencyID="EGP">1500.00</cbc:TaxableAmount>');
    expect(xml).toContain('<cbc:TaxAmount currencyID="EGP">210.00</cbc:TaxAmount>');
    expect(xml).toContain('<cbc:TaxableAmount currencyID="EGP">100.00</cbc:TaxableAmount>');
    expect(xml).toContain('<cbc:TaxAmount currencyID="EGP">5.00</cbc:TaxAmount>');
    // The whole document's tax is the sum of the groups, not one of them.
    expect(xml).toContain('<cbc:TaxAmount currencyID="EGP">215.00</cbc:TaxAmount>');
  });

  it('prints the totals the buyer pays, in the two decimals the authority reads', () => {
    const xml = buildEtaInvoiceXml(source());
    expect(xml).toContain('<cbc:LineExtensionAmount currencyID="EGP">1600.00</cbc:LineExtensionAmount>');
    expect(xml).toContain('<cbc:TaxExclusiveAmount currencyID="EGP">1600.00</cbc:TaxExclusiveAmount>');
    expect(xml).toContain('<cbc:TaxInclusiveAmount currencyID="EGP">1815.00</cbc:TaxInclusiveAmount>');
    expect(xml).toContain('<cbc:PayableAmount currencyID="EGP">1815.00</cbc:PayableAmount>');
  });

  it('carries one line per sold row, with its own unit and its own tax', () => {
    const xml = buildEtaInvoiceXml(source());
    expect(xml.split('<cac:InvoiceLine>')).toHaveLength(4);
    expect(xml).toContain('<cbc:InvoicedQuantity unitCode="BG">10</cbc:InvoicedQuantity>');
    expect(xml).toContain('<cbc:InvoicedQuantity unitCode="MTK">2.5</cbc:InvoicedQuantity>');
    expect(xml).toContain('<cac:SellersItemIdentification><cbc:ID>CEM-01</cbc:ID></cac:SellersItemIdentification>');
    // The row with no item code simply has no seller identification.
    expect(xml).toContain('<cbc:Name>نقل</cbc:Name>');
    expect(xml).toContain('<cbc:PriceAmount currencyID="EGP">200.00</cbc:PriceAmount>');
  });

  it('gives the same invoice the same identity every time it is exported', () => {
    const first = etaDocumentUuid('9c1f0f6e-1111-4a2b-8c3d-000000000001');
    const second = etaDocumentUuid('9c1f0f6e-1111-4a2b-8c3d-000000000001');
    const other = etaDocumentUuid('9c1f0f6e-1111-4a2b-8c3d-000000000002');
    expect(first).toBe(second);
    expect(first).not.toBe(other);
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(buildEtaInvoiceXml(source())).toContain(`<cbc:UUID>${first}</cbc:UUID>`);
  });

  it('refuses to build a document for a company with no tax registration number', () => {
    expect(() => buildEtaInvoiceXml(source({ seller: { name: 'كيان', taxId: null } }))).toThrow(EtaSellerTaxIdMissing);
    expect(() => buildEtaInvoiceXml(source({ seller: { name: 'كيان', taxId: '   ' } }))).toThrow(EtaSellerTaxIdMissing);
  });

  it('writes a buyer with no registration number as a plain party, not an empty one', () => {
    const xml = buildEtaInvoiceXml(source({ buyer: { name: 'عميل نقدي', taxId: null } }));
    expect(xml).toContain('<cbc:RegistrationName>عميل نقدي</cbc:RegistrationName>');
    expect(xml.split('schemeID="TXID"')).toHaveLength(2);
  });

  it('escapes the characters that would otherwise break the file', () => {
    const xml = buildEtaInvoiceXml(
      source({
        seller: { name: 'شركة "كيان" & شركاه <للتجارة>', taxId: '123' },
        lines: [
          { lineNumber: 1, description: 'ماسورة 2" <مجرى> & صمام', itemCode: 'P&1', quantity: '1', unitName: 'EA', unitPrice: '10', lineNet: '10', taxRate: '14', taxAmount: '1.4' },
        ],
        totals: { taxExclusive: '10', taxAmount: '1.4', taxInclusive: '11.4' },
      }),
    );
    expect(xml).toContain('شركة &quot;كيان&quot; &amp; شركاه &lt;للتجارة&gt;');
    expect(xml).toContain('ماسورة 2&quot; &lt;مجرى&gt; &amp; صمام');
    expect(xml).toContain('<cbc:ID>P&amp;1</cbc:ID>');
    // The file still closes as one well-formed element.
    expect(xml.endsWith('</Invoice>')).toBe(true);
  });

  it('reports a return as a credit note that names the invoice it gives back', () => {
    const xml = buildEtaInvoiceXml(source({ kind: 'credit-note', originalInvoiceNumber: 'INV-2026-0007' }));
    expect(xml).toContain('urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2');
    expect(xml).toContain('<cbc:CreditNoteTypeCode name="0100000">C</cbc:CreditNoteTypeCode>');
    expect(xml).toContain('<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>INV-2026-0007</cbc:ID></cac:InvoiceDocumentReference></cac:BillingReference>');
    expect(xml).toContain('<cac:CreditNoteLine>');
    expect(xml).toContain('<cbc:CreditedQuantity unitCode="BG">10</cbc:CreditedQuantity>');
    expect(xml.endsWith('</CreditNote>')).toBe(true);
  });

  it('rounds a fraction of a piaster once and prints the same number everywhere', () => {
    const xml = buildEtaInvoiceXml(
      source({
        lines: [
          { lineNumber: 1, description: 'بند', itemCode: 'X', quantity: '1', unitName: 'EA', unitPrice: '127.193', lineNet: '127.193', taxRate: '14', taxAmount: '17.807' },
        ],
        totals: { taxExclusive: '127.193', taxAmount: '17.807', taxInclusive: '145' },
      }),
    );
    expect(xml).toContain('<cbc:LineExtensionAmount currencyID="EGP">127.19</cbc:LineExtensionAmount>');
    expect(xml).toContain('<cbc:TaxAmount currencyID="EGP">17.81</cbc:TaxAmount>');
    expect(xml).toContain('<cbc:PayableAmount currencyID="EGP">145.00</cbc:PayableAmount>');
  });

  it('names the file after the invoice number', () => {
    expect(etaInvoiceFileName('INV-2026/0007', 'id-1')).toBe('eta-INV-2026-0007.xml');
    expect(etaInvoiceFileName('', 'id-1')).toBe('eta-id-1.xml');
    expect(etaInvoiceFileName('فاتورة ٧', 'id-1')).toBe('eta-فاتورة-٧.xml');
  });

  it('maps the units a shop here uses to the codes the authority accepts', () => {
    expect(etaUnitCode('كرتونة')).toBe('CT');
    expect(etaUnitCode('كيلو')).toBe('KGM');
    expect(etaUnitCode('')).toBe('EA');
    // An unknown unit is counted in pieces rather than left without a code.
    expect(etaUnitCode('باكيت كبير')).toBe('EA');
  });
});
