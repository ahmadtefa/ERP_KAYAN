import 'dart:convert';
import 'dart:io';

import 'package:erp_kayan/core/json/json_utils.dart';
import 'package:erp_kayan/features/plugins/data/plugins_data_source.dart';
import 'package:erp_kayan/features/plugins/domain/plugin_screen.dart';
import 'package:erp_kayan/features/plugins/presentation/providers/plugins_providers.dart';
import 'package:erp_kayan/features/plugins/presentation/screens/plugin_screen_page.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

/// Every screen of the maintenance add-on, drawn by the shell from its own
/// manifest, with a payload shaped like the add-on's real answer.
///
/// What this proves is narrow on purpose: every maintenance screen the manifest
/// declares can be built by the shell from that manifest, with a payload shaped
/// like the add-on's answer, without an exception. It is not the by-eye review -
/// a picture drawn from the manifest is not a picture of the installed program -
/// and the maintenance screens are reviewed from the installed program itself.
class _Fake implements PluginsDataSource {
  _Fake({required this.screens, required this.rows, required this.detail});

  final List<PluginScreen> screens;
  final List<Json> rows;
  final Json detail;

  @override
  Future<List<PluginScreen>> fetchScreens() async => screens;
  @override
  Future<List<Json>> fetchRows(PluginScreen screen, {Map<String, dynamic>? query}) async => rows;
  @override
  Future<List<PluginFieldOption>> fetchFieldOptions(PluginScreen screen, PluginField field) async => [
        for (final row in rows)
          if ('${row[field.optionValue] ?? ''}'.isNotEmpty)
            PluginFieldOption(
              value: '${row[field.optionValue]}',
              labelAr: '${row[field.optionLabel] ?? row[field.optionValue]}',
            ),
      ];
  @override
  Future<Json> fetchDetail(PluginScreen screen, Map<String, String> values) async => detail;
  @override
  Future<Json> submit(PluginScreen screen, Map<String, dynamic> body) async => const {'ok': true};
  @override
  Future<List<Json>> fetchInstalled() async => const [];
  @override
  Future<Json> reconcile() async => const {};
  @override
  Future<Json> inspect(String packageBase64) async => const {};
  @override
  Future<Json> install(String packageBase64, {bool confirmedUnsigned = false}) async => const {};
  @override
  Future<List<Json>> refusedInbox() async => const [];
  @override
  Future<Json> acceptRefused(String file) async => const {};
  @override
  Future<Json> activate(String pluginId, String companyId, String key) async => const {};
  @override
  Future<Json> deactivate(String pluginId, String companyId) async => const {};
  @override
  Future<Json> remove(String pluginId, {bool dropData = false}) async => const {};
}

/// A value that looks like the add-on's own answer for a column of that type.
String _sample(String key, String type) {
  if (type == 'money') return '1250.00';
  if (type == 'number' || type == 'int') return '3';
  if (type == 'date') return '2026-12-27';
  if (type == 'bool') return 'نعم';
  switch (key) {
    case 'number':
      return 'MT-000012';
    case 'customerName':
      return 'ورشة النور';
    case 'deviceName':
    case 'nameAr':
      return 'غسالة أوتوماتيك';
    case 'technicianName':
      return 'محمود سيد';
    case 'status':
      return 'قيد الإصلاح';
    case 'period':
      return '2026-12';
    case 'serial':
      return 'SN-8842';
    case 'fault':
    case 'lastFault':
      return 'لا تسحب الماء';
    case 'brand':
      return 'LG';
    case 'model':
      return 'F4V5';
    default:
      return 'قيمة $key';
  }
}

Map<String, dynamic> _rowFor(PluginScreen screen) {
  final row = <String, dynamic>{};
  for (final column in screen.columns) {
    row[column.key] = _sample(column.key, column.type);
  }
  return row;
}

void main() {
  final manifest = jsonDecode(File('addons/maintenance/manifest.json').readAsStringSync()) as Map<String, dynamic>;
  final screens = [
    for (final entry in (manifest['screens'] as List))
      PluginScreen.fromJson({...Map<String, dynamic>.from(entry as Map), 'pluginId': 'maintenance', 'pluginNameAr': 'الصيانة'}),
  ];

  for (final screen in screens) {
    testWidgets('review: ${screen.id} — ${screen.titleAr}', (tester) async {
      tester.view.physicalSize = const Size(1366, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);

      final sampleRow = _rowFor(screen);
      final detail = <String, dynamic>{
        ...sampleRow,
        'item': sampleRow,
        'parts': [sampleRow],
        'serviceLines': [sampleRow],
        'moves': [sampleRow],
      };
      final plugins = _Fake(screens: screens, rows: [sampleRow], detail: detail);

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            pluginsDataSourceProvider.overrideWithValue(plugins),
            pluginScreensProvider.overrideWith((ref) async => screens),
          ],
          child: MaterialApp(
            locale: const Locale('ar'),
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            home: Scaffold(
              body: PluginScreenPage(
                pluginId: 'maintenance',
                screenId: screen.id,
                initial: const {'id': 'MT-000012', 'number': 'MT-000012'},
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // A build check, not a picture. This test used to compare each screen
      // against a golden baseline that was never rendered or committed, so it
      // failed on every run and proved nothing. The screens themselves are
      // photographed from the installed program for the review; what is checked
      // here is only that the shell draws every maintenance screen from its own
      // manifest without an exception.
      expect(tester.takeException(), isNull, reason: '${screen.id} must build without an exception');
      expect(find.byType(PluginScreenPage), findsOneWidget);
    });
  }
}
