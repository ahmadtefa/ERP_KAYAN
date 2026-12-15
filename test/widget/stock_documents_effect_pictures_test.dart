import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/stock_documents_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// Pictures of the new stock document, before and after the screen was
/// simplified: the same draft, the same two scanned items, rendered twice.
///
/// The point of the picture is the bottom of the dialog. Before, one general
/// sentence described both buttons and nothing said what the chosen kind does.
/// After, the strip names what each press does with the figures typed so far,
/// and the notes sit with the rest of the document instead of under the items.

class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path.contains('warehouses')) {
      return [
        {
          'id': 'wh-1',
          'code': 'MAIN',
          'nameEn': 'Main store',
          'nameAr': 'المخزن الرئيسي',
          'isDefault': true,
        },
        {
          'id': 'wh-2',
          'code': 'BR2',
          'nameEn': 'Second store',
          'nameAr': 'المخزن الثاني',
          'isDefault': false,
        },
      ];
    }
    return const [];
  }

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {'items': <Object>[], 'total': 0};

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path.contains('by-barcode')) {
      final code = Uri.decodeComponent(path.split('/').last);
      final milk = code.startsWith('1');
      return {
        'item': {
          'id': milk ? 'it-1' : 'it-2',
          'code': milk ? 'MILK-1L' : 'SUGAR-1K',
          'nameEn': milk ? 'Milk 1L' : 'Sugar 1kg',
          'nameAr': milk ? 'حليب ١ لتر' : 'سكر ١ كجم',
          'unit': 'piece',
          'isStockTracked': true,
        },
        'unit': 'piece',
        'matched': 'item',
        'factor': '1',
      };
    }
    return const {'items': <Object>[], 'total': 0};
  }
}

final _key = GlobalKey();
const _user = AppUser(
  id: 'u',
  username: 'u',
  fullName: 'User',
  companyId: 'c',
  isSuperAdmin: true,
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

Future<void> _open(WidgetTester tester, {required bool ar}) async {
  tester.view.physicalSize = const Size(1500, 900);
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
        ],
        child: MaterialApp(
          theme: ThemeData(fontFamily: 'IBMPlexSansArabic'),
          locale: Locale(ar ? 'ar' : 'en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const Scaffold(body: StockDocumentsScreen()),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  await tester.tap(find.text(ar ? 'مستند جديد' : 'New document').first);
  await tester.pumpAndSettle();
}

Future<void> _scan(WidgetTester tester, String code) async {
  await tester.enterText(find.byKey(const ValueKey('stock-document-barcode')), code);
  await tester.pump();
  await tester.testTextInput.receiveAction(TextInputAction.done);
  await tester.pumpAndSettle();
}

/// Picks the second store in the open dialog's last store dropdown, so a
/// transfer picture shows two different stores - which is what a transfer is.
Future<void> _chooseSecondStore(WidgetTester tester, bool ar) async {
  await tester.tap(find.byType(DropdownButtonFormField<String>).last);
  await tester.pumpAndSettle();
  await tester.tap(find.text(ar ? 'المخزن الثاني' : 'Second store').last);
  await tester.pumpAndSettle();
}

void main() {
  for (final ar in [false, true]) {
    final tag = ar ? 'ar' : 'en';

    testWidgets('new stock document dialog, count, $tag', (tester) async {
      await _open(tester, ar: ar);
      // Two different items: one line of milk and one of sugar. There is no
      // total to print here, and the picture shows the summary not inventing
      // one.
      await _scan(tester, '1111');
      await _scan(tester, '2222');
      await _shot(tester, 'stock-documents-create-$tag');
    });
  }

  testWidgets('new stock document dialog, transfer between two stores, ar', (
    tester,
  ) async {
    await _open(tester, ar: true);
    await _scan(tester, '1111');
    // The kind changes what the document does; the strip has to follow it.
    await tester.tap(find.text('جرد').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('تحويل').last);
    await tester.pumpAndSettle();
    await _chooseSecondStore(tester, true);
    await _shot(tester, 'stock-documents-transfer-ar');
  });
}
