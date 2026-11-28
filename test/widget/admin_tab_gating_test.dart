import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/admin/presentation/screens/admin_screen.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/data/presentation/providers/data_providers.dart' show exportCapabilitiesProvider, ExportCapabilities;
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

class _Api extends ApiClient {
  _Api() : super(AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'), FakeTokenStore());
  final paths = <String>[];
  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async {
    paths.add(path);
    return [];
  }

  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async {
    paths.add(path);
    return {'items': <Object>[], 'rows': <Object>[], 'total': 0};
  }
}

Future<_Api> _open(WidgetTester tester, AppUser user) async {
  tester.view.physicalSize = const Size(1700, 1000);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final api = _Api();
  await tester.pumpWidget(ProviderScope(
    overrides: [
      apiClientProvider.overrideWithValue(api),
      currentUserProvider.overrideWithValue(user),
      exportCapabilitiesProvider.overrideWith((ref) async => ExportCapabilities.unknown),
    ],
    child: MaterialApp(
      locale: const Locale('en'),
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      home: const Scaffold(body: AdminScreen()),
    ),
  ));
  await tester.pumpAndSettle();
  return api;
}

AppUser _with(List<String> permissions) => AppUser(
      id: 'u9',
      username: 'u9',
      fullName: 'Limited',
      companyId: 'company-1',
      branchId: 'branch-1',
      permissions: permissions,
    );

Finder _tab(String label) => find.descendant(of: find.byType(TabBar), matching: find.text(label));

void main() {
  testWidgets('an auditor sees only the audit tab and never asks for the users list', (tester) async {
    final api = await _open(tester, _with(['admin.audit.read']));
    expect(_tab('Audit trail'), findsOneWidget);
    expect(_tab('Users'), findsNothing);
    expect(_tab('Roles'), findsNothing);
    expect(api.paths.any((p) => p.contains('/admin/users')), isFalse);
  });

  testWidgets('a user manager without the roles permission gets no new-user button', (tester) async {
    await _open(tester, _with(['admin.users.manage']));
    expect(_tab('Users'), findsOneWidget);
    expect(_tab('Roles'), findsNothing);
    expect(_tab('Audit trail'), findsNothing);
    expect(find.widgetWithText(FilledButton, 'New user'), findsNothing);
  });

  testWidgets('a user with no admin permission sees a plain message and no tabs', (tester) async {
    await _open(tester, _with(['sales.invoices.read']));
    expect(find.byType(TabBar), findsNothing);
    expect(find.textContaining('do not have access to any part of Administration'), findsOneWidget);
  });

  testWidgets('a super administrator still sees all three tabs and the new-user button', (tester) async {
    await _open(tester, fullAccessTestUser);
    expect(_tab('Users'), findsOneWidget);
    expect(_tab('Roles'), findsOneWidget);
    expect(_tab('Audit trail'), findsOneWidget);
    expect(find.widgetWithText(FilledButton, 'New user'), findsOneWidget);
  });
}
