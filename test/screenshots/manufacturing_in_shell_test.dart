import 'dart:io';

import 'package:erp_kayan/app/shell/erp_shell.dart';
import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/json/json_utils.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/accounting/presentation/providers/chart_of_accounts_providers.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/plugins/data/plugins_data_source.dart';
import 'package:erp_kayan/features/plugins/domain/plugin_screen.dart';
import 'package:erp_kayan/features/plugins/presentation/providers/plugins_providers.dart';
import 'package:erp_kayan/features/plugins/presentation/screens/plugin_screen_page.dart';
import 'package:erp_kayan/features/settings/presentation/providers/company_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../widget/test_harness.dart';
import 'screenshot_fixtures.dart';

/// The manufacturing add-on's screen *inside* the program: the same frame,
/// menu and header a person uses, with the add-on's own section in the menu.
///
/// This is the picture that answers "does it look like part of the program or
/// like something bolted on", which a screenshot of the screen alone cannot.
class _ShellApi extends ApiClient {
  _ShellApi()
    : super(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<Map<String, dynamic>> get(String path, {Map<String, dynamic>? query}) async =>
      {'blocked': false};

  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async =>
      {'blocked': false};
}

class _ManufacturingApi implements PluginsDataSource {
  @override
  Future<List<Json>> fetchRows(PluginScreen screen, {Map<String, dynamic>? query}) async =>
      screen.id == 'orders' ? _orderRows : const [];

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

const _owner = AppUser(
  id: '11111111-1111-1111-1111-111111111111',
  username: 'owner',
  fullName: 'مدير النظام',
  companyId: '22222222-2222-2222-2222-222222222222',
  branchId: '33333333-3333-3333-3333-333333333333',
  isSuperAdmin: true,
);

const _orderRows = <Json>[
  {
    'id': '8c7f1443',
    'number': 'PO-000001',
    'bomCode': 'BOM-1',
    'plannedQty': '10.0000',
    'producedQty': '9.0000',
    'wasteQty': '1.0000',
    'wastePercent': '10.0000',
    'unitCost': '11.1111',
    'status': 'COMPLETED',
    'journalNumber': 'JV-000001 / JV-000002',
  },
];

List<PluginScreen> _screens() => [
  PluginScreen.fromJson(const {
    'pluginId': 'manufacturing',
    'pluginNameAr': 'التصنيع',
    'id': 'boms',
    'titleAr': 'قوائم المواد',
    'type': 'list',
    'endpoint': 'boms',
  }),
  PluginScreen.fromJson(const {
    'pluginId': 'manufacturing',
    'pluginNameAr': 'التصنيع',
    'id': 'orders',
    'titleAr': 'أوامر الإنتاج',
    'type': 'list',
    'endpoint': 'orders',
    'columns': [
      {'key': 'number', 'labelAr': 'رقم الأمر'},
      {'key': 'bomCode', 'labelAr': 'قائمة المواد'},
      {'key': 'plannedQty', 'labelAr': 'الكمية المخططة', 'type': 'number'},
      {'key': 'producedQty', 'labelAr': 'الكمية المنتجة', 'type': 'number'},
      {'key': 'wasteQty', 'labelAr': 'الكمية الهالكة', 'type': 'number'},
      {'key': 'wastePercent', 'labelAr': 'نسبة الهالك %', 'type': 'number'},
      {'key': 'unitCost', 'labelAr': 'تكلفة الوحدة', 'type': 'money'},
      {
        'key': 'status',
        'labelAr': 'الحالة',
        'type': 'status',
        'labels': {'OPEN': 'مفتوح', 'COMPLETED': 'مكتمل'},
      },
      {'key': 'journalNumber', 'labelAr': 'القيد'},
    ],
  }),
];

Future<void> _loadFonts() async {
  final loader = FontLoader('IBMPlexSansArabic');
  for (final weight in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
    final bytes = await File('assets/fonts/IBMPlexSansArabic-$weight.ttf').readAsBytes();
    loader.addFont(Future.value(ByteData.sublistView(bytes)));
  }
  await loader.load();

  final roots = <String>{
    ?Platform.environment['FLUTTER_ROOT'],
    for (final part in (Platform.environment['PATH'] ?? '').split(Platform.isWindows ? ';' : ':'))
      if (part.isNotEmpty) File(part).parent.path,
  };
  File? icons;
  for (final root in roots) {
    final candidate = File('$root/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf');
    if (await candidate.exists()) {
      icons = candidate;
      break;
    }
  }
  if (icons == null) {
    throw StateError('Flutter SDK MaterialIcons font is required for screenshot tests');
  }
  final iconLoader = FontLoader('MaterialIcons')
    ..addFont(Future.value(ByteData.sublistView(await icons.readAsBytes())));
  await iconLoader.load();
}

Future<void> _pumpShell(WidgetTester tester) async {
  tester.view.physicalSize = const Size(1440, 900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  const route = '/addons/manufacturing/orders';
  final router = GoRouter(
    initialLocation: route,
    routes: [
      GoRoute(
        path: route,
        builder: (context, state) => const ErpShell(
          currentPath: route,
          child: PluginScreenPage(pluginId: 'manufacturing', screenId: 'orders'),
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
        currentUserProvider.overrideWithValue(_owner),
        pluginsDataSourceProvider.overrideWithValue(_ManufacturingApi()),
        pluginScreensProvider.overrideWith((ref) async => _screens()),
        chartOfAccountsProvider.overrideWith(FakeChartOfAccountsController.new),
        companyProfileProvider.overrideWith(FakeCompanyProfileController.new),
        branchesProvider.overrideWith(FakeBranchesController.new),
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

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(_loadFonts);

  testWidgets('screenshot: the add-on screen inside the program', (tester) async {
    await _pumpShell(tester);

    // Open the add-on's section so its own screens are visible in the menu
    // beside the core sections, the way a person sees them while working.
    await tester.tap(find.byKey(const ValueKey('nav-group-addons')));
    await tester.pumpAndSettle();

    // The add-on's own heading and entries are in the menu beside the core
    // sections, which is what makes it part of the program rather than a page
    // that happens to be reachable. The shell draws its navigation in more
    // than one form (column and rail), so the section label may appear twice.
    expect(find.text('الإضافات'), findsWidgets);
    expect(find.text('أوامر الإنتاج'), findsWidgets);
    expect(find.text('PO-000001'), findsOneWidget);

    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/manufacturing_in_shell_ar.png'),
    );
  });
}
