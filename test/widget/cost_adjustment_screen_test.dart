import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/json/json_utils.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/cost_adjustment_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

const _accountant = AppUser(
  id: 'u1',
  username: 'accountant',
  fullName: 'Accountant',
  companyId: 'company-1',
  branchId: 'branch-1',
  permissions: [
    'inventory.items.read',
    'inventory.warehouses.read',
    'inventory.cost-adjust.manage',
  ],
);

/// A scripted stand-in for the API, in the shape of the real client.
///
/// It plays the three endpoints the screen uses - the warehouses it picks
/// from, the preview of the shelf, and the adjustment itself - so the whole
/// path the user walks is exercised: pick, see the shelf, price it, post.
class _FakeApiClient extends ApiClient {
  _FakeApiClient()
    : super(
        const AppConfig(
          environment: AppEnvironment.development,
          apiBaseUrl: 'https://test.invalid/api/v1',
          connectTimeout: Duration(seconds: 1),
          receiveTimeout: Duration(seconds: 1),
        ),
        FakeTokenStore(),
      );

  final List<({String path, Object? body})> posts = [];

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/inventory/cost-adjustments/preview') {
      return {
        'warehouse': {'id': 'wh-1', 'code': 'WH-1', 'nameAr': 'المخزن الرئيسي', 'nameEn': 'Main'},
        'item': {'id': 'item-1', 'code': 'IT-1', 'nameAr': 'صنف', 'nameEn': 'Item', 'unit': 'قطعة'},
        'quantity': '10.0000',
        'value': '500.0000',
        'unitCost': '50.000000',
        'averageCost': '50.000000',
      };
    }
    throw StateError('unexpected getObject $path');
  }

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/inventory/warehouses') {
      return [
        {
          'id': 'wh-1',
          'code': 'WH-1',
          'nameAr': 'المخزن الرئيسي',
          'nameEn': 'Main',
          'isActive': true,
        },
      ];
    }
    if (path == '/inventory/items') {
      return [
        {'id': 'item-1', 'code': 'IT-1', 'nameAr': 'صنف', 'nameEn': 'Item', 'unit': 'قطعة'},
      ];
    }
    if (path == '/inventory/cost-adjustments') {
      return const [];
    }
    throw StateError('unexpected getList $path');
  }

  @override
  Future<Map<String, dynamic>> post(
    String path, {
    Object? body,
    String? idempotencyKey,
  }) async {
    posts.add((path: path, body: body));
    if (path == '/inventory/cost-adjustments') {
      return {
        'documentNumber': 'CA-2026-0001',
        'journalEntryNumber': 'JE-2026-0042',
        'date': '2026-12-10',
        'quantity': '10.0000',
        'valueBefore': '500.0000',
        'valueAfter': '600.0000',
        'unitCostBefore': '50.000000',
        'unitCostAfter': '60.000000',
        'difference': '100.0000',
        'reason': 'سعر الشراء الحقيقي',
      };
    }
    throw StateError('unexpected post $path');
  }
}

Widget _app(ApiClient api) => ProviderScope(
  overrides: [
    apiClientProvider.overrideWithValue(api),
    currentUserProvider.overrideWithValue(_accountant),
  ],
  child: MaterialApp(
    locale: const Locale('ar'),
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    home: const CostAdjustmentScreen(),
  ),
);

Future<void> _pickWarehouseAndItem(WidgetTester tester) async {
  tester.view.physicalSize = const Size(1400, 1200);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpAndSettle();

  await tester.tap(find.byType(DropdownButtonFormField<String>));
  await tester.pumpAndSettle();
  await tester.tap(find.textContaining('WH-1').last);
  await tester.pumpAndSettle();

  await tester.enterText(find.byType(TextField).first, 'IT-1');
  await tester.pumpAndSettle();
  await tester.tap(find.text('IT-1').last);
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('shows the shelf and posts the new cost with its reason', (
    tester,
  ) async {
    final api = _FakeApiClient();
    await tester.pumpWidget(_app(api));
    await _pickWarehouseAndItem(tester);

    // The shelf as the books hold it, before anything is changed.
    expect(find.textContaining('500'), findsWidgets);
    expect(find.textContaining('50'), findsWidgets);

    final fields = find.byType(TextField);
    await tester.enterText(fields.at(1), '60');
    await tester.pumpAndSettle();
    // The projected difference is shown while the form is still a draft.
    expect(find.textContaining('600'), findsWidgets);

    await tester.enterText(fields.at(2), 'سعر الشراء الحقيقي');
    await tester.tap(find.text('تسجيل التسوية'));
    await tester.pumpAndSettle();

    expect(api.posts, hasLength(1));
    final body = api.posts.single.body as Json;
    expect(body['warehouseId'], 'wh-1');
    expect(body['itemId'], 'item-1');
    expect(body['newUnitCost'], 60);
    expect(body['reason'], 'سعر الشراء الحقيقي');
    expect(find.textContaining('CA-2026-0001'), findsOneWidget);
    expect(find.textContaining('JE-2026-0042'), findsOneWidget);
  });

  testWidgets('refuses to post without a reason and sends nothing', (
    tester,
  ) async {
    final api = _FakeApiClient();
    await tester.pumpWidget(_app(api));
    await _pickWarehouseAndItem(tester);

    final fields = find.byType(TextField);
    await tester.enterText(fields.at(1), '60');
    await tester.pumpAndSettle();
    await tester.tap(find.text('تسجيل التسوية'));
    await tester.pumpAndSettle();

    expect(api.posts, isEmpty);
    expect(
      find.textContaining('سبب التسوية'),
      findsWidgets,
    );
  });
}
