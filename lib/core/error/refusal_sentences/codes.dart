/// Refusal codes that need special handling.
///
/// Codes whose sentence is built in the resolver rather than read from a map, and codes whose server sentence is bounded and joined per language.
library;

/// Refusals whose server sentence is bounded, written per language and joined
/// by " / ": over-stock saves and cash or bank balances that would go negative.
const bilingualRefusalCodes = <String>{
  'SALES_SAVE_STOCK_SHORT',
  'CASH_BALANCE_NEGATIVE',
  'CASH_SAVE_BALANCE_SHORT',
  'SALES_RETURN_LEGACY_AMBIGUOUS',
  'SALES_RETURN_REVERSE_LEGACY_AMBIGUOUS',
  'PURCHASE_RETURN_REVERSE_LEGACY_AMBIGUOUS',
  'PURCHASE_REVERSE_LEGACY_AMBIGUOUS',
  'PURCHASE_RETURN_LEGACY_AMBIGUOUS',
  'SALES_RETURN_LOT_UNTRACKED',
  'SALES_RETURN_SHELF_UNTRACKED',
  'PURCHASE_RETURN_LOT_UNTRACKED',
  'PURCHASE_RETURN_SHELF_UNTRACKED',
  // Cost adjustment: the screen that fixes a zero or wrong stock cost. Its
  // refusals are one short reviewed sentence per language, and the person
  // needs the reason (no stock, no change, the current cost) to finish.
  'COST_ADJUST_REASON_REQUIRED',
  'COST_ADJUST_INVALID_COST',
  'COST_ADJUST_INVALID_DATE',
  'COST_ADJUST_INVALID_ID',
  'COST_ADJUST_WAREHOUSE_MISSING',
  'COST_ADJUST_NO_STOCK',
  'COST_ADJUST_NO_CHANGE',
};

/// Whether this app can say something specific about [code]: a reviewed
/// sentence exists for it, so the person is not handed the catch-all line.
/// Used by the coverage test that keeps every new refusal code worded.
/// Codes whose sentence is written in [resolve] itself rather than in one of
/// the maps above, so the coverage check can still see them.
const speciallyWordedRefusalCodes = <String>{'STOCK_DOC_TRANSFER_LOT_REQUIRED'};
