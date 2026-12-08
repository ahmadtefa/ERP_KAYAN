import 'package:erp_kayan/core/json/json_utils.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/plugins/data/plugins_data_source.dart';
import 'package:erp_kayan/features/plugins/domain/plugin_screen.dart';
import 'package:erp_kayan/features/plugins/presentation/providers/plugins_providers.dart';
import 'package:erp_kayan/features/plugins/presentation/screens/plugins_admin_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

/// The owner's add-ons screen.
///
/// What these cover: the screen offers installing only to the owner (the
/// server is still the authority, but a button the server will refuse is a
/// lie), an installed add-on shows which companies it is enabled for, and
/// removing it asks first whether the data goes with it - because one of those
/// two answers cannot be undone.
class _FakePlugins implements PluginsDataSource {
  _FakePlugins({this.installed = const []});

  final List<Json> installed;
  String? removedId;
  bool? removedDropData;

  @override
  Future<List<Json>> fetchInstalled() async => installed;

  @override
  Future<Json> reconcile() async => const {};

  @override
  Future<Json> remove(String pluginId, {bool dropData = false}) async {
    removedId = pluginId;
    removedDropData = dropData;
    return const {};
  }

  @override
  Future<List<PluginScreen>> fetchScreens() async => const [];

  @override
  Future<List<Json>> fetchRows(PluginScreen screen, {Map<String, dynamic>? query}) async => const [];

  @override
  Future<Json> inspect(String packageBase64) async => const {};

  @override
  Future<Json> install(String packageBase64) async => const {};

  @override
  Future<Json> activate(String pluginId, String companyId, String key) async => const {};

  @override
  Future<Json> deactivate(String pluginId, String companyId) async => const {};

  @override
  Future<Json> submit(PluginScreen screen, Map<String, dynamic> body) async => const {};
}

AppUser _user({required bool owner}) => AppUser(
  id: 'u1',
  username: 'owner',
  fullName: 'صاحب البرنامج',
  companyId: 'company-a',
  isSuperAdmin: owner,
);

Future<void> _pump(WidgetTester tester, {required bool owner, required _FakePlugins plugins}) async {
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        currentUserProvider.overrideWith((ref) => _user(owner: owner)),
        pluginsDataSourceProvider.overrideWithValue(plugins),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const Scaffold(body: PluginsAdminScreen()),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  final installed = <Json>[
    {
      'id': 'manufacturing',
      'nameAr': 'التصنيع',
      'nameEn': 'Manufacturing',
      'version': '1.0.0',
      'coreMin': '1.0.0',
      'isActive': true,
      'requires': <String>[],
      'screens': 2,
      'companies': [
        {'companyId': 'company-a', 'enabled': true, 'expiresAt': null},
        {'companyId': 'company-b', 'enabled': false, 'expiresAt': null},
      ],
    },
  ];

  testWidgets('someone who is not the owner is told why, and is not offered the install button', (tester) async {
    await _pump(tester, owner: false, plugins: _FakePlugins(installed: installed));

    expect(find.textContaining('من صلاحيات صاحب البرنامج فقط'), findsOneWidget);
    expect(find.text('تركيب إضافة'), findsNothing);
  });

  testWidgets('the owner sees each add-on, its version and which companies it runs for', (tester) async {
    await _pump(tester, owner: true, plugins: _FakePlugins(installed: installed));

    expect(find.text('تركيب إضافة'), findsOneWidget);
    expect(find.text('التصنيع — 1.0.0'), findsOneWidget);
    expect(find.textContaining('مفعّلة'), findsOneWidget);
    expect(find.textContaining('موقوفة'), findsOneWidget);
  });

  testWidgets('removing asks whether the add-on data goes too, and keeps it when told to', (tester) async {
    final plugins = _FakePlugins(installed: installed);
    await _pump(tester, owner: true, plugins: plugins);

    await tester.tap(find.text('إزالة'));
    await tester.pumpAndSettle();

    expect(find.textContaining('بياناتها في قاعدة بيانات منفصلة'), findsOneWidget);
    await tester.tap(find.text('إزالة والاحتفاظ بالبيانات'));
    await tester.pumpAndSettle();

    expect(plugins.removedId, 'manufacturing');
    expect(plugins.removedDropData, isFalse);
    expect(find.textContaining('البيانات محفوظة'), findsOneWidget);
  });

  testWidgets('with nothing installed the owner is told how to start', (tester) async {
    await _pump(tester, owner: true, plugins: _FakePlugins());

    expect(find.textContaining('مفيش إضافات مركبة'), findsOneWidget);
  });
}
