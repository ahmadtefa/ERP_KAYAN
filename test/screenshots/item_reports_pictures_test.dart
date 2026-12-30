import 'dart:convert';
import 'dart:io';
import 'package:flutter/services.dart';

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/inventory_reports_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';
import '../support/golden_tolerance.dart';

/// The two item reports drawn from what the server actually answered.
///
/// The rows in `test/fixtures/item-card.json` and `item-movement.json` are a
/// dump of a real run over an item with three movements: ten in at sixty, four
/// out, six in. The card's running balance must read 10, 6, 12 and close on the
/// twelve the shop holds, and the movement list must name the same three
/// documents.
class _ItemReportsApi extends ApiClient {
  _ItemReportsApi()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  Map<String, dynamic> _fixture(String name) =>
      jsonDecode(File('test/fixtures/$name.json').readAsStringSync())
          as Map<String, dynamic>;

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => const [];

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/inventory/reports') {
      return {
        'reports': [
          {
            'slug': 'item-card',
            'titleEn': 'Item card',
            'titleAr': 'بطاقة الصنف',
            'filters': ['itemId', 'warehouseId', 'from', 'to'],
            'requires': ['itemId'],
          },
          {
            'slug': 'item-movement',
            'titleEn': 'Item movement',
            'titleAr': 'حركة الصنف',
            'filters': ['itemId', 'warehouseId', 'from', 'to'],
            'requires': ['itemId'],
          },
        ],
      };
    }
    if (path.endsWith('/item-card')) return _fixture('item-card');
    if (path.endsWith('/item-movement')) return _fixture('item-movement');
    return {'rows': const []};
  }
}

/// Arabic only draws in a test after its font is loaded; without it the
/// screenshot is a row of empty boxes. The icons need their font too.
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
  allowNearEnoughGoldens('test/screenshots/item_reports_pictures_test.dart');

  setUpAll(_loadFonts);

  for (final slug in ['item-card', 'item-movement']) {
    testWidgets('$slug draws the item it was opened on', (tester) async {
      tester.view.physicalSize = const Size(1500, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final api = _ItemReportsApi();
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            apiClientProvider.overrideWithValue(api),
            currentUserProvider.overrideWithValue(
              const AppUser(
                id: 'u',
                username: 'u',
                fullName: 'User',
                companyId: 'c',
                permissions: ['inventory.stock.read', 'inventory.export'],
              ),
            ),
          ],
          child: MaterialApp(
            theme: AppTheme.light(),
            locale: const Locale('ar'),
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            home: Scaffold(
              body: InventoryReportsScreen(
                initialReportSlug: slug,
                initialItemId: '55555555-5555-4555-8555-555555555501',
                initialItemLabel: 'I-1 - متحرك',
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('item_reports_$slug.png'),
      );
    });
  }
}
