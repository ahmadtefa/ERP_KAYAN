import 'package:erp_kayan/app/router/app_router.dart';
import 'package:erp_kayan/app/shell/erp_shell.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/settings/presentation/providers/edition_provider.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

class _Api extends ApiClient {
  _Api() : super(AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'), FakeTokenStore());
  @override
  Future<Map<String, dynamic>> get(String path, {Map<String, dynamic>? query}) async => {'blocked': false};
  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async => {};
}

const _owner = AppUser(
  id: 'u',
  username: 'owner',
  fullName: 'Owner',
  companyId: 'co',
  isSuperAdmin: true,
  permissions: [],
);

Future<void> _pump(WidgetTester tester, EditionMode edition, {String path = AppRoutes.contracts}) async {
  tester.view.physicalSize = const Size(1440, 1100);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(_Api()),
        currentUserProvider.overrideWithValue(_owner),
        editionModeProvider.overrideWith((ref) async => edition),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: ErpShell(currentPath: path, child: const Text('screen')),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('a contracting company sees the contracts entry and not the sales invoices entry', (tester) async {
    await _pump(tester, EditionMode.contractingOnly);

    expect(find.text('العقود والمستخلصات', skipOffstage: false), findsWidgets);
    expect(find.text('فواتير البيع', skipOffstage: false), findsNothing);
    expect(find.text('لوحة التحكم', skipOffstage: false), findsNothing);
  });

  testWidgets('the full program still shows both entries', (tester) async {
    await _pump(tester, EditionMode.full, path: AppRoutes.salesInvoices);

    // The trading screen a contracting company loses is offered again.
    expect(find.text('فواتير البيع', skipOffstage: false), findsWidgets);
  });
}
