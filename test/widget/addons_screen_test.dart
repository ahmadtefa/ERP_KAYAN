import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/error/failure.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/plugins/presentation/screens/addons_screen.dart';
import 'package:erp_kayan/features/plugins/presentation/screens/plugin_screen_page.dart';
import 'package:erp_kayan/features/settings/presentation/screens/settings_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'test_harness.dart';

/// The add-ons endpoints, in memory: an add-on that is installed but off, the
/// screens route that answers only while it is on, and the two answers an
/// activation can produce.
class _AddonsApi extends ApiClient {
  _AddonsApi()
    : super(AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'), FakeTokenStore());

  static const company = '3f1c2a9e-8b4d-4c1a-9e77-2d5b6a0c1f34';
  static const refusal =
      'مفتاح الإضافة ده اتعمل لشركة تانية. الإصلاح: اطلب من المورّد مفتاح باسم الشركة اللي إنت داخل عليها.';

  bool enabled = false;
  int activations = 0;
  Map<String, dynamic>? lastBody;
  final List<String> calls = [];

  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async {
    calls.add(path);
    if (path == '/plugins') {
      return [
        {
          'id': 'maintenance',
          'nameAr': 'الصيانة',
          'nameEn': 'Maintenance',
          'version': '1.0.0',
          'coreMin': '1.0.0',
          'isActive': true,
          'installedAt': '2026-12-13T00:00:00.000Z',
          'requires': <String>[],
          'screens': 17,
          'companies': [
            {
              'companyId': company,
              'enabled': enabled,
              'expiresAt': enabled ? '2027-03-31T00:00:00.000Z' : null,
            },
          ],
        },
      ];
    }
    if (path.startsWith('/plugins/maintenance/')) {
      return [
        {'id': 'row-1', 'number': 'SP-2026-00001', 'status': 'OPEN'},
      ];
    }
    if (path == '/plugins/screens') {
      // Exactly what the program offers: nothing until the add-on is on.
      if (!enabled) return const [];
      return [
        for (var i = 0; i < 17; i++)
          {
            'pluginId': 'maintenance',
            'pluginNameAr': 'الصيانة',
            'id': 'screen-$i',
            'titleAr': 'شاشة $i',
            'type': 'list',
            'endpoint': 'orders',
            'permission': null,
          },
      ];
    }
    throw StateError('unexpected list path $path');
  }

  @override
  Future<Map<String, dynamic>> post(
    String path, {
    Object? body,
    String? idempotencyKey,
  }) async {
    calls.add(path);
    if (path == '/plugins/maintenance/activate') {
      activations++;
      lastBody = body is Map<String, dynamic> ? body : Map<String, dynamic>.from(body as Map);
      final key = '${lastBody!['key']}';
      if (key.startsWith('KYNP1.WRONG')) {
        throw const ApiFailure(refusal, statusCode: 400, code: 'PLUGIN_KEY_WRONG_COMPANY');
      }
      enabled = true;
      return {'id': 'maintenance', 'companyId': '${lastBody!['companyId']}'};
    }
    if (path == '/plugins/maintenance/deactivate') {
      enabled = false;
      return {'id': 'maintenance', 'companyId': '${(body as Map)['companyId']}'};
    }
    throw StateError('unexpected post path $path');
  }
}

const _user = AppUser(
  id: 'user',
  username: 'owner',
  fullName: 'Owner',
  companyId: _AddonsApi.company,
  isSuperAdmin: true,
);

Future<_AddonsApi> _pump(WidgetTester tester) async {
  tester.view.physicalSize = const Size(1500, 1600);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final api = _AddonsApi();
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(api),
        currentUserProvider.overrideWithValue(_user),
      ],
      child: MaterialApp(
        locale: const Locale('en'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const Scaffold(body: AddonsScreen()),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return api;
}

void main() {
  testWidgets('the screen shows the company id, the installed add-on and its state', (tester) async {
    final api = await _pump(tester);

    // (1) the company id, whole, in a selectable field, with a copy button
    expect(find.widgetWithText(SelectableText, _AddonsApi.company), findsOneWidget);
    expect(find.widgetWithText(OutlinedButton, 'Copy company id'), findsOneWidget);

    // (2) the installed add-on with its state and version, and no key entered yet
    // Once in the installed list and once in the add-on picker.
    expect(find.textContaining('Maintenance (maintenance)'), findsWidgets);
    expect(find.textContaining('Version: 1.0.0'), findsOneWidget);
    expect(find.textContaining('Off for this company'), findsOneWidget);
    // The screens themselves are the menu's job now: this screen turns the
    // add-on on and does not draw a button per screen.
    expect(find.byType(ActionChip), findsNothing);
    // (4) the key box and the button exist before anything is pressed
    expect(find.widgetWithText(TextField, 'Activity key'), findsOneWidget);
    expect(find.widgetWithText(FilledButton, 'Turn on'), findsOneWidget);
    expect(api.activations, 0);
  });

  testWidgets('a pasted key activates the add-on and its screens appear', (tester) async {
    final api = await _pump(tester);

    await tester.enterText(
      find.widgetWithText(TextField, 'Activity key'),
      'KYNP1.eyJ2IjoxfQ.signature',
    );
    await tester.tap(find.widgetWithText(FilledButton, 'Turn on'));
    await tester.pumpAndSettle();

    // The screen hands the key and the company id to the endpoint, unchanged.
    expect(api.activations, 1);
    expect(api.lastBody!['companyId'], _AddonsApi.company);
    expect(api.lastBody!['key'], 'KYNP1.eyJ2IjoxfQ.signature');

    // Success is stated, the state changes, and the add-on's screens are now
    // offered by the program for this company.
    expect(find.textContaining('The activity maintenance is on for this company'), findsOneWidget);
    expect(find.textContaining('On for this company'), findsOneWidget);
    // And it says where the work now lives, in the add-on's own name.
    expect(
      find.textContaining('“Maintenance” screens are in the menu, inside inventory, insights and sales'),
      findsOneWidget,
    );
    // The key box is emptied so the key does not sit on screen.
    expect(tester.widget<TextField>(find.widgetWithText(TextField, 'Activity key')).controller!.text, '');
    // Turning it off is offered once it is on.
    expect(find.widgetWithText(TextButton, 'Turn off'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('a refused key shows the server words and changes nothing', (tester) async {
    final api = await _pump(tester);

    await tester.enterText(
      find.widgetWithText(TextField, 'Activity key'),
      'KYNP1.WRONG.signature',
    );
    await tester.tap(find.widgetWithText(FilledButton, 'Turn on'));
    await tester.pumpAndSettle();

    // (4) the refusal, in the server's own words, including how to fix it.
    expect(find.text(_AddonsApi.refusal), findsOneWidget);
    expect(find.textContaining('Off for this company'), findsOneWidget);
    expect(find.widgetWithText(TextButton, 'Turn off'), findsNothing);
    // The key stays in the box so it can be corrected rather than retyped.
    expect(
      tester.widget<TextField>(find.widgetWithText(TextField, 'Activity key')).controller!.text,
      'KYNP1.WRONG.signature',
    );
    expect(api.enabled, isFalse);
    expect(tester.takeException(), isNull);
  });

  testWidgets('the owner reaches the add-ons screen from the settings card', (tester) async {
    tester.view.physicalSize = const Size(1500, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final api = _AddonsApi();
    final router = GoRouter(
      initialLocation: '/settings',
      routes: [
        GoRoute(path: '/settings', builder: (_, _) => const Scaffold(body: SettingsScreen())),
        GoRoute(path: '/settings/addons', builder: (_, _) => const AddonsScreen()),
      ],
    );
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(api),
          currentUserProvider.overrideWithValue(_user),
        ],
        child: MaterialApp.router(
          locale: const Locale('en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          routerConfig: router,
        ),
      ),
    );
    await tester.pumpAndSettle();

    final card = find.widgetWithText(ListTile, 'Company activity');
    expect(card, findsOneWidget, reason: 'the settings screen must offer the add-ons card');
    await tester.ensureVisible(card);
    await tester.tap(card);
    await tester.pumpAndSettle();

    expect(find.byType(AddonsScreen), findsOneWidget);
    expect(find.widgetWithText(SelectableText, _AddonsApi.company), findsOneWidget);
  });

  testWidgets('the add-ons screen draws no screen buttons, and a screen opens on its own address', (tester) async {
    final api = _AddonsApi();
    api.enabled = true;
    tester.view.physicalSize = const Size(1500, 2000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final router = GoRouter(
      initialLocation: '/settings/addons',
      routes: [
        GoRoute(path: '/settings/addons', builder: (_, _) => const AddonsScreen()),
        GoRoute(
          path: '/addons/:plugin/:screen',
          builder: (_, state) => AddonScreenGate(
            pluginId: state.pathParameters['plugin']!,
            screenId: state.pathParameters['screen']!,
          ),
        ),
      ],
    );
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(api),
          currentUserProvider.overrideWithValue(_user),
        ],
        child: MaterialApp.router(
          locale: const Locale('en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          routerConfig: router,
        ),
      ),
    );
    await tester.pumpAndSettle();

    // An enabled add-on offers seventeen screens, and none of them is a button
    // on this screen: the menu carries them under the add-on's name.
    expect(find.byType(ActionChip), findsNothing);

    router.go('/addons/maintenance/screen-0');
    await tester.pumpAndSettle();

    expect(find.byType(PluginScreenPage), findsOneWidget);
    expect(find.byType(AddonsScreen), findsNothing);
    expect(router.state.uri.path, '/addons/maintenance/screen-0');
  });

  testWidgets('an address for a screen the company does not have goes back with the reason', (tester) async {
    final api = _AddonsApi();
    tester.view.physicalSize = const Size(1500, 2000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final router = GoRouter(
      initialLocation: '/settings/addons',
      routes: [
        GoRoute(path: '/settings/addons', builder: (_, _) => const AddonsScreen()),
        GoRoute(
          path: '/addons/:plugin/:screen',
          builder: (_, state) => AddonScreenGate(
            pluginId: state.pathParameters['plugin']!,
            screenId: state.pathParameters['screen']!,
          ),
        ),
      ],
    );
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(api),
          currentUserProvider.overrideWithValue(_user),
        ],
        child: MaterialApp.router(
          locale: const Locale('en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          routerConfig: router,
        ),
      ),
    );
    await tester.pumpAndSettle();

    router.go('/addons/maintenance/no-such-screen');
    await tester.pumpAndSettle();

    // Back on the add-ons screen, with the reason on screen.
    expect(find.byType(AddonsScreen), findsOneWidget);
    expect(find.byType(PluginScreenPage), findsNothing);
    expect(
      find.textContaining('not available to the company'),
      findsOneWidget,
      reason: 'the person must be told why the screen did not open',
    );
  });

  testWidgets('an empty key is refused on the screen without calling the server', (tester) async {
    final api = await _pump(tester);

    await tester.tap(find.widgetWithText(FilledButton, 'Turn on'));
    await tester.pumpAndSettle();

    expect(find.text('Paste the activity key first.'), findsOneWidget);
    expect(api.activations, 0);
  });
}
