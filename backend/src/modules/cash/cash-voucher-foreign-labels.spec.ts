import { InvoiceStatus } from '@prisma/client';
import { CashVouchersService } from './cash-vouchers.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
/// Synthetic data only. The save-time check of a foreign-currency settlement names the
/// kind of invoice it refused: a payment refusal must not say "Sales invoice".
function build(): any {
  const service: any = Object.create(CashVouchersService.prototype);
  service.prisma = {
    purchaseInvoice: { findFirst: jest.fn().mockResolvedValue({ id: 'p1', invoiceNumber: 'PI-T1', supplierId: 's1', status: InvoiceStatus.DRAFT }) },
    salesInvoice: { findFirst: jest.fn().mockResolvedValue({ id: 'i1', invoiceNumber: 'SI-T1', customerId: 'c1', status: InvoiceStatus.DRAFT }) },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  return service;
}

describe('foreign settlement refusal wording', () => {
  it('names a purchase invoice when a payment names an unposted purchase invoice', async () => {
    const service = build();
    await expect(
      service.validateForeignSettlement('co', 'USD', { customerId: null, supplierId: 's1' }, [{ purchaseInvoiceId: 'p1', amount: '1' }]),
    ).rejects.toMatchObject({ response: { code: 'VOUCHER_INVOICE_NOT_POSTED', message: expect.stringContaining('Purchase invoice PI-T1') } });
  });

  it('names a sales invoice when a receipt names an unposted sales invoice', async () => {
    const service = build();
    await expect(
      service.validateForeignSettlement('co', 'USD', { customerId: 'c1', supplierId: null }, [{ salesInvoiceId: 'i1', amount: '1' }]),
    ).rejects.toMatchObject({ response: { code: 'VOUCHER_INVOICE_NOT_POSTED', message: expect.stringContaining('Sales invoice SI-T1') } });
  });

  it('names a purchase invoice when it is not in the voucher currency', async () => {
    const service = build();
    service.prisma.purchaseInvoice.findFirst.mockResolvedValue({ id: 'p1', invoiceNumber: 'PI-T1', supplierId: 's1', status: InvoiceStatus.POSTED });
    await expect(
      service.validateForeignSettlement('co', 'USD', { customerId: null, supplierId: 's1' }, [{ purchaseInvoiceId: 'p1', amount: '1' }]),
    ).rejects.toMatchObject({ response: { code: 'VOUCHER_INVOICE_CURRENCY', message: expect.stringContaining('Purchase invoice PI-T1') } });
  });
});
