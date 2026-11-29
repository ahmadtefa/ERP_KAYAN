/// Search that treats the common Arabic spelling variants as the same letter.
///
/// People type «احمد» for «أحمد», «مدرسه» for «مدرسة», «على» for «علي». Both the
/// text and the typed query are folded the same way before they are compared,
/// so a result is not missed because of a hamza, a dot or a diacritic.
library;

final RegExp _diacritics = RegExp('[\u064B-\u065F\u0670\u0640]');

String foldSearchText(String value) {
  var out = value.toLowerCase().replaceAll(_diacritics, '');
  const map = {
    '\u0623': '\u0627', // أ -> ا
    '\u0625': '\u0627', // إ -> ا
    '\u0622': '\u0627', // آ -> ا
    '\u0649': '\u064A', // ى -> ي
    '\u0629': '\u0647', // ة -> ه
  };
  map.forEach((from, to) => out = out.replaceAll(from, to));
  // Arabic-Indic and Persian digits become ASCII digits.
  final buffer = StringBuffer();
  for (final unit in out.runes) {
    if (unit >= 0x0660 && unit <= 0x0669) {
      buffer.writeCharCode(0x30 + unit - 0x0660);
    } else if (unit >= 0x06F0 && unit <= 0x06F9) {
      buffer.writeCharCode(0x30 + unit - 0x06F0);
    } else {
      buffer.writeCharCode(unit);
    }
  }
  return buffer.toString();
}

extension SearchText on String {
  /// True when [needle] occurs in this text after both are folded.
  bool containsSearch(String needle) => foldSearchText(this).contains(foldSearchText(needle));
}
