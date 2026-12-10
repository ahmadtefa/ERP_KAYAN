import { InvoiceDocumentType, Prisma } from '@prisma/client';

/// What a document earned before overheads.
///
/// One definition for every screen that shows it: net revenue **before tax**
/// less the cost of the goods. Net revenue before tax is `totalAmount −
/// taxAmount`, which is the subtotal after every discount, so a discounted
/// invoice cannot show a profit it never made.
///
/// A credit note takes a sale back: its revenue and its cost both leave, so
/// its contribution to the period's profit is negative. Reading it through
/// this sign is what keeps the sales report, the invoice screens and the
/// profit and loss statement on the same number.
export interface ProfitFigures {
  taxAmount: Prisma.Decimal | string | number;
  totalAmount: Prisma.Decimal | string | number;
  costOfGoods: Prisma.Decimal | string | number;
  /// `CREDIT_NOTE` (and `DEBIT_NOTE` on the purchase side) subtract.
  documentType?: string | null;
}

const dec = (value: Prisma.Decimal | string | number): Prisma.Decimal =>
  value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value);

/// Revenue before tax, after every discount.
export function netRevenueBeforeTax(
  doc: Pick<ProfitFigures, 'taxAmount' | 'totalAmount'>,
): Prisma.Decimal {
  return dec(doc.totalAmount).minus(dec(doc.taxAmount));
}

/// Net revenue before tax less cost, negative for a return document.
export function grossProfit(doc: ProfitFigures): Prisma.Decimal {
  const profit = netRevenueBeforeTax(doc).minus(dec(doc.costOfGoods));
  const returns =
    doc.documentType === InvoiceDocumentType.CREDIT_NOTE ||
    doc.documentType === InvoiceDocumentType.DEBIT_NOTE;
  return returns ? profit.negated() : profit;
}
