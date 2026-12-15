import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/data/presentation/providers/data_providers.dart'
    show exportCapabilitiesProvider, ExportCapabilities;
import 'package:erp_kayan/features/inventory/presentation/screens/items_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// Pictures of the item form, before and after its fields were put in the
/// blocks they belong to: the same item, the same opening quantity, rendered
/// twice.

class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async => {
    'state': 'ready',
    'branch': {'nameEn': 'Cairo branch', 'nameAr': 'فرع القاهرة'},
    'warehouse': {
      'id': 'w',
      'code': 'MAIN',
      'nameEn': 'Main warehouse',
      'nameAr': 'المخزن الرئيسي',
    },
    'warehouses': [
      {
        'id': 'w',
        'code': 'MAIN',
        'nameEn': 'Main warehouse',
        'nameAr': 'المخزن الرئيسي',
      },
    ],
  };

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path.contains('locations')) {
      return [
        {
          'id': 'loc-1',
          'warehouseId': 'w',
          'code': 'A-01',
          'nameEn': 'Aisle A',
          'nameAr': 'ممر أ',
          'isActive': true,
        },
      ];
    }
    if (path.contains('warehouses')) {
      return [
        {
          'id': 'w',
          'branchId': 'br',
          'code': 'MAIN',
          'nameEn': 'Main warehouse',
          'nameAr': 'المخزن الرئيسي',
          'isDefault': true,
        },
      ];
    }
    return const [];
  }

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {};
}

final _key = GlobalKey();

const _user = AppUser(
  id: 'u',
  username: 'u',
  fullName: 'Manager',
  companyId: 'c',
  branchId: 'br',
  permissions: [
    'inventory.items.create',
    'inventory.items.update',
    'inventory.cost.manage',
    'inventory.items.purchaseprice.manage',
    'inventory.items.saleprice.manage',
    'inventory.barcodes.manage',
  ],
);

Future<void> _fonts(WidgetTester tester) => tester.runAsync(() async {
  await (FontLoader('IBMPlexSansArabic')
        ..addFont(
          Future.value(
            ByteData.sublistView(
              File('assets/fonts/IBMPlexSansArabic-Regular.ttf').readAsBytesSync(),
            ),
          ),
        ))
      .load();
  await (FontLoader('MaterialIcons')
        ..addFont(
          Future.value(ByteData.sublistView(File(materialIconsFontPath).readAsBytesSync())),
        ))
      .load();
});

Future<void> _shot(WidgetTester tester, String name) async {
  final boundary = _key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  await tester.runAsync(() async {
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile(name).writeAsBytes(bytes!.buffer.asUint8List());
    image.dispose();
  });
}

Future<void> _openForm(WidgetTester tester, {required bool ar}) async {
  tester.view.physicalSize = const Size(1200, 1700);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await _fonts(tester);
  await tester.pumpWidget(
    RepaintBoundary(
      key: _key,
      child: ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_Api()),
          currentUserProvider.overrideWithValue(_user),
          appConfigProvider.overrideWithValue(
            AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
          ),
          exportCapabilitiesProvider.overrideWith((ref) async => ExportCapabilities.unknown),
        ],
        child: MaterialApp(
          theme: ThemeData(fontFamily: 'IBMPlexSansArabic'),
          locale: Locale(ar ? 'ar' : 'en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const Scaffold(body: ItemsScreen()),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  await tester.tap(find.text(ar ? 'صنف جديد' : 'New item').first);
  await tester.pumpAndSettle();

  // A real item typed in, so the picture shows the form as it is actually
  // used: a code, a name, and the opening quantity that posts on save.
  await tester.enterText(find.widgetWithText(TextField, ar ? 'الرمز' : 'Code'), 'MILK-1L');
  await tester.enterText(find.widgetWithText(TextField, ar ? 'الاسم (عربي)' : 'Name (English)'), ar ? 'حليب ١ لتر' : 'Milk 1L');
  await tester.pumpAndSettle();
}

void main() {
  for (final ar in [false, true]) {
    final tag = ar ? 'ar' : 'en';
    testWidgets('new item form, $tag', (tester) async {
      await _openForm(tester, ar: ar);
      await _shot(tester, 'items-form-$tag');
    });
  }
}
