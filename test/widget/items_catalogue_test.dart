import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/items_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// A shop that just started: no items, and one press on the ready catalogue.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  final posts = <(String, Object?)>[];

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => const [];

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {};

  @override
  Future<Map<String, dynamic>> post(
    String path, {
    Object? body,
    String? idempotencyKey,
  }) async {
    posts.add((path, body));
    return {'created': 10, 'skipped': 0};
  }
}

Future<void> _pump(WidgetTester tester, _Api api) async {
  tester.view.physicalSize = const Size(1920, 1200);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  const user = AppUser(
    id: 'u1',
    username: 'u1',
    fullName: 'Manager',
    companyId: 'c1',
    permissions: ['inventory.items.read', 'inventory.items.create'],
  );
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(api),
        currentUserProvider.overrideWithValue(user),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const Scaffold(body: ItemsScreen()),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('the ready catalogue is one press, and it names the activity it loads', (
    tester,
  ) async {
    final api = _Api();
    await _pump(tester, api);

    await tester.tap(find.text('تحميل قائمة أصناف جاهزة'));
    await tester.pumpAndSettle();

    // The eight activities of the program's own catalogue.
    expect(find.text('بقالة'), findsOneWidget);
    expect(find.text('أجهزة كهربائية'), findsOneWidget);

    await tester.tap(find.text('بقالة'));
    await tester.pumpAndSettle();

    expect(api.posts, hasLength(1));
    expect(api.posts.single.$1, '/inventory/items/catalogue');
    expect(api.posts.single.$2, {'activity': 'GROCERY'});
    // The shop is told what happened, in its own numbers.
    expect(find.textContaining('تم تحميل 10 صنف'), findsOneWidget);
  });
}
