/// Which stock documents may restart an item's idle clock.
///
/// The idle age answers one question: how long has this stock sat unsold? Only
/// a sale answers it. Everything else that touches stock - a transfer between
/// stores or warehouses, a stock adjustment, a stock count, a purchase return,
/// an asset activation, or a reversal of any of them - is the company moving or
/// correcting its own goods, so it must never make dead stock look fresh.
export const IDLE_CLOCK_SALE_TYPES = ['SALES_INVOICE', 'SALES_RETURN'] as const;

/// An opening balance is stock, not a sale, so it never anchors the idle age.
export const IDLE_CLOCK_OPENING_TYPES = ['OPENING_BALANCE', 'ITEM_OPENING_STOCK'] as const;

/// Where the goods came from. Used only when the item has never been sold: such
/// an item still has an age, and it runs from the day the stock FIRST arrived,
/// not from the latest purchase - otherwise buying more of something nobody
/// wants would hide that it is not selling.
export const IDLE_CLOCK_ARRIVAL_TYPES = [...IDLE_CLOCK_OPENING_TYPES, 'PURCHASE_INVOICE'] as const;
