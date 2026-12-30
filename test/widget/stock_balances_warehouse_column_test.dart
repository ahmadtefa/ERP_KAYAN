import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/json/amount_format.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/stock_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// One item can sit on more than one shelf, and the balance screen lists a
/// line per shelf. Nothing on that screen used to say which shelf a line was,
/// and nothing said what the item added up to - so the same item looked like
/// three items, and the number here never matched the one number the item
/// screen shows. The shelf is a column now, and an item on more than one shelf
/// carries its own total under them.
class _StockApi extends ApiClient {
  _StockApi(this.rows)
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  final List<Map<String, dynamic>> rows;

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => rows;

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => {'movements': const <Map<String, dynamic>>[]};
}

Map<String, dynamic> _row({
  required String itemId,
  required String code,
  required String warehouseId,
  required String warehouseAr,
  required String quantity,
}) => {
  'itemId': itemId,
  'itemCode': code,
  'itemNameEn': 'Synthetic item',
  'itemNameAr': 'صنف',
  'unit': 'كيس',
  'warehouseId': warehouseId,
  'warehouseCode': warehouseId,
  'warehouseNameEn': 'Store $warehouseId',
  'warehouseNameAr': warehouseAr,
  'quantity': quantity,
  'averageCost': '10.0000',
  'value': null,
};

Future<void> _pump(WidgetTester tester, List<Map<String, dynamic>> rows) async {
  tester.view.physicalSize = const Size(1500, 1100);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  const user = AppUser(
    id: 'user',
    username: 'tester',
    fullName: 'Tester',
    companyId: 'company',
    permissions: ['inventory.stock.read'],
  );
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(_StockApi(rows)),
        currentUserProvider.overrideWithValue(user),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const Scaffold(body: StockScreen()),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'a shelf is named on every line, and an item on two shelves carries its total',
    (tester) async {
      await _pump(tester, [
        _row(
          itemId: 'item-1',
          code: 'SYN-1',
          warehouseId: 'WH-A',
          warehouseAr: 'المخزن الرئيسي',
          quantity: '5.0000',
        ),
        _row(
          itemId: 'item-1',
          code: 'SYN-1',
          warehouseId: 'WH-B',
          warehouseAr: 'مخزن الفرع',
          quantity: '7.0000',
        ),
        _row(
          itemId: 'item-2',
          code: 'SYN-2',
          warehouseId: 'WH-A',
          warehouseAr: 'المخزن الرئيسي',
          quantity: '2.0000',
        ),
      ]);

      // The column exists and names each shelf, so two lines of one item are not
      // two items.
      expect(find.text('المخزن'), findsOneWidget);
      expect(find.text('المخزن الرئيسي'), findsNWidgets(2));
      expect(find.text('مخزن الفرع'), findsOneWidget);

      // The item on two shelves gets one line that says it is the total, and the
      // total is the sum of its shelves.
      expect(find.text('إجمالي الصنف'), findsOneWidget);
      final total = formatQuantity('12.0000');
      expect(find.text(total), findsOneWidget);
      // The total is drawn heavier than the shelves above it.
      final style = tester.widget<Text>(find.text(total)).style;
      expect(style?.fontWeight, FontWeight.w600);

      // An item on a single shelf stays a single line.
      expect(find.text('SYN-2'), findsOneWidget);
    },
  );

  testWidgets('an item on one shelf is one line, with no total under it', (
    tester,
  ) async {
    await _pump(tester, [
      _row(
        itemId: 'item-1',
        code: 'SYN-1',
        warehouseId: 'WH-A',
        warehouseAr: 'المخزن الرئيسي',
        quantity: '5.0000',
      ),
    ]);

    expect(find.text('المخزن الرئيسي'), findsOneWidget);
    expect(find.text('إجمالي الصنف'), findsNothing);
    expect(find.text(formatQuantity('5.0000')), findsOneWidget);
  });
}
