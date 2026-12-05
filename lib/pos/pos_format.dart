import 'package:decimal/decimal.dart';

/// Money as the till shows it: Western digits, two decimals, thousands
/// separated by commas (1,234.50), the same as the Almarwa Lite screen.
String posMoney(Decimal value) {
  final fixed = value.round(scale: 2).toStringAsFixed(2);
  final negative = fixed.startsWith('-');
  final digits = negative ? fixed.substring(1) : fixed;
  final dot = digits.indexOf('.');
  final whole = digits.substring(0, dot);
  final grouped = whole.replaceAllMapped(RegExp(r'\B(?=(\d{3})+(?!\d))'), (match) => ',');
  return '${negative ? '-' : ''}$grouped${digits.substring(dot)}';
}

/// A quantity without trailing zeros: 2, 0.5, 1.25.
String posQuantity(Decimal value) {
  final text = value.toString();
  if (!text.contains('.')) return text;
  var end = text.length;
  while (end > 0 && text[end - 1] == '0') {
    end--;
  }
  if (end > 0 && text[end - 1] == '.') end--;
  return text.substring(0, end);
}
