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

/// Where a company's activity lives in the menu.
///
/// It is not a section of its own: the work sits in «العمليات», the equipment
/// it runs on in «الأصول», the goods it moves in «المخزون», and a report with
/// the other reports. Nothing in the menu carries the activity's name, and
/// there is no add-ons section at all - the activity is chosen when the company
/// is made.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3212/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => {};

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => const [];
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
  String plugin = 'maintenance',
  String? permission = 'plugin.maintenance.orders.read',
}) => PluginScreen(
  pluginId: plugin,
  pluginNameAr: 'الصيانة',
  id: id,
  titleAr: title,
  type: type,
  permission: permission,
  endpoint: id,
  columns: type == PluginScreenType.list
      ? const [PluginColumn(key: 'number', labelAr: 'الرقم')]
      : const [],
  fields: type == PluginScreenType.form
      ? const [PluginField(key: 'number', labelAr: 'رقم الأمر')]
      : const [],
);

final _offered = <PluginScreen>[
  _screen('orders', 'أوامر الصيانة', PluginScreenType.list),
  _screen('new-order', 'أمر صيانة جديد', PluginScreenType.form),
  _screen('devices', 'الأجهزة', PluginScreenType.list),
  _screen('report-orders', 'تقرير أوامر الصيانة', PluginScreenType.list),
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
  testWidgets('an activity screen sits inside the section its work belongs to',
      (tester) async {
    await _pump(tester, _offered);

    // No section is named after the activity, and there is no add-ons section.
    expect(find.byKey(const ValueKey('nav-group-addon:maintenance')), findsNothing);
    expect(find.byKey(const ValueKey('nav-group-addons')), findsNothing);
    expect(find.text('الصيانة'), findsNothing);
    expect(find.text('الإضافات'), findsNothing);

    // A work order is the work itself: it opens inside العمليات.
    await tester.tap(find.byKey(const ValueKey('nav-group-operations')));
    await tester.pumpAndSettle();
    expect(find.text('أوامر الصيانة'), findsOneWidget);
    // A form is an action on the screen that starts it, never a menu entry.
    expect(find.text('أمر صيانة جديد'), findsNothing);

    // A device is used for years, not sold: it opens inside الأصول.
    await tester.tap(find.byKey(const ValueKey('nav-group-assets')));
    await tester.pumpAndSettle();
    expect(find.text('الأجهزة'), findsOneWidget);

    // And a report sits with the reports.
    await tester.ensureVisible(
      find.byKey(const ValueKey('nav-group-insights')),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('nav-group-insights')));
    await tester.pumpAndSettle();
    expect(find.text('تقرير أوامر الصيانة'), findsOneWidget);
  });

  testWidgets('a screen that declares no permission is not offered, even to the owner',
      (tester) async {
    // A screen nobody may be refused is a screen nobody may be granted either.
    await _pump(tester, [
      _screen('orders', 'أوامر الصيانة', PluginScreenType.list, permission: null),
      _screen('devices', 'الأجهزة', PluginScreenType.list),
    ]);

    await tester.tap(find.byKey(const ValueKey('nav-group-assets')));
    await tester.pumpAndSettle();
    expect(find.text('الأجهزة'), findsOneWidget);
    // With nothing left to show, the section is not drawn at all: a heading
    // that opens onto nothing is worse than no heading.
    expect(
      find.byKey(const ValueKey('nav-group-operations'), skipOffstage: false),
      findsNothing,
    );
    expect(find.text('أوامر الصيانة', skipOffstage: false), findsNothing);
  });

  testWidgets('a company whose activity is off gets no screen at all', (tester) async {
    await _pump(tester, const []);

    for (final section in ['operations', 'assets', 'insights']) {
      final header = find.byKey(ValueKey('nav-group-$section'), skipOffstage: false);
      if (header.evaluate().isNotEmpty) {
        await tester.ensureVisible(header);
        await tester.pumpAndSettle();
        await tester.tap(header);
        await tester.pumpAndSettle();
      }
      expect(find.text('أوامر الصيانة', skipOffstage: false), findsNothing);
      expect(find.text('الأجهزة', skipOffstage: false), findsNothing);
    }
    // The program's own menu is untouched by an activity being off.
    expect(find.byKey(const ValueKey('nav-group-inventory')), findsOneWidget);
  });

  testWidgets('an activity form keeps its own title in the top bar', (tester) async {
    final router = await _pump(tester, _offered);

    router.go('/addons/maintenance/new-order');
    await tester.pumpAndSettle();

    // The top bar names the form, not the first entry of the menu.
    expect(find.text('أمر صيانة جديد'), findsOneWidget);
    expect(find.text('لوحة التحكم'), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
