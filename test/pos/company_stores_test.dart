import 'package:decimal/decimal.dart';
import 'package:erp_kayan/pos/company_stores.dart';
import 'package:erp_kayan/pos/pos_catalog.dart';
import 'package:erp_kayan/pos/screens/pos_cashier_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

/// The office's stores in the till: read only, named with their balances, and
/// shown only when the office gave this user the read. Nothing here sells.
void main() {
  Map<String, dynamic> bootstrap({required bool maySee, List<Map<String, dynamic>>? stock}) => {
    'canSeeCompanyWarehouses': maySee,
    'items': [
      {'id': 'i1', 'code': 'M1', 'nameAr': 'لبن كامل الدسم 1 لتر', 'salePrice': '42', 'isActive': true},
      {'id': 'i2', 'code': 'B7', 'nameAr': 'عيش فينو ٥ قطع', 'salePrice': '15', 'isActive': true},
    ],
    'companyWarehouses': [
      {'id': 'w1', 'code': 'WH-01', 'nameAr': 'المخزن الرئيسي'},
      {'id': 'w2', 'code': 'WH-02', 'nameAr': 'مخزن الفرع'},
    ],
    'companyWarehouseStock': stock ??
        [
          {'warehouseId': 'w1', 'itemId': 'i1', 'quantity': '12.0000'},
          {'warehouseId': 'w1', 'itemId': 'i2', 'quantity': '3.0000'},
          {'warehouseId': 'w2', 'itemId': 'i1', 'quantity': '0.5000'},
        ],
  };

  test('without the office grant the till knows nothing about its stores', () {
    expect(companyStoresFromBootstrap(bootstrap(maySee: false)), isEmpty);
  });

  test('with the grant each store carries its own balances, named', () {
    final stores = companyStoresFromBootstrap(bootstrap(maySee: true));
    expect(stores.map((s) => s.code), ['WH-01', 'WH-02']);

    final main = stores.first;
    expect(main.nameAr, 'المخزن الرئيسي');
    expect(main.lines.map((l) => l.code), ['B7', 'M1']);
    expect(main.lines.first.nameAr, 'عيش فينو ٥ قطع');
    expect(main.lines.last.quantity, Decimal.parse('12'));

    final branch = stores.last;
    expect(branch.lines.single.code, 'M1');
    expect(branch.lines.single.quantity, Decimal.parse('0.5'));
  });

  test('a store with nothing on its shelf is still named', () {
    final stores = companyStoresFromBootstrap(bootstrap(maySee: true, stock: const []));
    expect(stores.map((s) => s.code), ['WH-01', 'WH-02']);
    expect(stores.every((s) => s.lines.isEmpty), isTrue);
  });

  final catalog = PosCatalog(<PosItem>[
    PosItem(id: 'i1', code: 'M1', nameAr: 'لبن كامل الدسم 1 لتر', price: Decimal.parse('42')),
  ]);

  Future<void> open(WidgetTester tester, List<CompanyStore> stores) async {
    tester.view.physicalSize = const Size(1440, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      MaterialApp(
        home: PosCashierScreen(
          catalog: catalog,
          deviceCode: 'POS-01',
          cashierName: 'محمود',
          clock: () => DateTime(2026, 12, 10, 10, 30),
          pendingCount: () => 0,
          onSale: (_) async {},
          companyStores: stores,
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('no grant, no panel at all', (tester) async {
    await open(tester, companyStoresFromBootstrap(bootstrap(maySee: false)));
    expect(find.byKey(const Key('companyStoresBtn')), findsNothing);
  });

  testWidgets('the panel lists the store and what it holds, with nothing to press', (tester) async {
    await open(tester, companyStoresFromBootstrap(bootstrap(maySee: true)));

    await tester.tap(find.byKey(const Key('companyStoresBtn')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('companyStoresPanel')), findsOneWidget);
    expect(find.text('WH-01 المخزن الرئيسي'), findsOneWidget);
    expect(find.text('M1 لبن كامل الدسم 1 لتر'), findsWidgets);
    expect(find.text('12'), findsOneWidget);
    expect(find.textContaining('البيع من مخزن الجهاز بس'), findsOneWidget);
    // Read only: nothing inside the panel sells or moves stock.
    final panel = find.byKey(const Key('companyStoresPanel'));
    expect(find.descendant(of: panel, matching: find.byType(FilledButton)), findsNothing);
    expect(find.descendant(of: panel, matching: find.text('دفع (F2)')), findsNothing);
    expect(find.descendant(of: panel, matching: find.byType(TextButton)), findsNothing);
  });
}
