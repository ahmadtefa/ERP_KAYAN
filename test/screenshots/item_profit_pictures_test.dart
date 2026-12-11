import 'dart:convert';
import 'dart:io';

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/reports/presentation/reports_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// The item profit report drawn from what the server actually answered.
///
/// `test/fixtures/item-profit.json` is a dump of a real run: two items that
/// earned (sugar 50%, tea 40%) and one that sold below its cost (coffee -60%).
class _ProfitApi extends ApiClient {
  _ProfitApi()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => const [];

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path.contains('item-profit')) {
      return jsonDecode(File('test/fixtures/item-profit.json').readAsStringSync())
          as Map<String, dynamic>;
    }
    return <String, dynamic>{};
  }
}

Future<void> _loadFonts() async {
  final loader = FontLoader('IBMPlexSansArabic');
  for (final weight in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
    loader.addFont(
      Future.value(ByteData.sublistView(
        File('assets/fonts/IBMPlexSansArabic-$weight.ttf').readAsBytesSync(),
      )),
    );
  }
  await loader.load();
  await (FontLoader('MaterialIcons')
        ..addFont(Future.value(
          ByteData.sublistView(File(materialIconsFontPath).readAsBytesSync()),
        )))
      .load();
}

void main() {
  setUpAll(_loadFonts);

  testWidgets('the item profit report', (tester) async {
    tester.view.physicalSize = const Size(1500, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_ProfitApi()),
          currentUserProvider.overrideWithValue(
            const AppUser(
              id: 'u',
              username: 'u',
              fullName: 'User',
              companyId: 'c',
              permissions: [
                'reports.read',
                'reports.item-profit.read',
                'inventory.cost.read',
              ],
            ),
          ),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const ReportsScreen(initialTab: 'item-profit'),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('item_profit_report.png'),
    );
  });
}
