import 'package:decimal/decimal.dart';

/// What the cashier typed against what is owed.
///
/// The cashier types the amount the customer handed over and the change shows
/// at once, on every keystroke. The quick buttons only fill the same field, so
/// there is one way to pay and one place the amount lives.
class CashTender {
  CashTender(this.total);

  /// What the customer owes for this sale.
  final Decimal total;

  /// The fixed shortcut notes beside the exact amount.
  static const List<int> shortcutNotes = [200, 300, 500];

  /// Reads what was typed: Western or Arabic-Indic digits, a dot or the Arabic
  /// decimal mark as the decimal point, spaces ignored. A comma followed by
  /// one or two digits at the end is a decimal point (287,5); any other comma,
  /// and the Arabic thousands mark, is a thousands separator (1,000 is one
  /// thousand, never one). Returns null for an empty, unreadable or negative
  /// entry, so the screen shows nothing rather than a wrong change.
  static Decimal? parse(String typed) {
    final cleaned = StringBuffer();
    for (final unit in typed.runes) {
      if (unit >= 0x0660 && unit <= 0x0669) {
        cleaned.write(unit - 0x0660);
      } else if (unit >= 0x06F0 && unit <= 0x06F9) {
        cleaned.write(unit - 0x06F0);
      } else if (unit == 0x066B || unit == 0x2E) {
        cleaned.write('.');
      } else if (unit == 0x2C) {
        cleaned.write(',');
      } else if (unit >= 0x30 && unit <= 0x39) {
        cleaned.writeCharCode(unit);
      }
    }
    var text = cleaned.toString();
    if (RegExp(r'^\d+,\d{1,2}$').hasMatch(text)) {
      text = text.replaceFirst(',', '.');
    } else {
      text = text.replaceAll(',', '');
    }
    if (text.isEmpty || text == '.' || '.'.allMatches(text).length > 1) return null;
    final value = Decimal.tryParse(text.startsWith('.') ? '0$text' : text);
    if (value == null || value < Decimal.zero) return null;
    return value;
  }

  /// True when the cash alone covers the total.
  bool isEnough(String typed) {
    final value = parse(typed);
    return value != null && value >= total;
  }

  /// The change to give back, or null while nothing valid is typed or while
  /// the cash is short (then the rest is card). Never negative.
  Decimal? change(String typed) {
    final value = parse(typed);
    if (value == null || value < total) return null;
    return value - total;
  }

  /// What goes on the card when the cash does not cover the total: the rest
  /// of the sale, as the Almarwa Lite screen does. Zero cash means the whole
  /// total is card. Null while nothing valid is typed or when the cash covers
  /// the total.
  Decimal? cardRemainder(String typed) {
    final value = parse(typed);
    if (value == null || value >= total) return null;
    return total - value;
  }

  /// The cash that stays in the drawer: what was typed, but never more than
  /// the total (the change goes back to the customer). Null when unreadable.
  Decimal? cashKept(String typed) {
    final value = parse(typed);
    if (value == null) return null;
    return value > total ? total : value;
  }

  /// The text a shortcut button puts in the field. Index 0 is the exact
  /// amount; the rest are the fixed notes.
  List<String> shortcuts() => [
        total.toString(),
        for (final note in shortcutNotes) note.toString(),
      ];
}
