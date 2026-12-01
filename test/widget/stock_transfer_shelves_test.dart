import 'package:shared_preferences/shared_preferences.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/stock_transfers_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'test_harness.dart';

/// The shelf pickers on the transfer request.
///
/// An item that sits on shelves cannot leave "the warehouse": it leaves a
/// shelf. The form offers the source shelf with what it holds, and a put-away
/// shelf at the destination, and both travel on the line.
class _Api extends ApiClient {
  _Api() : super(AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'), FakeTokenStore());
  final posts = <Map<String, dynamic>>[];

  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async {
    if (path == '/inventory/stock-transfers') return [];
    if (path == '/inventory/batches') return [];
    if (path == '/inventory/warehouses') {
      return [
        {'id': 'w1', 'code': 'W1', 'nameEn': 'Main', 'nameAr': 'الرئيسي'},
        {'id': 'w2', 'code': 'W2', 'nameEn': 'Second', 'nameAr': 'الثاني'},
      ];
    }
    if (path == '/inventory/items') {
      return [
        {'id': 'i1', 'code': 'IT', 'nameEn': 'Item', 'nameAr': 'صنف', 'unit': 'piece', 'units': [{'unit': 'piece', 'factor': 1}]},
      ];
    }
    if (path == '/inventory/locations') {
      // The destination's tree: a zone with one bin inside, plus a lone shelf.
      // Only leaves may hold goods.
      return [
        {'id': 'd0', 'code': 'D', 'nameEn': 'Zone D', 'nameAr': 'منطقة', 'parentId': null, 'isActive': true},
        {'id': 'd1', 'code': 'D-01', 'nameEn': 'Dock 1', 'nameAr': 'رصيف ١', 'parentId': null, 'isActive': true},
        {'id': 'd2', 'code': 'D-02', 'nameEn': 'Dock 2', 'nameAr': 'رصيف ٢', 'parentId': 'd0', 'isActive': true},
        {'id': 'd3', 'code': 'D-03', 'nameEn': 'Retired', 'nameAr': 'متوقف', 'parentId': null, 'isActive': false},
      ];
    }
    return [];
  }

  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async {
    if (path == '/inventory/locations/item/i1') {
      return {
        'warehouses': [
          {
            'warehouseId': 'w1',
            'locations': [
              {
                'locationId': 's1',
                'code': 'A-01',
                'nameEn': 'Shelf A1',
                'nameAr': 'رف أ١',
                'lots': [
                  {'batchId': 'lot', 'batchNumber': 'LOT-X', 'quantity': '8'},
                ],
              },
            ],
          },
        ],
      };
    }
    return {};
  }

  @override
  Future<Map<String, dynamic>> post(String path, {Object? body, String? idempotencyKey}) async {
    posts.add(Map<String, dynamic>.from(body! as Map));
    return {'id': 't1'};
  }
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  testWidgets('transfer request offers source and put-away shelves and carries them on the line', (tester) async {
    tester.view.physicalSize = const Size(1400, 1000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final api = _Api();
    final router = GoRouter(initialLocation: '/transfers', routes: [
      GoRoute(path: '/transfers', builder: (_, _) => const StockTransfersScreen()),
    ]);
    addTearDown(router.dispose);
    await tester.pumpWidget(ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(api),
        currentUserProvider.overrideWithValue(const AppUser(id: 'u', username: 'u', fullName: 'U', companyId: 'c', branchId: 'b', isSuperAdmin: true)),
      ],
      child: MaterialApp.router(
        locale: const Locale('en'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        routerConfig: router,
      ),
    ));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Request transfer'));
    await tester.pumpAndSettle();

    Future<void> pick(String label, String option) async {
      await tester.tap(find.ancestor(of: find.text(label).first, matching: find.byType(DropdownButtonFormField<String>)).first);
      await tester.pumpAndSettle();
      await tester.tap(find.text(option).last);
      await tester.pumpAndSettle();
    }

    await pick('Source warehouse', 'W1 · Main');
    await pick('Destination warehouse', 'W2 · Second');
    await pick('Item', 'IT · Item');
    await tester.pumpAndSettle();

    // The source shelf shows what it holds; the destination offers its leaves
    // only (the zone and the retired shelf are not choices).
    expect(find.text('Source location'), findsOneWidget);
    expect(find.text('Put-away location'), findsOneWidget);
    await pick('Source location', 'A-01 · Shelf A1 (8.0)');
    await pick('Put-away location', 'D-02 · Dock 2');
    await tester.enterText(find.widgetWithText(TextField, 'Transfer reason'), 'Restock');
    await tester.tap(find.text('Create request'));
    await tester.pumpAndSettle();

    expect(api.posts, hasLength(1));
    final line = (api.posts.single['lines'] as List).single as Map<String, dynamic>;
    expect(line['sourceStorageLocationId'], 's1');
    expect(line['toStorageLocationId'], 'd2');
    expect(api.posts.single['sourceWarehouseId'], 'w1');
    expect(api.posts.single['destinationWarehouseId'], 'w2');
  });
}
