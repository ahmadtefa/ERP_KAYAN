// Renders the readability screenshots for review when SHOT_DIR is set
// (skipped in normal runs, exactly like the cashier shots on the Lite side).
import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/common/presentation/providers/resource_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/providers/invoice_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/invoice_editor_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:erp_kayan/shared/widgets/item_picker_dialog.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

Map<String, dynamic> _item(
  String id,
  String code,
  String barcode,
  String nameAr,
  String nameEn,
  String price,
) => {
  'id': id,
  'code': code,
  'barcode': barcode,
  'nameEn': nameEn,
  'nameAr': nameAr,
  'unit': 'piece',
  'isActive': true,
  'isStockTracked': true,
  'taxRate': '0.0000',
  'salePrice': price,
  'purchasePrice': price,
  'units': [
    {
      'id': 'unit-$id',
      'unit': 'piece',
      'factor': '1.000000',
      'isActive': true,
      'isBase': true,
      'salePrice': null,
      'isDefaultSale': true,
      'isDefaultPurchase': true,
    },
  ],
};

final _catalogue = <Map<String, dynamic>>[
  _item(
    'item-oil',
    'OIL-4L',
    '1001',
    'زيت عافية عباد الشمس للطهي بالعبوة الاقتصادية عبوة ٤ لتر عرض خاص للجملة',
    'Afia sunflower cooking oil, family pack, 4 litres',
    '210.0000',
  ),
  _item(
    'item-rice',
    'RICE-5K',
    '1002',
    'أرز مصري فاخر درجة أولى كيس ٥ كيلو',
    'Egyptian premium rice, first grade, 5 kg bag',
    '145.0000',
  ),
  _item(
    'item-tea',
    'TEA-250',
    '1003',
    'شاي العروسة ناعم علبة ٢٥٠ جرام',
    'El Arosa fine tea, 250 g box',
    '98.5000',
  ),
];

class _ShotApi extends ApiClient {
  _ShotApi()
    : super(
        const AppConfig(
          environment: AppEnvironment.development,
          apiBaseUrl: 'https://test.invalid/api/v1',
          connectTimeout: Duration(seconds: 1),
          receiveTimeout: Duration(seconds: 1),
        ),
        FakeTokenStore(),
      );

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/parties/customers') {
      return [
        {
          'id': 'customer-1',
          'code': 'CUS-001',
          'nameEn': 'Noor Trading',
          'nameAr': 'شركة النور للتجارة',
          'isActive': true,
        },
      ];
    }
    if (path == '/parties/suppliers') {
      return [
        {
          'id': 'supplier-1',
          'code': 'SUP-001',
          'nameEn': 'Delta Depot',
          'nameAr': 'مخزن دلتا',
          'isActive': true,
        },
      ];
    }
    return const [];
  }

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path.startsWith('/inventory/items/by-barcode/')) {
      final code = Uri.decodeComponent(path.split('/').last);
      final item = _catalogue.firstWhere(
        (row) => row['barcode'] == code,
        orElse: () => _catalogue.first,
      );
      return {
        'matched': 'item',
        'unit': 'piece',
        'factor': '1.000000',
        'quantityPerScan': '1.000000',
        'quantityPerScanFitsLedgerScale': true,
        'salePrice': item['salePrice'],
        'purchasePrice': item['purchasePrice'],
        'item': item,
        'units': item['units'],
      };
    }
    return const {};
  }

  @override
  Future<Map<String, dynamic>> post(
    String path, {
    Object? body,
    String? idempotencyKey,
  }) async => {'id': 'invoice-1'};
}

