import 'package:decimal/decimal.dart';

/// One item the till can sell, as the server's bootstrap describes it.
class PosItem {
  const PosItem({
    required this.id,
    required this.code,
    required this.nameAr,
    required this.price,
    this.barcode,
    this.unitName,
  });

  factory PosItem.fromJson(Map<String, dynamic> json) => PosItem(
        id: '${json['id']}',
        code: '${json['code'] ?? ''}',
        barcode: json['barcode'] as String?,
        nameAr: '${json['nameAr'] ?? ''}',
        unitName: json['unit'] as String?,
        price: Decimal.parse('${json['salePrice'] ?? '0'}'),
      );

  final String id;
  final String code;
  final String? barcode;
  final String nameAr;
  final String? unitName;

  /// What one unit sells for.
  final Decimal price;
}

/// The items on the machine, searched without the network.
class PosCatalog {
  PosCatalog(Iterable<PosItem> items) : items = List<PosItem>.unmodifiable(items);

  /// Reads the `items` list of a bootstrap answer. Items the server marks
  /// inactive are left out, so a withdrawn item can never be rung.
  factory PosCatalog.fromBootstrap(Map<String, dynamic> bootstrap) {
    final raw = (bootstrap['items'] as List<dynamic>?) ?? const <dynamic>[];
    return PosCatalog(
      raw
          .cast<Map<String, dynamic>>()
          .where((row) => row['isActive'] != false)
          .map(PosItem.fromJson),
    );
  }

  final List<PosItem> items;

  /// The one item whose barcode or code is exactly [text] (what a scanner
  /// types), or null when there is none.
  PosItem? exact(String text) {
    final wanted = text.trim();
    if (wanted.isEmpty) return null;
    for (final item in items) {
      if (item.barcode == wanted) return item;
    }
    for (final item in items) {
      if (item.code == wanted) return item;
    }
    return null;
  }

  /// Items whose name, code or barcode contains [text], at most [limit].
  List<PosItem> search(String text, {int limit = 30}) {
    final wanted = text.trim().toLowerCase();
    if (wanted.isEmpty) return const <PosItem>[];
    final found = <PosItem>[];
    for (final item in items) {
      final hit = item.nameAr.toLowerCase().contains(wanted) ||
          item.code.toLowerCase().contains(wanted) ||
          (item.barcode ?? '').contains(wanted);
      if (hit) {
        found.add(item);
        if (found.length >= limit) break;
      }
    }
    return found;
  }
}
