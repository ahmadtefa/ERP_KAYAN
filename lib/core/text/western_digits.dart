import 'package:flutter/services.dart';

/// Egyptian keyboards type Arabic-Indic digits (٠-٩, ۰-۹) and the Arabic decimal mark (٫).
/// Amounts and counts travel to the server as Western digits, so text is converted as it is
/// typed (and again when it is read) instead of being read as zero or "invalid number".
String westernDigits(String input) {
  final buffer = StringBuffer();
  for (final unit in input.runes) {
    if (unit >= 0x0660 && unit <= 0x0669) {
      buffer.writeCharCode(0x30 + unit - 0x0660);
    } else if (unit >= 0x06F0 && unit <= 0x06F9) {
      buffer.writeCharCode(0x30 + unit - 0x06F0);
    } else if (unit == 0x066B) {
      buffer.write('.');
    } else if (unit == 0x066C) {
      // Arabic thousands separator: dropped.
    } else {
      buffer.writeCharCode(unit);
    }
  }
  return buffer.toString();
}

/// Turns what a person typed into a number the parsers accept: Western digits, and a single
/// decimal comma (no dot present) read as the decimal mark.
String numberText(String input) {
  var text = westernDigits(input).trim();
  if (!text.contains('.') && RegExp(r'^[+-]?\d+,\d+$').hasMatch(text)) {
    text = text.replaceFirst(',', '.');
  }
  return text;
}

class WesternDigitsFormatter extends TextInputFormatter {
  const WesternDigitsFormatter();

  @override
  TextEditingValue formatEditUpdate(TextEditingValue oldValue, TextEditingValue newValue) {
    final text = westernDigits(newValue.text);
    if (text == newValue.text) return newValue;
    return newValue.copyWith(text: text);
  }
}
