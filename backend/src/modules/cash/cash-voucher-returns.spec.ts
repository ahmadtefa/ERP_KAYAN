import { Prisma } from '@prisma/client';
import { CashVouchersService } from './cash-vouchers.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
const service: any = Object.create(CashVouchersService.prototype);

describe('vouchers and returns', () => {
  it('refuses to settle a return document with a voucher', () => {
    expect(() => service.assertSettlesInvoice({ invoiceNumber: 'CN-1', documentType: 'CREDIT_NOTE' }, 'Sales invoice')).toThrow(
      expect.objectContaining({ response: expect.objectContaining({ code: 'VOUCHER_NOT_AN_INVOICE', params: { number: 'CN-1' } }) }),
    );
    expect(() => service.assertSettlesInvoice({ invoiceNumber: 'DN-1', documentType: 'DEBIT_NOTE' }, 'Purchase invoice')).toThrow();
    expect(() => service.assertSettlesInvoice({ invoiceNumber: 'SI-1', documentType: 'INVOICE' }, 'Sales invoice')).not.toThrow();
  });

  it('adds up what posted returns took off each invoice', async () => {
    const client = { $queryRaw: jest.fn().mockResolvedValue([{ id: 'a', total: '250.0000' }, { id: 'b', total: '10.5000' }]) };
    const map: Map<string, Prisma.Decimal> = await service.returnedTotals(client, 'sales_invoices', 'CREDIT_NOTE', 'co', ['a', 'b', 'c']);
    expect(map.get('a')?.toFixed(4)).toBe('250.0000');
    expect(map.get('b')?.toFixed(4)).toBe('10.5000');
    expect(map.has('c')).toBe(false);
    expect((await service.returnedTotals(client, 'sales_invoices', 'CREDIT_NOTE', 'co', [])).size).toBe(0);
  });

  it('ignores unexpected rows from a mocked client', async () => {
    const client = { $queryRaw: jest.fn().mockResolvedValue([{ currency: 'SAR' }]) };
    expect((await service.returnedTotals(client, 'purchase_invoices', 'DEBIT_NOTE', 'co', ['x'])).size).toBe(0);
  });
});
