import 'package:decimal/decimal.dart';

import 'pos_catalog.dart';
import 'pos_models.dart';

/// One line of the invoice being rung.
class PosCartLine {
  PosCartLine(this.item, this.quantity);

  final PosItem item;
  Decimal quantity;

  Decimal get total => item.price * quantity;
}

/// The invoice on the screen. The same item scanned twice is one line with a
/// larger quantity, as on the Almarwa Lite till.
class PosCart {
  final List<PosCartLine> _lines = <PosCartLine>[];

  List<PosCartLine> get lines => List<PosCartLine>.unmodifiable(_lines);

  bool get isEmpty => _lines.isEmpty;

  /// Pieces on the invoice (the sum of the quantities).
  Decimal get pieces => _lines.fold(Decimal.zero, (sum, line) => sum + line.quantity);

  Decimal get total => _lines.fold(Decimal.zero, (sum, line) => sum + line.total);

  /// Adds one of [item], or [quantity] of it, to its line.
  void add(PosItem item, {Decimal? quantity}) {
    final amount = quantity ?? Decimal.one;
    for (final line in _lines) {
      if (line.item.id == item.id) {
        line.quantity += amount;
        return;
      }
    }
    _lines.add(PosCartLine(item, amount));
  }

  /// Sets a line's quantity; zero or less removes the line.
  void setQuantity(String itemId, Decimal quantity) {
    _lines.removeWhere((line) {
      if (line.item.id != itemId) return false;
      if (quantity <= Decimal.zero) return true;
      line.quantity = quantity;
      return false;
    });
  }

  void clear() => _lines.clear();

  /// The lines as the server takes them.
  List<PosLine> toSaleLines() => <PosLine>[
        for (final line in _lines)
          PosLine(
            itemId: line.item.id,
            code: line.item.code,
            nameAr: line.item.nameAr,
            quantity: line.quantity.toString(),
            unitPrice: line.item.price.toString(),
            unitName: line.item.unitName,
          ),
      ];
}
