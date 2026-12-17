import '../json/json_utils.dart';
import 'search_text.dart';

/// Rows whose code, English name or Arabic name contains [query].
///
/// The item list and the party list search the same three fields, so the rule
/// lives here once: an empty query returns every row, and the Arabic name is
/// matched as typed rather than lower-cased (Arabic has no case).
List<Json> filterByCodeAndName(List<Json> rows, String query) {
  if (query.isEmpty) return rows;
  final needle = query.toLowerCase();
  return rows
      .where(
        (row) =>
            text(row, 'code').containsSearch(needle) ||
            text(row, 'nameEn').containsSearch(needle) ||
            text(row, 'nameAr').containsSearch(needle),
      )
      .toList(growable: false);
}
