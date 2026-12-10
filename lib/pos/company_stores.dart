import 'package:decimal/decimal.dart';

/// One line of another store's shelf: the item, and what that store holds.
class CompanyStoreLine {
  const CompanyStoreLine({
    required this.code,
    required this.nameAr,
    required this.quantity,
  });

  final String code;
  final String nameAr;
  final Decimal quantity;
}

/// One of the office's stores, as the till may look at it: a name and the
/// balances on its shelf. Read only - nothing here is ever sold from.
class CompanyStore {
  const CompanyStore({
    required this.id,
    required this.code,
    required this.nameAr,
    required this.lines,
  });

  final String id;
  final String code;
  final String nameAr;
  final List<CompanyStoreLine> lines;
}

/// The office's stores and their balances, as the bootstrap describes them.
///
/// Empty when the office did not grant this user the read: the till then shows
/// nothing at all, not an empty panel. The office decides this, not the till -
/// `canSeeCompanyWarehouses` comes back only for a user it allowed.
List<CompanyStore> companyStoresFromBootstrap(Map<String, dynamic> bootstrap) {
  if (bootstrap['canSeeCompanyWarehouses'] != true) return const <CompanyStore>[];

  final items = <String, Map<dynamic, dynamic>>{
    for (final row in (bootstrap['items'] as List<dynamic>?) ?? const <dynamic>[])
      if (row is Map) '${row['id']}': row,
  };

  final byStore = <String, List<CompanyStoreLine>>{};
  for (final row in (bootstrap['companyWarehouseStock'] as List<dynamic>?) ?? const <dynamic>[]) {
    if (row is! Map) continue;
    final item = items['${row['itemId']}'];
    byStore.putIfAbsent('${row['warehouseId']}', () => <CompanyStoreLine>[]).add(
      CompanyStoreLine(
        code: '${item?['code'] ?? ''}',
        nameAr: '${item?['nameAr'] ?? ''}',
        quantity: Decimal.tryParse('${row['quantity'] ?? '0'}') ?? Decimal.zero,
      ),
    );
  }

  final stores = <CompanyStore>[];
  for (final row in (bootstrap['companyWarehouses'] as List<dynamic>?) ?? const <dynamic>[]) {
    if (row is! Map) continue;
    final id = '${row['id']}';
    final lines = <CompanyStoreLine>[...(byStore[id] ?? const <CompanyStoreLine>[])]
      ..sort((a, b) => a.code.compareTo(b.code));
    stores.add(
      CompanyStore(
        id: id,
        code: '${row['code'] ?? ''}',
        nameAr: '${row['nameAr'] ?? ''}',
        lines: lines,
      ),
    );
  }
  return stores;
}
