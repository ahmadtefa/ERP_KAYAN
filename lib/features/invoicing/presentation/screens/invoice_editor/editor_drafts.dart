part of '../invoice_editor_screen.dart';

/// One editable invoice line.
class _LineDraft {
  _LineDraft({
    String quantity = '1',
    String unitPrice = '0',
    String taxRate = '',
    String discountValue = '',
  }) : quantity = TextEditingController(text: quantity),
       unitPrice = TextEditingController(text: unitPrice),
       taxRate = TextEditingController(text: taxRate),
       discountValue = TextEditingController(text: discountValue);

  List<Json> locationAllocations = [];
  String? storageLocationId;
  String batchNumber = '';
  String batchProductionDate = '';
  String batchExpiryDate = '';
  String? itemId;
  String? description;

  /// The measurement unit the quantity is expressed in. Null on a free line
  /// without an item; the server treats a missing unit as the item's base unit
  /// and keeps legacy documents untouched.
  String? unitName;

  /// Optional cost centre for the line. Left null on a balance-sheet-only
  /// line; the server checks that the centre is one this company may use.
  String? costCenterId;
  final TextEditingController quantity;
  final TextEditingController unitPrice;
  final TextEditingController taxRate;
  bool taxRateEdited = false;
  bool unitPriceAutomatic = false;
  bool unitPriceEdited = false;

  /// A line discount: a percentage or a fixed amount of money. The server
  /// resolves the other representation and stores both.
  DiscountKind discountKind = DiscountKind.none;
  final TextEditingController discountValue;

  /// The line's own arithmetic, for the summary under the inputs.
  ({Decimal gross, ResolvedDiscount discount}) pricing({bool pricesIncludeTax = false}) {
    final quantityValue = Decimal.tryParse(quantity.text.trim()) ?? Decimal.zero;
    final price = Decimal.tryParse(unitPrice.text.trim()) ?? Decimal.zero;
    final typedTotal = (quantityValue * price).round(scale: moneyScale);
    final rate = Decimal.tryParse(taxRate.text.trim()) ?? Decimal.zero;
    final gross = pricesIncludeTax && rate > Decimal.zero
        ? (typedTotal * Decimal.fromInt(100) / (Decimal.fromInt(100) + rate))
              .toDecimal(scaleOnInfinitePrecision: 12)
              .round(scale: moneyScale)
        : typedTotal;
    return (
      gross: gross,
      discount: resolveDiscount(gross, discountKind, Decimal.tryParse(discountValue.text.trim())),
    );
  }

  void dispose() {
    quantity.dispose();
    unitPrice.dispose();
    taxRate.dispose();
    discountValue.dispose();
  }
}

class _LandedCostDraft {
  _LandedCostDraft({String description = '', String amount = '0', String taxRate = ''})
    : description = TextEditingController(text: description),
      amount = TextEditingController(text: amount),
      taxRate = TextEditingController(text: taxRate);

  final TextEditingController description;
  final TextEditingController amount;
  final TextEditingController taxRate;
  final errors = <String, String>{};

  void dispose() {
    description.dispose();
    amount.dispose();
    taxRate.dispose();
  }
}

/// The routed invoice list owns the navigation guard; an imperative editor
/// temporarily attaches its own confirmation while it is on top.
class InvoiceDraftExitRelay {
  Future<bool> Function()? _guard;
  void attach(Future<bool> Function() guard) {
    _guard = guard;
  }

  void detach(Future<bool> Function() guard) {
    if (_guard == guard) _guard = null;
  }

  Future<bool> canLeave() => _guard?.call() ?? Future.value(true);
}

/// Creates a draft sales or purchase invoice.
///
/// The screen only ever creates a draft. Posting is a separate, deliberate
/// step from the list, because posting moves stock and writes to the ledger.
