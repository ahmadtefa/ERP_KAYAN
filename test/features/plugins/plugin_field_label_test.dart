import 'package:erp_kayan/core/json/json_utils.dart';
import 'package:erp_kayan/features/plugins/data/plugins_data_source.dart';
import 'package:erp_kayan/features/plugins/domain/plugin_screen.dart';
import 'package:erp_kayan/features/plugins/presentation/providers/plugins_providers.dart';
import 'package:erp_kayan/features/plugins/presentation/screens/plugin_screen_page.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

/// The label a field carries sits above the field, at the same distance,
/// whether the field is empty, filled or focused.
///
/// Material's floating label used to draw it differently in each state: an empty
/// dense field showed the label inside the box as a placeholder, and a filled
/// one floated it up onto the border with no gap cut for it, so the same field
/// looked like two different things on the same screen. The pictures of the
/// installed program caught it on «صرف مستلزمات للدورة».
class _Fake implements PluginsDataSource {
  @override
  Future<List<PluginScreen>> fetchScreens() async => const [];
  @override
  Future<List<Json>> fetchRows(PluginScreen screen, {Map<String, dynamic>? query}) async => const [];
  @override
  Future<List<PluginFieldOption>> fetchFieldOptions(PluginScreen screen, PluginField field) async => const [];
  @override
  Future<Json> fetchDetail(PluginScreen screen, Map<String, String> values) async => const {};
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

PluginScreen _formScreen() => PluginScreen.fromJson({
      'id': 'issue-supply',
      'pluginId': 'agriculture',
      'titleAr': 'صرف مستلزمات للدورة',
      'type': 'form',
      'endpoint': 'cycles/supplies',
      'fields': [
        {'key': 'cycleNumber', 'labelAr': 'رقم الدورة', 'type': 'text', 'required': true},
        {'key': 'movedOn', 'labelAr': 'تاريخ الصرف', 'type': 'date'},
      ],
    });

void main() {
  testWidgets('a label sits above its field at one distance in every state', (tester) async {
    final screen = _formScreen();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          pluginsDataSourceProvider.overrideWithValue(_Fake()),
          pluginScreensProvider.overrideWith((ref) async => [screen]),
        ],
        child: MaterialApp(
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(
            body: PluginScreenPage(
              pluginId: 'agriculture',
              screenId: 'issue-supply',
              // The cycle number starts filled; the date starts empty. That is
              // the pair that used to be drawn two different ways.
              initial: const {'cycleNumber': 'AG-000001'},
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    double gapFor(String label, String fieldKey) {
      final labelRect = tester.getRect(find.text(label));
      final fieldRect = tester.getRect(find.byKey(ValueKey('plugin-field-$fieldKey')));
      expect(labelRect.bottom, lessThanOrEqualTo(fieldRect.top),
          reason: '«$label» must sit above its field, not on its border');
      return fieldRect.top - labelRect.bottom;
    }

    final filledGap = gapFor('رقم الدورة *', 'cycleNumber');
    final emptyGap = gapFor('تاريخ الصرف', 'movedOn');
    expect(filledGap, closeTo(emptyGap, 0.5),
        reason: 'an empty field and a filled one must sit the same distance from their label');

    await tester.tap(find.byKey(const ValueKey('plugin-field-cycleNumber')));
    await tester.pumpAndSettle();
    expect(gapFor('رقم الدورة *', 'cycleNumber'), closeTo(filledGap, 0.5),
        reason: 'a focused field must not move its label');
  });
}
