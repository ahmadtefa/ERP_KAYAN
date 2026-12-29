import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/providers/invoice_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/invoice_editor_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../widget/test_harness.dart';

/// The item window of a sales invoice exactly as the program draws it today, so
/// the person who reported it can say what is missing instead of describing it.
class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      );

  static const _items = [
    ['IT-1001', 'أسمنت بورتلاندي ٥٠ كجم', 'Portland cement 50kg', '6221031'],
    ['IT-1002', 'حديد تسليح ١٢ مم', 'Rebar 12mm', '6221042'],
    ['IT-1003', 'رمل مغسول', 'Washed sand', '6221053'],
    ['IT-1004', 'طوب طفلي مثقب', 'Perforated brick', '6221064'],
    ['IT-1005', 'بلاط انترلوك', 'Interlock tiles', '6221075'],
    ['IT-1006', 'دهان بلاستيك أبيض', 'White plastic paint', '6221086'],
    ['IT-1007', 'مواسير PVC ٤ بوصة', 'PVC pipe 4 inch', '6221097'],
    ['IT-1008', 'سلك كهرباء ٢ مم', 'Electric wire 2mm', '6221108'],
  ];

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/sales/invoices/tax-pricing') {
      return {'pricesIncludeTax': false};
    }
    return const {};
  }

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/inventory/items') {
      return [
        for (final row in _items)
          {
            'id': row[0],
            'code': row[0],
            'nameAr': row[1],
            'nameEn': row[2],
            'barcode': row[3],
            'isActive': true,
            'unitName': 'قطعة',
            'salePrice': '2000.0000',
          },
      ];
    }
    if (path == '/parties/customers') {
      return [
        {
          'id': 'c1',
          'code': 'C-001',
          'nameAr': 'مؤسسة النور للتجارة',
          'nameEn': 'Al Nour Trading',
          'isActive': true,
        },
      ];
    }
    if (path == '/inventory/warehouses') {
      return [
        {
          'id': 'w1',
          'code': 'W',
          'nameAr': 'المخزن الرئيسي',
          'nameEn': 'Main warehouse',
          'isDefault': true,
          'isActive': true,
        },
      ];
    }
    return const [];
  }

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {};
}

const _user = AppUser(
  id: 'u1',
  username: 'accountant',
  fullName: 'Accountant',
  companyId: 'company-1',
  branchId: 'branch-1',
  permissions: [
    'sales.invoices.read',
    'sales.invoices.create',
    'inventory.stock.read',
    'parties.customers.read',
  ],
);

Future<void> _shoot(WidgetTester tester, GlobalKey key, String name) async {
  final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  await tester.runAsync(() async {
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
    image.dispose();
  });
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  setUpAll(() async {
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
    await (FontLoader('MaterialIcons')..addFont(
          Future.value(
            ByteData.sublistView(File(materialIconsFontPath).readAsBytesSync()),
          ),
        ))
        .load();
  });

  testWidgets('the item window of a sales invoice, as it is today', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1366, 768);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final key = GlobalKey();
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
            locale: const Locale('ar'),
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            home: const InvoiceEditorScreen(kind: InvoiceKind.sales),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await _shoot(tester, key, 'invoice-line-before');

    // Pressing the item cell itself - the way a person chooses an item - opens
    // the window with the search box.
    final field = find.byKey(const ValueKey('item-choice-null'));
    expect(field, findsOneWidget);
    await tester.ensureVisible(field);
    await tester.pumpAndSettle();
    await tester.tap(field);
    await tester.pumpAndSettle();

    await _shoot(tester, key, 'item-picker-after');
    // Typing filters the list while the window is open.
    await tester.enterText(find.byType(TextField).last, 'حديد');
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'item-picker-after-search');
  });
}
