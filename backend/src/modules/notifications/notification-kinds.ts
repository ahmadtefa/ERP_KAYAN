import { BadRequestException } from '@nestjs/common';

/// The kinds of alert the program knows about today.
///
/// The centre itself is generic: a notification is a row with a type, a
/// severity, a title in both languages and something to open when clicked.
/// This catalogue is what stops a typo from becoming a new kind of alarm in
/// production, and it is the list the settings screen renders. Adding sales or
/// licensing alerts later means adding entries here, not another centre.
export interface NotificationKind {
  type: string;
  module: 'inventory' | 'sales' | 'purchases' | 'accounting' | 'parties' | 'admin';
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  /// The permission a person needs for this row to be shown to them at all.
  permission: string;
  /// Addressed to one named person (the requester), never to a permission
  /// holder. The row carries `recipientUserId` and no permission.
  personal?: boolean;
  /// Where clicking it should take them, and what row it points at.
  entityType?: string;
  /// How often the scanner may raise the same fact again.
  repeatAfterHours?: number;
}

export const STOCK_EXPIRY_SOON = 'STOCK_EXPIRY_SOON';
export const STOCK_EXPIRED = 'STOCK_EXPIRED';
export const STOCK_BELOW_MINIMUM = 'STOCK_BELOW_MINIMUM';
export const STOCK_OUT_OF_STOCK = 'STOCK_OUT_OF_STOCK';
export const STOCK_ABOVE_MAXIMUM = 'STOCK_ABOVE_MAXIMUM';
export const STOCK_EXPIRED_WRITE_OFF_PENDING = 'STOCK_EXPIRED_WRITE_OFF_PENDING';
/// A sales or purchase order that is waiting for somebody to approve it.
export const STOCK_VOUCHER_PENDING_APPROVAL = 'STOCK_VOUCHER_PENDING_APPROVAL';
export const STOCK_TRANSFER_REVIEW_REQUIRED = 'STOCK_TRANSFER_REVIEW_REQUIRED';
export const STOCK_TRANSFER_APPROVAL_REQUIRED = 'STOCK_TRANSFER_APPROVAL_REQUIRED';
export const STOCK_TRANSFER_DISPATCH_REQUIRED = 'STOCK_TRANSFER_DISPATCH_REQUIRED';
export const STOCK_TRANSFER_RECEIPT_REQUIRED = 'STOCK_TRANSFER_RECEIPT_REQUIRED';
export const STOCK_TRANSFER_RECEIVED = 'STOCK_TRANSFER_RECEIVED';
export const STOCK_TRANSFER_SETTLEMENT_APPROVAL_REQUIRED = 'STOCK_TRANSFER_SETTLEMENT_APPROVAL_REQUIRED';
export const STOCK_TRANSFER_CLOSE_REQUIRED = 'STOCK_TRANSFER_CLOSE_REQUIRED';
export const STOCK_TRANSFER_LEVEL_PENDING = 'STOCK_TRANSFER_LEVEL_PENDING';
export const STOCK_TRANSFER_RETURNED = 'STOCK_TRANSFER_RETURNED';
/// A journal entry waiting for approval.
export const JOURNAL_PENDING_APPROVAL = 'JOURNAL_PENDING_APPROVAL';
/// Sales and purchase orders each name their own approval permission, so each
/// has its own kind: the alert must reach the people who can actually approve.
export const STOCKTAKE_PENDING_APPROVAL = 'STOCKTAKE_PENDING_APPROVAL';
/// A count that was opened and left in COUNTING: its warehouse stays frozen
/// while nobody is told, so the manager hears about it past the threshold.
export const STOCKTAKE_STALE_COUNTING = 'STOCKTAKE_STALE_COUNTING';
export const WRITEOFF_PENDING_APPROVAL = 'WRITEOFF_PENDING_APPROVAL';
export const SALES_ORDER_PENDING_APPROVAL = 'SALES_ORDER_PENDING_APPROVAL';
export const PURCHASE_ORDER_PENDING_APPROVAL = 'PURCHASE_ORDER_PENDING_APPROVAL';
/// The requester's own news: what was decided about the document they sent.
export const DOCUMENT_APPROVED = 'DOCUMENT_APPROVED';
export const DOCUMENT_REJECTED = 'DOCUMENT_REJECTED';
/// A posted customer invoice whose due date has passed and is not fully paid.
export const INVOICE_OVERDUE = 'INVOICE_OVERDUE';
/// A supplier invoice falling due soon, and one that has fallen due.
export const PAYABLE_DUE = 'PAYABLE_DUE';
export const PAYABLE_OVERDUE = 'PAYABLE_OVERDUE';
/// A shelf whose quantity or value has gone negative, or a movement the ledger
/// cannot explain: the state a person should look at before it compounds.
export const STOCK_ABNORMAL = 'STOCK_ABNORMAL';
/// A till sold more than its own shelf held. The money is real and the sale is
/// already posted, so this is not a refusal: it is the sentence that explains
/// why the shelf and the books disagreed.
export const POS_STOCK_DIFFERENCE = 'POS_STOCK_DIFFERENCE';
/// A till sold an item at a price the office has since changed. The sale is
/// posted at the price the customer actually paid - never refused - and this
/// row tells the owner both prices and the difference (1068 v5, 5.4).
export const POS_PRICE_CHANGED = 'POS_PRICE_CHANGED';
/// Operations that alter the company itself (a restore, a reset). Sign-in,
/// sign-out and changes to who may do what live in the administration screen,
/// not here.
export const ADMIN_ALERT = 'ADMIN_ALERT';
/// The four comparisons a company can make from numbers it already holds.
/// None of them calls anything outside the machine: a price against the last
/// price paid, a discount against the invoice it was taken from, a shelf
/// against zero, and a last movement against the company's own idea of slow.
export const PURCHASE_PRICE_UP = 'PURCHASE_PRICE_UP';
export const UNUSUAL_DISCOUNT = 'UNUSUAL_DISCOUNT';
export const NEGATIVE_STOCK = 'NEGATIVE_STOCK';
export const STAGNANT_STOCK = 'STAGNANT_STOCK';

