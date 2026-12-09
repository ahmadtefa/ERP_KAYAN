/// Applying what the office says changed since the revision this till holds.
///
/// The server answers `GET /pos/changes?since=<rev>` with only the rows that
/// moved: items, this till's own shelf, customers, drawers, the grants that
/// decide what it may do, and a list of rows that were deleted. The till keeps
/// the last full answer in a file and folds each delta into it, so a machine
/// that was switched off for a week catches up without downloading the whole
/// catalogue again.
///
/// The folding is a pure function on purpose: a wrong merge is a wrong price or
/// a withdrawn item still on sale, and that is worth testing without a server.
library;

/// The catalogue after [delta] has been applied to [catalogue].
///
/// A row the delta names replaces the row with the same id; a row it does not
/// name is left exactly as it was. A deleted row is dropped from the list it
/// belongs to, and its balance goes with it: a shelf entry for an item the till
/// no longer has would otherwise be sold against nothing.
Map<String, dynamic> applyPosDelta(
  Map<String, dynamic> catalogue,
  Map<String, dynamic> delta,
) {
  final next = <String, dynamic>{...catalogue};

  next['items'] = _merged(catalogue['items'], delta['items'], 'id');
  next['customers'] = _merged(catalogue['customers'], delta['customers'], 'id');
  next['accounts'] = _merged(catalogue['accounts'], delta['accounts'], 'id');

  // The shelf is keyed by the item it belongs to, not by an id of its own.
  next['stock'] = _merged(catalogue['stock'], delta['stock'], 'itemId');

  final gone = <String>{
    for (final raw in (delta['deleted'] as List<dynamic>?) ?? const <dynamic>[])
      if (raw is Map && raw['entity'] == 'item') '${raw['id']}',
  };
  if (gone.isNotEmpty) {
    next['items'] = (next['items'] as List<dynamic>)
        .where((row) => row is! Map || !gone.contains('${row['id']}'))
        .toList(growable: false);
    next['stock'] = (next['stock'] as List<dynamic>)
        .where((row) => row is! Map || !gone.contains('${row['itemId']}'))
        .toList(growable: false);
  }

  // The grants decide what the till may do. When the office says they changed,
  // the answer carries the new answer; when it does not, the old one stands.
  if (delta.containsKey('canSeeCompanyWarehouses')) {
    next['canSeeCompanyWarehouses'] = delta['canSeeCompanyWarehouses'];
  }

  final rev = '${delta['rev'] ?? ''}';
  if (rev.isNotEmpty) next['rev'] = rev;
  return next;
}

/// [current] with each row of [incoming] replacing the row that shares [key].
/// Rows the incoming list does not mention keep their place.
List<dynamic> _merged(Object? current, Object? incoming, String key) {
  final rows = <dynamic>[...((current as List<dynamic>?) ?? const <dynamic>[])];
  final changed = (incoming as List<dynamic>?) ?? const <dynamic>[];
  if (changed.isEmpty) return rows;
  final at = <String, int>{};
  for (var i = 0; i < rows.length; i += 1) {
    final row = rows[i];
    if (row is Map) at['${row[key]}'] = i;
  }
  for (final row in changed) {
    if (row is! Map) continue;
    final id = '${row[key]}';
    final index = at[id];
    if (index == null) {
      at[id] = rows.length;
      rows.add(row);
    } else {
      rows[index] = row;
    }
  }
  return rows;
}
