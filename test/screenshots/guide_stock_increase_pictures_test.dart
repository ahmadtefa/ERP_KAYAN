import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/accounting/presentation/screens/opening_balances_screen.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/stock_documents_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/stock_takes_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// The screens a shopkeeper needs when the shelves hold more than the records
/// say, and there is no purchase invoice behind the difference: stock
/// documents (an adjustment, a count, an opening balance), the opening balances
/// screen itself, and the count screen.
///
/// Synthetic data, no backend. The pictures are the guide's illustrations, so
/// every one is a whole screen at 1440 wide, never a cropped button.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/accounting/opening-balances') {
      return {
        'items': [
          {
            'id': 'ob-1',
            'documentNumber': 'OB-000001',
            'status': 'draft',
            'documentDate': '2026-12-01',
            'description': 'أرصدة أول المدة — جرد افتتاحي',
            'totalDebit': '145000.0000',
            'totalCredit': '145000.0000',
          },
          {
            'id': 'ob-2',
            'documentNumber': 'OB-000002',
            'status': 'posted',
            'documentDate': '2026-11-30',
            'description': 'أرصدة أول المدة — فرع الإسكندرية',
            'totalDebit': '82000.0000',
            'totalCredit': '82000.0000',
          },
        ],
      };
    }
    return <String, dynamic>{};
  }

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/inventory/warehouses') {
      return [
        {
          'id': 'wh-1',
          'code': 'MAIN-MAIN',
          'nameAr': 'المخزن الرئيسي',
          'nameEn': 'Main warehouse',
          'isActive': true,
          'isDefault': true,
        },
        {
          'id': 'wh-2',
          'code': 'BR01-MAIN',
          'nameAr': 'مخزن الفرع',
          'nameEn': 'Branch store',
          'isActive': true,
        },
      ];
    }
    if (path == '/inventory/items') {
      return [
        {
          'id': 'item-1',
          'code': 'IT-0042',
          'nameAr': 'سيراميك ٦٠×٦٠',
          'nameEn': 'Ceramic tile',
          'unit': 'متر',
          'isStockTracked': true,
        },
        {
          'id': 'item-2',
          'code': 'IT-0043',
          'nameAr': 'أسمنت أبيض',
          'nameEn': 'White cement',
          'unit': 'شيكارة',
          'isStockTracked': true,
        },
      ];
    }
    if (path == '/inventory/stock-documents') {
      return [
        {
          'id': 'doc-1',
          'documentNumber': 'ADJ-000004',
          'kind': 'ADJUSTMENT',
          'status': 'DRAFT',
          'documentDate': '2026-12-14',
          'toWarehouse': {'code': 'MAIN-MAIN', 'nameAr': 'المخزن الرئيسي'},
          'lineCount': 2,
        },
        {
          'id': 'doc-2',
          'documentNumber': 'CNT-000002',
          'kind': 'COUNT',
          'status': 'POSTED',
          'documentDate': '2026-12-10',
          'toWarehouse': {'code': 'MAIN-MAIN', 'nameAr': 'المخزن الرئيسي'},
          'lineCount': 12,
        },
        {
          'id': 'doc-3',
          'documentNumber': 'OB-000001',
          'kind': 'OPENING',
          'status': 'POSTED',
          'documentDate': '2026-12-01',
          'toWarehouse': {'code': 'MAIN-MAIN', 'nameAr': 'المخزن الرئيسي'},
          'lineCount': 40,
        },
      ];
    }
    if (path == '/accounting/opening-balances') {
      return [
        {
          'id': 'ob-1',
          'documentNumber': 'OB-000001',
          'status': 'draft',
          'documentDate': '2026-12-01',
          'description': 'أرصدة أول المدة — جرد افتتاحي',
        },
        {
          'id': 'ob-2',
          'documentNumber': 'OB-000002',
          'status': 'posted',
          'documentDate': '2026-11-30',
          'description': 'أرصدة أول المدة — فرع الإسكندرية',
        },
      ];
    }
    if (path == '/inventory/stock-takes') {
      return [
        {
          'id': 'take-1',
          'documentNumber': 'CNT-000003',
          'status': 'DRAFT',
          'documentDate': '2026-12-14',
          'warehouse': {'code': 'MAIN-MAIN', 'nameAr': 'المخزن الرئيسي'},
          'countedLines': 24,
          'differenceValue': '1450.0000',
        },
      ];
    }
    return const <Map<String, dynamic>>[];
  }
}

const _user = AppUser(
  id: 'user-1',
  username: 'owner',
  fullName: 'صاحب الشركة',
  companyId: 'company-1',
  branchId: 'branch-1',
  permissions: [
    'inventory.stock.read',
    'inventory.stock.adjust',
    'inventory.items.read',
    'inventory.warehouses.read',
    'inventory.cost.read',
    'accounting.openingbalances.read',
    'accounting.openingbalances.manage',
    'accounting.accounts.read',
  ],
);

Future<void> _fonts(WidgetTester tester) async {
  await tester.runAsync(() async {
    final loader = FontLoader('IBMPlexSansArabic');
    for (final w in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
      loader.addFont(
        Future.value(
          ByteData.sublistView(
            File('assets/fonts/IBMPlexSansArabic-$w.ttf').readAsBytesSync(),
          ),
        ),
      );
    }
    await loader.load();
    await (FontLoader('MaterialIcons')
          ..addFont(
            Future.value(
              ByteData.sublistView(
                File(materialIconsFontPath).readAsBytesSync(),
              ),
            ),
          ))
        .load();
  });
}

Future<void> _shoot(WidgetTester tester, GlobalKey key, String name) async {
  final boundary =
      key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  await tester.runAsync(() async {
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
    image.dispose();
  });
}

Future<GlobalKey> _pump(WidgetTester tester, Widget screen) async {
  await _fonts(tester);
  tester.view.physicalSize = const Size(1440, 1000);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final key = GlobalKey();
  // The boundary sits above the app, not around the screen: a dialog is drawn
  // in the app's overlay, so a boundary inside it would photograph the screen
  // behind the dialog and call it a dialog.
  await tester.pumpWidget(
    RepaintBoundary(
      key: key,
      child: ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_Api()),
          currentUserProvider.overrideWithValue(_user),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          locale: const Locale('ar'),
          home: Scaffold(body: screen),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return key;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('stock documents list', (tester) async {
    final key = await _pump(tester, const StockDocumentsScreen());
    await _shoot(tester, key, 'guide-stock-documents');
  });

  testWidgets('new stock document dialog', (tester) async {
    final key = await _pump(tester, const StockDocumentsScreen());
    await tester.tap(find.text('مستند جديد'));
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'guide-stock-document-new');
  });

  testWidgets('new stock document dialog, adjustment chosen', (tester) async {
    final key = await _pump(tester, const StockDocumentsScreen());
    await tester.tap(find.text('مستند جديد'));
    await tester.pumpAndSettle();
    // The kind the guide recommends for a shelf that holds more than the
    // records say: an adjustment, with the quantity written as it is.
    await tester.tap(find.text('جرد').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('تسوية').last);
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'guide-stock-document-adjustment');
  });

  testWidgets('opening balances', (tester) async {
    final key = await _pump(tester, const OpeningBalancesScreen());
    await _shoot(tester, key, 'guide-opening-balances');
  });

  testWidgets('stock takes', (tester) async {
    final key = await _pump(tester, const StockTakesScreen());
    await _shoot(tester, key, 'guide-stock-takes');
  });
}