export const NOTIFICATION_KINDS: readonly NotificationKind[] = [
  {
    type: STOCK_EXPIRY_SOON,
    module: 'inventory',
    severity: 'WARNING',
    permission: 'inventory.stock.read',
    entityType: 'ItemBatch',
    repeatAfterHours: 24,
  },
  {
    type: STOCK_EXPIRED,
    module: 'inventory',
    severity: 'CRITICAL',
    permission: 'inventory.stock.read',
    entityType: 'ItemBatch',
    repeatAfterHours: 24,
  },
  {
    type: STOCK_BELOW_MINIMUM,
    module: 'inventory',
    severity: 'WARNING',
    permission: 'inventory.stock.read',
    entityType: 'Item',
    repeatAfterHours: 24,
  },
  {
    type: STOCK_OUT_OF_STOCK,
    module: 'inventory',
    severity: 'WARNING',
    permission: 'inventory.stock.read',
    entityType: 'Item',
    repeatAfterHours: 24,
  },
  {
    type: STOCK_ABOVE_MAXIMUM,
    module: 'inventory',
    severity: 'INFO',
    permission: 'inventory.stock.read',
    entityType: 'Item',
    repeatAfterHours: 72,
  },
  {
    type: STOCK_EXPIRED_WRITE_OFF_PENDING,
    module: 'inventory',
    severity: 'CRITICAL',
    permission: 'inventory.batches.writeoff',
    entityType: 'ItemBatch',
    repeatAfterHours: 24,
  },
  // ── documents waiting for a person, not a shelf ────────────────────────
  {
    type: STOCK_VOUCHER_PENDING_APPROVAL,
    module: 'inventory',
    severity: 'WARNING',
    permission: 'inventory.stock.approve',
    entityType: 'Order',
    repeatAfterHours: 24,
  },
  {
    type: STOCK_TRANSFER_REVIEW_REQUIRED,
    module: 'inventory',
    severity: 'WARNING',
    permission: 'inventory.transfer.review',
    entityType: 'StockTransfer',
  },
  {
    type: STOCK_TRANSFER_APPROVAL_REQUIRED,
    module: 'inventory',
    severity: 'WARNING',
    permission: 'inventory.transfer.approve',
    entityType: 'StockTransfer',
  },
  {
    type: STOCK_TRANSFER_DISPATCH_REQUIRED,
    module: 'inventory',
    severity: 'INFO',
    permission: 'inventory.transfer.dispatch',
    entityType: 'StockTransfer',
  },
  {
    type: STOCK_TRANSFER_RECEIPT_REQUIRED,
    module: 'inventory',
    severity: 'CRITICAL',
    permission: 'inventory.transfer.receive',
    entityType: 'StockTransfer',
  },
  {
    type: STOCK_TRANSFER_RECEIVED,
    module: 'inventory',
    severity: 'INFO',
    permission: 'inventory.transfer.dispatch',
    entityType: 'StockTransfer',
  },
  {
    type: STOCK_TRANSFER_SETTLEMENT_APPROVAL_REQUIRED,
    module: 'inventory',
    severity: 'CRITICAL',
    permission: 'inventory.transfer.settle.approve',
    entityType: 'StockTransfer',
  },
  {
    type: STOCK_TRANSFER_CLOSE_REQUIRED,
    module: 'inventory',
    severity: 'INFO',
    permission: 'inventory.transfer.close',
    entityType: 'StockTransfer',
  },
  {
    // Somebody's turn on a configured approval chain. Addressed to the level's
    // own permission, so the alert appears for the people who can actually
    // close it and for nobody else.
    type: STOCK_TRANSFER_LEVEL_PENDING,
    module: 'inventory',
    severity: 'WARNING',
    permission: 'inventory.transfer.approve',
    entityType: 'StockTransfer',
  },
  {
    // The requester's own news: their request was sent back to be amended.
    // A return is not a rejection, so it gets its own kind rather than being
    // filed under the rejection alert a manager reads.
    type: STOCK_TRANSFER_RETURNED,
    module: 'inventory',
    severity: 'WARNING',
    permission: 'inventory.transfer.create',
    personal: true,
    entityType: 'StockTransfer',
  },
  {
    type: STOCKTAKE_PENDING_APPROVAL,
    module: 'inventory',
    severity: 'WARNING',
    permission: 'inventory.stocktake.approve',
    entityType: 'StockTakeSession',
    repeatAfterHours: 24,
  },
  {
    type: STOCKTAKE_STALE_COUNTING,
    module: 'inventory',
    severity: 'WARNING',
    permission: 'inventory.stocktake.approve',
    entityType: 'StockTakeSession',
    repeatAfterHours: 24,
  },
  {
    type: WRITEOFF_PENDING_APPROVAL,
    module: 'inventory',
    severity: 'WARNING',
    permission: 'inventory.writeoff.approve',
    entityType: 'StockDocument',
    repeatAfterHours: 24,
  },
  {
    type: SALES_ORDER_PENDING_APPROVAL,
    module: 'sales',
    severity: 'WARNING',
    permission: 'sales.orders.approve',
    entityType: 'SalesOrder',
    repeatAfterHours: 24,
  },
  {
    type: PURCHASE_ORDER_PENDING_APPROVAL,
    module: 'purchases',
    severity: 'WARNING',
    permission: 'purchases.orders.approve',
    entityType: 'PurchaseOrder',
    repeatAfterHours: 24,
  },
  {
    type: DOCUMENT_APPROVED,
    module: 'admin',
    severity: 'INFO',
    permission: '',
    personal: true,
  },
  {
    type: DOCUMENT_REJECTED,
    module: 'admin',
    severity: 'WARNING',
    permission: '',
    personal: true,
  },
  {
    type: JOURNAL_PENDING_APPROVAL,
    module: 'accounting',
    severity: 'WARNING',
    permission: 'accounting.journal.approve',
    entityType: 'JournalEntry',
    repeatAfterHours: 24,
  },
  // ── money owed to us, and money we owe ─────────────────────────────────
  {
    type: INVOICE_OVERDUE,
    module: 'sales',
    severity: 'WARNING',
    permission: 'sales.invoices.read',
    entityType: 'SalesInvoice',
    repeatAfterHours: 48,
  },
  {
    type: PAYABLE_DUE,
    module: 'purchases',
    severity: 'INFO',
    permission: 'purchases.invoices.read',
    entityType: 'PurchaseInvoice',
    repeatAfterHours: 72,
  },
  {
    type: PAYABLE_OVERDUE,
    module: 'purchases',
    severity: 'WARNING',
    permission: 'purchases.invoices.read',
    entityType: 'PurchaseInvoice',
    repeatAfterHours: 24,
  },
  // ── a state nobody meant to create ─────────────────────────────────────
  {
    type: STOCK_ABNORMAL,
    module: 'inventory',
    severity: 'CRITICAL',
    permission: 'inventory.stock.read',
    entityType: 'WarehouseStockBalance',
    repeatAfterHours: 12,
  },
  {
    type: PURCHASE_PRICE_UP,
    module: 'purchases',
    severity: 'WARNING',
    permission: 'purchases.invoices.read',
    entityType: 'PurchaseInvoice',
    repeatAfterHours: 24,
  },
  {
    type: UNUSUAL_DISCOUNT,
    module: 'sales',
    severity: 'WARNING',
    permission: 'sales.invoices.read',
    entityType: 'SalesInvoice',
    repeatAfterHours: 24,
  },
  {
    type: NEGATIVE_STOCK,
    module: 'inventory',
    severity: 'WARNING',
    permission: 'inventory.stock.read',
    entityType: 'Item',
    repeatAfterHours: 24,
  },
  {
    type: STAGNANT_STOCK,
    module: 'inventory',
    severity: 'INFO',
    permission: 'inventory.stock.read',
    entityType: 'Item',
    repeatAfterHours: 168,
  },
  // ── a sale the shelf could not cover ───────────────────────────────────
  {
    type: POS_STOCK_DIFFERENCE,
    module: 'inventory',
    severity: 'WARNING',
    permission: 'inventory.stock.read',
    entityType: 'PosDevice',
    repeatAfterHours: 24,
  },
  // ── a sale at a price the office has since changed ─────────────────────
  {
    type: POS_PRICE_CHANGED,
    module: 'sales',
    severity: 'WARNING',
    permission: 'sales.invoices.read',
    entityType: 'SalesInvoice',
    repeatAfterHours: 24,
  },
  // ── operations that alter the company itself ───────────────────────────
  {
    type: ADMIN_ALERT,
    module: 'admin',
    severity: 'WARNING',
    permission: 'admin.audit.read',
    entityType: 'AuditLog',
    repeatAfterHours: 24,
  },
];

