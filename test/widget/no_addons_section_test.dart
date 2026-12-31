import 'package:erp_kayan/app/router/app_router.dart';
import 'package:erp_kayan/app/router/draft_exit_guard.dart';
import 'package:erp_kayan/app/shell/erp_shell.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'test_harness.dart';

/// There is no add-ons section in the menu, for anybody.
///
/// A company's activity is chosen when the company is made, and its key is
/// entered in that same step or from the company's settings. Nothing about it
/// is a destination of its own in the menu, so the entry that used to exist -
/// and that Ahmed reported missing in every company but the first - is gone
/// rather than fixed.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3211/api/v1'),
        FakeTokenStore(),
      );
  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async => {'items': const []};
  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => {};
}

Future<void> _pumpShell(WidgetTester tester, AppUser user) async {
  tester.view.physicalSize = const Size(1400, 900);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final router = GoRouter(
    initialLocation: AppRoutes.dashboard,
    routes: [
      for (final path in [
        AppRoutes.dashboard,
        AppRoutes.settings,
        AppRoutes.addons,
      ])
        GoRoute(
          path: path,
          builder: (context, state) => ErpShell(
            currentPath: path,
            guardKey: null,
            child: Text('Screen $path'),
          ),
        ),
    ],
  );
  addTearDown(router.dispose);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        draftExitGuardProvider.overrideWithValue(DraftExitGuard()),
        apiClientProvider.overrideWithValue(_Api()),
        currentUserProvider.overrideWithValue(user),
      ],
      child: MaterialApp.router(
        routerConfig: router,
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('a company administrator gets no add-ons section', (tester) async {
    await _pumpShell(
      tester,
      const AppUser(
        id: 'admin-b',
        username: 'admin-b',
        fullName: 'مدير الشركة الثانية',
        companyId: 'company-b',
        permissions: ['admin.company.manage'],
      ),
    );
    expect(find.text('الإضافات'), findsNothing);
    expect(find.byKey(const ValueKey('nav-group-addons')), findsNothing);
  });

  testWidgets('the program owner gets none either', (tester) async {
    await _pumpShell(
      tester,
      const AppUser(
        id: 'owner',
        username: 'owner',
        fullName: 'صاحب البرنامج',
        companyId: 'company-a',
        isSuperAdmin: true,
        permissions: [],
      ),
    );
    expect(find.text('الإضافات'), findsNothing);
  });

  testWidgets('the menu still holds the program’s own sections', (tester) async {
    await _pumpShell(
      tester,
      const AppUser(
        id: 'clerk',
        username: 'clerk',
        fullName: 'موظف',
        companyId: 'company-b',
        permissions: ['sales.invoices.read'],
      ),
    );
    expect(find.text('الإضافات'), findsNothing);
    // The program's own sections are drawn as they were: an employee who reads
    // invoices sees sales and the settings they are allowed, and nothing extra.
    expect(find.byKey(const ValueKey('nav-group-sales')), findsOneWidget);
    expect(
      find.byKey(const ValueKey('nav-group-administration'), skipOffstage: false),
      findsOneWidget,
    );
  });
}
