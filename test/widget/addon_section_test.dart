import 'package:erp_kayan/app/router/app_router.dart';
import 'package:erp_kayan/app/shell/erp_shell.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/plugins/domain/plugin_screen.dart';
import 'package:erp_kayan/features/plugins/presentation/providers/plugins_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'test_harness.dart';

/// The menu an installed add-on brings with it.
///
/// An enabled add-on is a section of the sidebar, named after itself, with one
/// entry per list screen it declares. A form screen is an action, not a
/// destination, so it is never an entry - and an add-on that is off, or absent
/// from what the server offers, has no section at all.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async => {};

  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async => const [];
}

const _owner = AppUser(
  id: 'owner',
  username: 'owner',
  fullName: 'Owner',
  companyId: 'co',
  isSuperAdmin: true,
);

PluginScreen _screen(
  String id,
  String title,
  PluginScreenType type, {
  String? permission = 'plugin.maintenance.orders.read',
}) => PluginScreen(
  pluginId: 'maintenance',
  pluginNameAr: 'الصيانة',
  id: id,
  titleAr: title,
  type: type,
  permission: permission,
  endpoint: id,
  columns: type == PluginScreenType.list ? const [PluginColumn(key: 'number', labelAr: 'الرقم')] : const [],
  fields: type == PluginScreenType.form ? const [PluginField(key: 'number', labelAr: 'رقم الأمر')] : const [],
);

final _offered = <PluginScreen>[
  _screen('orders', 'أوامر الصيانة', PluginScreenType.list),
  _screen('new-order', 'أمر صيانة جديد', PluginScreenType.form),
  _screen('devices', 'الأجهزة', PluginScreenType.list),
];

Future<GoRouter> _pump(WidgetTester tester, List<PluginScreen> screens) async {
  tester.view.physicalSize = const Size(1500, 1600);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final router = GoRouter(
    initialLocation: AppRoutes.dashboard,
    routes: [
      for (final path in [AppRoutes.dashboard, '/addons/:plugin/:screen'])
        GoRoute(
          path: path,
          builder: (context, state) => ErpShell(
            currentPath: state.uri.path,
            guardKey: state.pageKey,
            child: const Text('screen'),
          ),
        ),
    ],
  );
  addTearDown(router.dispose);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(_Api()),
        currentUserProvider.overrideWithValue(_owner),
        pluginScreensProvider.overrideWith((ref) async => screens),
      ],
      child: MaterialApp.router(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        routerConfig: router,
      ),
    ),
  );
  await tester.pumpAndSettle();
  return router;
}

void main() {
  testWidgets('an enabled add-on is a section of the menu, with its list screens as entries', (tester) async {
    final router = await _pump(tester, _offered);

    // The section is named after the add-on itself, not after a generic group.
    final heading = find.byKey(const ValueKey('nav-group-addon:maintenance'));
    expect(heading, findsOneWidget);
    expect(find.text('الصيانة'), findsWidgets);

    await tester.tap(heading);
    await tester.pumpAndSettle();

    expect(find.text('أوامر الصيانة'), findsOneWidget);
    expect(find.text('الأجهزة'), findsOneWidget);
    // A form is an action on the screen that starts it, never a menu entry.
    expect(find.text('أمر صيانة جديد'), findsNothing);

    await tester.tap(find.text('أوامر الصيانة'));
    await tester.pumpAndSettle();
    expect(router.routeInformationProvider.value.uri.path, '/addons/maintenance/orders');
  });

  testWidgets('a screen that declares no permission is not offered, even to the owner', (tester) async {
    // A screen nobody may be refused is a screen nobody may be granted either:
    // one tick on the add-on's module in the roles screen used to look like it
    // opened the whole section.
    await _pump(tester, [
      _screen('orders', 'أوامر الصيانة', PluginScreenType.list, permission: null),
      _screen('devices', 'الأجهزة', PluginScreenType.list),
    ]);

    await tester.tap(find.byKey(const ValueKey('nav-group-addon:maintenance')));
    await tester.pumpAndSettle();
    expect(find.text('الأجهزة'), findsOneWidget);
    expect(find.text('أوامر الصيانة'), findsNothing);
  });

  testWidgets('an add-on the program does not offer has no section at all', (tester) async {
    await _pump(tester, const []);

    expect(find.byKey(const ValueKey('nav-group-addon:maintenance')), findsNothing);
    expect(find.text('أوامر الصيانة'), findsNothing);
    // The rest of the menu is untouched by an add-on being absent.
    expect(find.byKey(const ValueKey('nav-group-inventory')), findsOneWidget);
  });

  testWidgets('an add-on form screen keeps its own title in the top bar and its section lit', (tester) async {
    final router = await _pump(tester, _offered);

    router.go('/addons/maintenance/new-order');
    await tester.pumpAndSettle();

    // The top bar names the form, not the first entry of the menu.
    expect(find.text('أمر صيانة جديد'), findsOneWidget);
    expect(find.text('لوحة التحكم'), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
