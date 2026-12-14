import 'package:erp_kayan/app/router/app_router.dart';
import 'package:erp_kayan/app/shell/erp_shell.dart';
import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/accounting/presentation/providers/chart_of_accounts_providers.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/settings/presentation/providers/appearance_provider.dart';
import 'package:erp_kayan/features/settings/presentation/providers/company_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../screenshots/screenshot_fixtures.dart';
import 'test_harness.dart';

/// With the menu along the top, every section has to stay reachable however
/// many of them there are.
///
/// With all domains on the sections are wider than the window, and the back
/// office - deliberately last - sits past the edge. A plain wheel does not
/// move a horizontal strip, so the section that holds the settings was simply
/// not openable. The strip now follows the wheel, keeps a visible scrollbar,
/// and offers a "more" menu once the sections do not fit.
class _ShellApi extends ApiClient {
  _ShellApi()
    : super(AppConfig.forLocalServer('http://screenshot.invalid/api/v1'), FakeTokenStore());

  @override
  Future<Map<String, dynamic>> get(String path, {Map<String, dynamic>? query}) async => {'blocked': false};

  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async => {'blocked': false};
}

class _TopNavAppearance extends AppearanceController {
  @override
  Future<Appearance> build() async => const Appearance(topNavigation: true);
}

Future<void> _pumpShell(WidgetTester tester, Size size) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final router = GoRouter(
    initialLocation: AppRoutes.dashboard,
    routes: [
      GoRoute(
        path: AppRoutes.dashboard,
        builder: (context, state) => ErpShell(
          currentPath: AppRoutes.dashboard,
          child: const Text('Dashboard'),
        ),
      ),
    ],
  );
  addTearDown(router.dispose);

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        tokenStoreProvider.overrideWithValue(FakeTokenStore()),
        authRepositoryProvider.overrideWithValue(FakeAuthRepository()),
        apiClientProvider.overrideWithValue(_ShellApi()),
        currentUserProvider.overrideWithValue(screenshotAdmin),
        companyBrandingProvider.overrideWith((ref) async => const {
              'nameAr': 'كيان',
              'nameEn': 'KAYAN',
              'logoUrl': null,
            }),
        chartOfAccountsProvider.overrideWith(FakeChartOfAccountsController.new),
        companyProfileProvider.overrideWith(FakeCompanyProfileController.new),
        branchesProvider.overrideWith(FakeBranchesController.new),
        appearanceProvider.overrideWith(_TopNavAppearance.new),
      ],
      child: MaterialApp.router(
        debugShowCheckedModeBanner: false,
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        theme: AppTheme.light(),
        routerConfig: router,
      ),
    ),
  );
  await tester.pumpAndSettle();
}

ScrollableState _strip(WidgetTester tester) => tester.state<ScrollableState>(
      find.ancestor(
        of: find.byKey(const Key('top-dropdown-navigation')),
        matching: find.byType(Scrollable),
      ),
    );

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('a strip too narrow for the sections still opens the back office', (tester) async {
    await _pumpShell(tester, const Size(900, 800));

    final admin = find.byKey(const ValueKey('top-nav-administration'));
    expect(admin, findsOneWidget);
    expect(
      tester.getRect(admin).right,
      lessThan(0),
      reason: 'the last section starts past the edge, which is the reported defect',
    );

    // The wheel moves the strip, so the mouse alone can reach it.
    final state = _strip(tester);
    expect(state.position.pixels, 0);
    final pointer = TestPointer(1, PointerDeviceKind.mouse);
    await tester.sendEventToBinding(pointer.hover(tester.getCenter(find.byKey(const ValueKey('top-nav-overview')))));
    await tester.pump();
    await tester.sendEventToBinding(pointer.scroll(const Offset(0, 900)));
    await tester.pumpAndSettle();
    expect(state.position.pixels, greaterThan(0), reason: 'a vertical wheel must move the horizontal strip');
    expect(tester.getRect(admin).right, greaterThan(0), reason: 'the back office is now on screen');

    // And the menu lists every section even when nothing is scrolled.
    expect(find.byKey(const ValueKey('top-nav-more')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('top-nav-more')));
    await tester.pumpAndSettle();
    expect(find.text('الإدارة والبيانات'), findsWidgets);
  });

  testWidgets('a strip wide enough for the sections needs no more menu', (tester) async {
    await _pumpShell(tester, const Size(2200, 900));
    expect(find.byKey(const ValueKey('top-nav-more')), findsNothing);
    final admin = find.byKey(const ValueKey('top-nav-administration'));
    expect(tester.getRect(admin).right, greaterThan(0));
    expect(find.byKey(const Key('top-dropdown-navigation')), findsOneWidget);
  });
}