/// The kinds a company can switch off one by one on the settings screen.
export const STOCK_KINDS = [
  STOCK_EXPIRY_SOON,
  STOCK_EXPIRED,
  STOCK_BELOW_MINIMUM,
  STOCK_OUT_OF_STOCK,
  STOCK_ABOVE_MAXIMUM,
  STOCK_EXPIRED_WRITE_OFF_PENDING,
  STOCK_ABNORMAL,
  POS_STOCK_DIFFERENCE,
] as const;

const BY_TYPE = new Map(NOTIFICATION_KINDS.map((kind) => [kind.type, kind]));

export function notificationKind(type: string): NotificationKind | null {
  return BY_TYPE.get(String(type)) ?? null;
}

export function assertKnownKind(type: string): NotificationKind {
  const kind = notificationKind(type);
  if (!kind) throw new BadRequestException({ code: 'NOTIFICATION_TYPE_UNKNOWN', message: `Unknown notification type: ${type}` });
  return kind;
}

/// The key that makes the same fact one row.
///
/// Every part that would make a different fact is in the key, and nothing that
/// would make the same fact a second row is. A lot that is 12 days from
/// expiry is the same warning tomorrow as it was today (the band, not the
/// count, is in the key) until it crosses into the next band - which is a
/// different, louder thing to say.
export function dedupeKey(parts: {
  type: string;
  entityId?: string | null;
  suffix?: string | null;
}): string {
  const entity = parts.entityId ?? 'none';
  const suffix = parts.suffix ? `:${parts.suffix}` : '';
  return `${parts.type}:${entity}${suffix}`.slice(0, 200);
}
