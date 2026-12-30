import 'dart:io';

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/inventory_reports_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';
import '../support/golden_tolerance.dart';

/// The report screen as a person sees it, so the three export buttons can be
/// looked at instead of assumed: CSV, Excel and PDF beside each other on one
/// line, in Arabic, with the report's own filters next to them.
class _ExportApi extends ApiClient {
  _ExportApi()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => const [
    {'id': 'wh-1', 'code': 'MAIN', 'nameEn': 'Main store', 'nameAr': 'المخزن الرئيسي'},
    {'id': 'wh-2', 'code': 'BR2', 'nameEn': 'Second store', 'nameAr': 'المخزن الثاني'},
  ];

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/inventory/reports') {
      return {
        'capabilities': {'pdf': false},
        'reports': [
          {
            'slug': 'balance-by-warehouse',
            'titleEn': 'Balance by warehouse',
            'titleAr': 'الرصيد حسب المخزن',
            'filters': ['warehouseId', 'itemId', 'categoryId'],
          },
        ],
      };
    }
    return {
      'slug': 'balance-by-warehouse',
      'rows': [
        {
          'warehouseCode': 'MAIN',
          'warehouseNameEn': 'Main store',
          'warehouseNameAr': 'المخزن الرئيسي',
          'itemCode': 'I-1',
          'itemNameAr': 'صنف أول',
          'quantity': '125.5000',
        },
        {
          'warehouseCode': 'BR2',
          'warehouseNameEn': 'Second store',
          'warehouseNameAr': 'المخزن الثاني',
          'itemCode': 'I-2',
          'itemNameAr': 'صنف ثان',
          'quantity': '7.0000',
        },
      ],
      'totals': {'quantity': '132.5000'},
      'total': 2,
      'hasMore': false,
    };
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
  allowNearEnoughGoldens('test/screenshots/export_buttons_picture_test.dart');

  setUpAll(_loadFonts);

  testWidgets('the export buttons draw beside the report filters', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1500, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_ExportApi()),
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
          home: const Scaffold(body: InventoryReportsScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('تصدير CSV'), findsOneWidget);
    expect(find.text('Excel'), findsOneWidget);
    expect(find.text('PDF'), findsOneWidget);
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('export_buttons_ar.png'),
    );
  });
}