void main() {
  final dir = Platform.environment['SHOT_DIR'];
  testWidgets(
    'KAYAN readability: invoice lines, pinned bar, striped lists',
    skip: dir == null,
    (tester) async {
      ByteData font(String path) =>
          ByteData.view(File(path).readAsBytesSync().buffer);
      await (FontLoader('IBMPlexSansArabic')
            ..addFont(
              Future.value(font('assets/fonts/IBMPlexSansArabic-Regular.ttf')),
            )
            ..addFont(
              Future.value(font('assets/fonts/IBMPlexSansArabic-Medium.ttf')),
            )
            ..addFont(
              Future.value(font('assets/fonts/IBMPlexSansArabic-SemiBold.ttf')),
            )
            ..addFont(
              Future.value(font('assets/fonts/IBMPlexSansArabic-Bold.ttf')),
            ))
          .load();
      await (FontLoader('MaterialIcons')..addFont(
            Future.value(
              // The SDK's own icon font, found from the running toolchain:
              // a path written for one machine is a test that only runs there.
              font(materialIconsFontPath),
            ),
          ))
          .load();

      final key = GlobalKey();
      tester.view.physicalSize = const Size(1600, 1000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);

      Future<void> pump({
        required bool dark,
        InvoiceKind kind = InvoiceKind.sales,
        Widget? home,
      }) async {
        await tester.pumpWidget(
          RepaintBoundary(
            key: key,
            child: ProviderScope(
              overrides: [
                apiClientProvider.overrideWithValue(_ShotApi()),
                activeItemsProvider.overrideWith((ref) async => _catalogue),
                activeCustomersProvider.overrideWith(
                  (ref) async => [
                    {
                      'id': 'customer-1',
                      'code': 'CUS-001',
                      'nameEn': 'Noor Trading',
                      'nameAr': 'شركة النور للتجارة',
                      'isActive': true,
                    },
                  ],
                ),
                activeSuppliersProvider.overrideWith(
                  (ref) async => [
                    {
                      'id': 'supplier-1',
                      'code': 'SUP-001',
                      'nameEn': 'Delta Depot',
                      'nameAr': 'مخزن دلتا',
                      'isActive': true,
                    },
                  ],
                ),
              ],
              child: MaterialApp(
                debugShowCheckedModeBanner: false,
                locale: const Locale('ar'),
                supportedLocales: AppLocalizations.supportedLocales,
                localizationsDelegates: AppLocalizations.localizationsDelegates,
                theme: dark ? AppTheme.dark() : AppTheme.light(),
                home: home ?? InvoiceEditorScreen(kind: kind),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
      }

      Future<void> shot(String name) async {
        await tester.runAsync(() async {
          final boundary =
              key.currentContext!.findRenderObject() as RenderRepaintBoundary;
          final image = await boundary.toImage(pixelRatio: 1.0);
          final bytes = (await image.toByteData(
            format: ui.ImageByteFormat.png,
          ))!;
          // A picture test writes its own folder: on a clean machine the
          // directory it was pointed at does not exist yet.
          Directory(dir!).createSync(recursive: true);
          File('$dir/$name.png').writeAsBytesSync(bytes.buffer.asUint8List());
        });
      }

      Future<void> scan(String code) async {
        await tester.enterText(
          find.byKey(const ValueKey('invoice-barcode')),
          code,
        );
        await tester.testTextInput.receiveAction(TextInputAction.done);
        await tester.pumpAndSettle();
      }

      // 1) فاتورة بيع بثلاثة أصناف: الأسماء على سطرين، تخطيط متبادل، والشريط الثابت تحت
      await pump(dark: false);
      await scan('1001');
      await scan('1002');
      await scan('1003');
      await shot('1-kayan-invoice-lines');

      // 2) نفس الشاشة في الوضع الليلي: تخطيط وتحديد بلونين مختلفين
      await pump(dark: true);
      await scan('1001');
      await scan('1002');
      await scan('1003');
      await shot('2-kayan-invoice-lines-dark');

      // 3) فاتورة شراء: نفس الشريط الثابت
      await pump(dark: false, kind: InvoiceKind.purchase);
      await scan('1001');
      await scan('1002');
      await shot('3-kayan-purchase-bar');

      // 5) نافذة أضيق: الحقل المغلق بيلف الاسم على سطرين كاملين
      tester.view.physicalSize = const Size(1100, 900);
      await tester.pumpAndSettle();
      await pump(dark: false);
      await scan('1001');
      await scan('1003');
      await shot('5-kayan-narrow-field');

      // 6) آخر الصفحة: آخر سطر والإجماليات مش تحت الشريط
      tester.view.physicalSize = const Size(1600, 900);
      await tester.pumpAndSettle();
      await pump(dark: false);
      await scan('1001');
      await scan('1002');
      await tester.drag(find.byType(ListView).first, const Offset(0, -2000));
      await tester.pumpAndSettle();
      await shot('6-kayan-bottom-clear');

      // 4) جدول أصناف حقيقي (منتقي الأصناف): تخطيط متبادل
      await pump(
        dark: false,
        home: Scaffold(
          appBar: AppBar(title: const Text('منتقي الأصناف')),
          body: const Padding(
            padding: EdgeInsets.all(16),
            child: ItemPickerDialog(),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await shot('4-kayan-item-picker');
    },
  );
}
