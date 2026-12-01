/// One rule for every quantity field in the app: at most four decimal places,
/// the scale a stock column holds. Anything finer is refused with the same
/// sentence everywhere, never rounded, so a figure one screen accepts is never
/// silently changed by the server or refused by another screen.
const int quantityScale = 4;

final _quantityShape = RegExp(r'^[-+]?\d+(\.\d+)?$');

/// Null when the text is a usable quantity; otherwise the sentence to show.
/// Emptiness is left to the caller, which knows whether the field is required.
String? quantityScaleProblem(String raw, {required bool arabic, bool allowNegative = false}) {
  final text = raw.trim();
  if (text.isEmpty) return null;
  if (!_quantityShape.hasMatch(text)) {
    return arabic
        ? 'اكتب الكمية بالأرقام فقط، مثل 12 أو 12.5.'
        : 'Enter the quantity in digits only, such as 12 or 12.5.';
  }
  if (!allowNegative && text.startsWith('-')) {
    return arabic
        ? 'لا يمكن أن تكون الكمية سالبة. اكتب صفرًا أو أكثر ثم احفظ.'
        : 'A quantity cannot be negative. Enter zero or more and save.';
  }
  final dot = text.indexOf('.');
  if (dot >= 0 && text.length - dot - 1 > quantityScale) {
    return arabic
        ? 'الكمية لا تتجاوز أربع خانات عشرية. صحّح الرقم ثم احفظ.'
        : 'A quantity can have at most four decimal places. Correct the figure and save.';
  }
  return null;
}
