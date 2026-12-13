import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import type { PostingLine } from '../accounting/posting.service';

/// A «كاش» invoice settles in the entry that posts it.
///
/// The document names the box or bank the money went into (a sale) or came out
/// of (a purchase). Its journal entry then carries the settlement beside the
/// invoice itself: cash/bank debited and the customer credited, or the supplier
/// debited and the box credited, for the invoice total. The partner's account
/// closes in the same posting, so no receipt or payment voucher has to be
/// written afterwards - which is the whole point of the tick box: one entry
/// with four sides instead of two documents.
///
/// The tax line is untouched: an invoice that carries VAT still credits the VAT
/// account, and the settlement moves the total the customer was charged.

export interface CashSettlementAccount {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  /// The chart-of-accounts account the box posts to.
  accountId: string;
}

export interface CashChoice {
  /// What the form said: the «كاش» box.
  isCash?: boolean | null;
  /// The box the form named, when it did.
  cashAccountId?: string | null;
}

/// Which box (if any) this document settles into, resolved and checked before
/// the document is written.
///
/// `fallbackId` is the company's default cash account from its settings, which
/// is what makes the tick box a single click: the shop sets its box once and
/// the invoice form does not ask again.
export async function resolveInvoiceCashAccount(
  client: Pick<Prisma.TransactionClient, 'cashAccount'>,
  companyId: string,
  choice: CashChoice,
  fallbackId: string | null | undefined,
): Promise<CashSettlementAccount | null> {
  const wanted = choice.isCash === true || (choice.isCash === undefined && !!choice.cashAccountId);
  if (!wanted) return null;

  const named = (choice.cashAccountId ?? '').trim();
  const id = named.length > 0 ? named : (fallbackId ?? '').trim();
  if (id.length === 0) {
    // Nothing to fall back on: say exactly what to do, in both languages, the
    // way every other refusal in this program does.
    throw new BadRequestException({
      code: 'CASH_ACCOUNT_REQUIRED',
      message:
        'الفاتورة معلّمة «كاش» ومحددتش خزينة أو بنك. اختار الخزينة من جانب الخانة، أو حدد خزينة افتراضية مرة واحدة من الإعدادات. لم يُحفظ شيء. / ' +
        'This invoice is marked as cash but names no cash box or bank. Choose one beside the tick box, or set a default cash account once in the settings. Nothing was saved.',
      field: 'cashAccountId',
    });
  }

  const box = await client.cashAccount.findFirst({
    where: { id, companyId, deletedAt: null },
    select: { id: true, code: true, nameEn: true, nameAr: true, accountId: true, isActive: true },
  });
  if (!box) {
    throw new BadRequestException({
      code: 'CASH_ACCOUNT_NOT_FOUND',
      message:
        'الخزينة أو البنك المختار مش موجود في حسابات الشركة. اختار خزينة من القائمة ثم احفظ. لم يُحفظ شيء. / ' +
        'The chosen cash box or bank does not exist in this company. Pick one from the list, then save. Nothing was saved.',
      field: 'cashAccountId',
    });
  }
  if (!box.isActive) {
    throw new BadRequestException({
      code: 'CASH_ACCOUNT_INACTIVE',
      message: `الخزينة «${box.nameAr}» (${box.code}) موقوفة. فعّلها أو اختار غيرها ثم احفظ. لم يُحفظ شيء. / ` +
        `Cash account ${box.code} is inactive. Activate it or pick another, then save. Nothing was saved.`,
      params: { code: box.code },
      field: 'cashAccountId',
    });
  }
  return { id: box.id, code: box.code, nameEn: box.nameEn, nameAr: box.nameAr, accountId: box.accountId };
}

/// The two lines a cash settlement adds to the document's own entry.
///
/// `partnerAccountId` is receivables for a sale and payables for a purchase:
/// the same account the invoice already moved, so the two lines close it.
export function cashSettlementLines(input: {
  direction: 'SALE' | 'PURCHASE';
  cashAccountId: string;
  partnerAccountId: string;
  amount: Prisma.Decimal;
  boxName: string;
}): PostingLine[] {
  const { direction, cashAccountId, partnerAccountId, amount, boxName } = input;
  if (amount.isNegative() || amount.isZero()) return [];
  if (direction === 'SALE') {
    return [
      { accountId: cashAccountId, debit: amount, description: `Cash received (${boxName})` },
      { accountId: partnerAccountId, credit: amount, description: 'Settled with the invoice' },
    ];
  }
  return [
    { accountId: partnerAccountId, debit: amount, description: 'Settled with the invoice' },
    { accountId: cashAccountId, credit: amount, description: `Cash paid (${boxName})` },
  ];
}

/// Whether a posted document's money is inside its own entry rather than a
/// voucher written afterwards. Reversing such a document takes the money back
/// out with it, so the usual "reverse the payments first" refusal does not
/// apply to it.
export function settledInItsOwnEntry(invoice: {
  cashAccountId?: string | null;
  totalAmount: Prisma.Decimal | string | number;
  paidAmount: Prisma.Decimal | string | number;
}): boolean {
  if (!invoice.cashAccountId) return false;
  const total = new Prisma.Decimal(invoice.totalAmount);
  const paid = new Prisma.Decimal(invoice.paidAmount);
  return paid.greaterThan(0) && paid.equals(total);
}
