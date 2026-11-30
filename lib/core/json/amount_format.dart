import 'package:intl/intl.dart';

/// Formats an amount that arrived from the API as a string.
///
/// The value is padded to four decimals, the scale the database stores, then
/// shown with the locale's grouping separators. The digits themselves are
/// never converted to a double.
String formatAmount(String? raw, {int decimals = 2, String? locale}) {
  if (raw == null || raw.isEmpty) return '';
  final negative = raw.startsWith('-');
  final digits = negative ? raw.substring(1) : raw;
  final parts = digits.split('.');
  var whole = parts.first.isEmpty ? '0' : parts.first;
  final fraction = parts.length > 1 ? parts[1] : '';

  // Half-up on the decimal digits, the same rule the server uses: 2.345 reads 2.35,
  // never 2.34. Done on the digit string, so no double is involved.
  var kept = fraction.padRight(decimals, '0').substring(0, decimals);
  if (fraction.length > decimals && fraction.codeUnitAt(decimals) >= 0x35) {
    final bumped = (BigInt.parse('$whole$kept') + BigInt.one).toString().padLeft(whole.length + decimals, '0');
    whole = bumped.substring(0, bumped.length - decimals);
    kept = bumped.substring(bumped.length - decimals);
  }
  final isZero = RegExp(r'^0*$').hasMatch('$whole$kept');

  final buffer = StringBuffer()
    ..write(negative && !isZero ? '-' : '')
    ..write(_group(whole, locale));
  if (decimals > 0) {
    buffer..write('.')..write(kept);
  }
  return buffer.toString();
}

/// Thousands separators are always Latin digits and commas, in both languages: the decimals are
/// Latin, and mixing Hindi digits with a Latin fraction would print one number in two scripts.
String _group(String digits, String? locale) {
  final value = int.tryParse(digits);
  if (value == null) return digits;
  return NumberFormat('#,##0', 'en_US').format(value);
}

/// Trims the four trailing zeros the API sends, so `150.0000` reads `150`.
String formatQuantity(String? raw, {int decimals = 4}) {
  if (raw == null || raw.isEmpty) return '';
  final negative = raw.startsWith('-');
  final digits = negative ? raw.substring(1) : raw;
  final parts = digits.split('.');
  var fraction = parts.length > 1 ? parts[1] : '';
  while (fraction.length > decimals && fraction.endsWith('0')) {
    fraction = fraction.substring(0, fraction.length - 1);
  }
  if (fraction.length > decimals) fraction = fraction.substring(0, decimals);
  while (fraction.isNotEmpty && fraction.endsWith('0')) {
    fraction = fraction.substring(0, fraction.length - 1);
  }
  final whole = parts.first.isEmpty ? '0' : parts.first;
  return '${negative ? '-' : ''}$whole${fraction.isEmpty ? '' : '.$fraction'}';
}
