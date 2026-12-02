import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/// What an item already carries, in the terms that make a base-unit rename
/// dangerous.
///
/// The stored quantity has no unit of its own: it is "how many base units".
/// Renaming the base turns the same 5 into five of something else, in every
/// document and every report, without touching a single number.
export interface ItemStockHistory {
  movements: number;
  documentLines: number;
  hasBalance: boolean;
}

/// Counts everything that would be re-read if the base unit changed.
///
/// A quantity written in the base unit is re-read in the new unit just as a
/// movement is, so every document that carries one counts: a stock document, a
/// sale, a purchase, a transfer, a counted quantity, an opening balance, an
/// order line, and the lot a batch-controlled item was received under. A
/// non-zero balance counts too, because it is a number the reports read.
///
/// Lives here rather than in one service because two paths write `items.unit`:
/// the item screen and the spreadsheet import. They must refuse the same
/// cases, or the file becomes a way around the screen.
export async function itemStockHistory(
  db: Prisma.TransactionClient,
  companyId: string,
  itemId: string,
): Promise<ItemStockHistory> {
  const zero = new Prisma.Decimal(0);
  const [
    movements,
    balance,
    stockLines,
    salesLines,
    purchaseLines,
    transferLines,
    countLines,
    openingLines,
    orderLines,
    lots,
  ] = await Promise.all([
    db.stockMovement.count({ where: { companyId, itemId } }),
    db.stockBalance.findFirst({
      where: {
        companyId,
        itemId,
        OR: [{ quantity: { not: zero } }, { value: { not: zero } }],
      },
      // stock_balances is keyed by (company, branch, item): there is no
      // surrogate id, and finding the row at all is the answer.
      select: { quantity: true },
    }),
    db.stockDocumentLine.count({ where: { itemId } }),
    db.salesInvoiceLine.count({ where: { itemId } }),
    db.purchaseInvoiceLine.count({ where: { itemId } }),
    db.stockTransferLine.count({ where: { itemId } }),
    db.stockTakeLine.count({ where: { itemId } }),
    db.openingBalanceLine.count({ where: { itemId } }),
    db.quotationLine.count({ where: { itemId } })
      .then(async (quotes) =>
        quotes +
        (await db.salesOrderLine.count({ where: { itemId } })) +
        (await db.purchaseOrderLine.count({ where: { itemId } })),
      ),
    db.itemBatch.count({ where: { itemId } }),
  ]);

  return {
    movements,
    documentLines:
      stockLines + salesLines + purchaseLines + transferLines + countLines + openingLines + orderLines + lots,
    hasBalance: balance !== null,
  };
}

/// Refuses a base-unit rename on an item that already carries history.
///
/// `label` names the item in the message when the caller has a code to show
/// (the import does); the screen omits it because the reader is looking at the
/// item.
export async function assertBaseUnitMayChange(
  db: Prisma.TransactionClient,
  companyId: string,
  itemId: string,
  fromUnit: string,
  toUnit: string,
  label?: string,
): Promise<void> {
  const history = await itemStockHistory(db, companyId, itemId);
  if (history.movements + history.documentLines + (history.hasBalance ? 1 : 0) === 0) return;

  throw new BadRequestException({
    code: 'ITEMS_ASSERT_BASE_UNIT_MAY_CHANGE_E131',
    params: label ? { code: label } : undefined,
    message: `${label ? `الصنف «${label}»: ` : ''}لا يمكن تغيير وحدة الأساس للصنف من "${fromUnit}" إلى "${toUnit}" لأنه مسجّل عليه ` +
      `${history.movements} حركة مخزنية و${history.documentLines} سطرًا في مستندات` +
      `${history.hasBalance ? ' ورصيد قائم' : ''}. تغيير الوحدة سيعيد تفسير الكميات القديمة دون أن تتغيّر أرقامها. ` +
      'أضف وحدة تعبئة جديدة بدلًا من ذلك، أو صحّح الكميات بتسوية جرد مرحّلة. / ' +
      `${label ? `Item ${label}: ` : ''}the base unit of an item with recorded stock cannot be renamed: it would re-read existing ` +
      'quantities in a different unit. Add a packing unit instead, or correct the stock with a posted count.',
  });
}

/// Refuses switching stock tracking off (or on) once the item has balance
/// records: the balances would be orphaned by a flag that says nothing is
/// tracked.
export async function assertStockTrackingMayChange(
  db: Prisma.TransactionClient,
  companyId: string,
  itemId: string,
  label?: string,
): Promise<void> {
  const balance = await db.stockBalance.findFirst({
    where: { companyId, itemId },
    select: { quantity: true },
  });
  if (!balance) return;

  throw new BadRequestException({
    code: 'ITEM_TRACKING_LOCKED',
    params: label ? { code: label } : undefined,
    message: `${label ? `الصنف «${label}»: ` : ''}لا يمكن تغيير متابعة المخزون لصنف له سجلات رصيد. أنشئ صنفًا جديدًا. / ` +
      `${label ? `Item ${label}: ` : ''}stock tracking cannot be changed for an item that has stock records. Create a new item instead.`,
  });
}
