import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/data/presentation/providers/data_providers.dart'
    show exportCapabilitiesProvider, ExportCapabilities;
import 'package:erp_kayan/features/inventory/presentation/screens/items_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// The catalogue answers with the balance the server already added up over
/// every warehouse of the company: one figure per row, in the row itself.
class _ItemsBalanceApi extends ApiClient {
  _ItemsBalanceApi()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  final List<Map<String, dynamic>> queries = [];

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (query != null) queries.add(Map<String, dynamic>.from(query));
    return _rows;
  }

  static const _rows = [
    {
      'id': 'item-1',
      'code': 'BAL-A',
      'nameEn': 'Tea',
      'nameAr': 'شاي',
      'unit': 'carton',
      'salePrice': '10',
      'taxRate': '0',
      'isStockTracked': true,
      'isActive': true,
      // 30 in one branch + 12.5 in another.
      'stockBalance': '42.5000',
    },
    {
      'id': 'item-2',
      'code': 'BAL-C',
      'nameEn': 'Salt',
      'nameAr': 'ملح',
      'unit': 'carton',
      'salePrice': '5',
      'taxRate': '0',
      'isStockTracked': true,
      'isActive': true,
      // No stock anywhere: a figure, not an empty cell.
      'stockBalance': '0.0000',
    },
  ];
}

void main() {
  testWidgets('the items list shows the balance over every warehouse', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1600, 1200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final api = _ItemsBalanceApi();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(api),
          appConfigProvider.overrideWithValue(
            AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
          ),
          exportCapabilitiesProvider.overrideWith(
            (ref) async => ExportCapabilities.unknown,
          ),
        ],
        child: MaterialApp(
          locale: const Locale('en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const Scaffold(body: ItemsScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Balance'), findsOneWidget);
    // The total over the branches, drawn as a quantity.
    expect(find.text('42.5'), findsOneWidget);
    // An item with nothing on hand is 0, not blank.
    expect(find.text('0'), findsWidgets);
    expect(find.text('0.0000'), findsNothing);
  });

  testWidgets('the sort button asks the server for the balance order', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1600, 1200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final api = _ItemsBalanceApi();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(api),
          appConfigProvider.overrideWithValue(
            AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
          ),
          exportCapabilitiesProvider.overrideWith(
            (ref) async => ExportCapabilities.unknown,
          ),
        ],
        child: MaterialApp(
          locale: const Locale('en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const Scaffold(body: ItemsScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();
    // Nothing ordered by the balance until it is asked for.
    expect(
      api.queries.any((q) => q['sort'] == 'balance'),
      isFalse,
    );

    await tester.tap(find.byKey(const ValueKey('items-sort')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Balance: highest first'));
    await tester.pumpAndSettle();

    final sorted = api.queries.lastWhere((q) => q['sort'] == 'balance');
    expect(sorted['sort'], 'balance');
    expect(sorted['dir'], 'desc');
    // The order is the server's: the page is not re-sorted on the screen.
    expect(find.text('Balance ↓'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('items-sort')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Balance: lowest first'));
    await tester.pumpAndSettle();
    final ascending = api.queries.lastWhere((q) => q['sort'] == 'balance');
    expect(ascending['dir'], 'asc');
  });
}
