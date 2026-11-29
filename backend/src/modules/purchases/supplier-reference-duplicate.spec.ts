import { PurchaseInvoicesService } from './purchase-invoices.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
/// Synthetic data only. The supplier's own invoice number is entered once per supplier.
describe('supplier invoice number is entered once per supplier', () => {
  const service: any = Object.create(PurchaseInvoicesService.prototype);
  const client = (found: unknown) => ({ purchaseInvoice: { findFirst: jest.fn(async (_args: any) => found) } });

  it('refuses a number already on another invoice of the same supplier', async () => {
    const c = client({ invoiceNumber: 'PI-000001' });
    await expect(service.assertSupplierReferenceFree(c, 'co', 's1', ' A-77 ', null)).rejects.toMatchObject({ response: { code: 'SUPPLIER_INVOICE_DUPLICATE' } });
    expect(c.purchaseInvoice.findFirst.mock.calls[0][0].where).toMatchObject({ companyId: 'co', supplierId: 's1', supplierReference: { equals: 'A-77', mode: 'insensitive' } });
  });

  it('leaves the invoice itself out when it is edited', async () => {
    const c = client(null);
    await service.assertSupplierReferenceFree(c, 'co', 's1', 'A-77', 'inv-1');
    expect(c.purchaseInvoice.findFirst.mock.calls[0][0].where.id).toEqual({ not: 'inv-1' });
  });

  it('does nothing without a number', async () => {
    const c = client({ invoiceNumber: 'PI-000001' });
    await service.assertSupplierReferenceFree(c, 'co', 's1', '  ', null);
    await service.assertSupplierReferenceFree(c, 'co', 's1', undefined, null);
    expect(c.purchaseInvoice.findFirst).not.toHaveBeenCalled();
  });
});
