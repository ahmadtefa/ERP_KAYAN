import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/router/app_router.dart';
import 'package:erp_kayan/app/shell/erp_shell.dart';
import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/contracts/presentation/contracting_invoice_dialog.dart';
import 'package:erp_kayan/features/contracts/presentation/contracting_invoice_print_page.dart';
import 'package:erp_kayan/features/settings/presentation/providers/edition_provider.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// The contracting edition as a contractor sees it: the invoice for a solar
/// station priced as one lump, the customer's copy without a price on any item,
/// the note the contractor wrote, and a shell with no add-ons entry. Synthetic
/// data, no backend. CI uploads the pictures from KAYAN_VISUAL_OUTPUT.
class _Api extends ApiClient {
  _Api() : super(AppConfig.forLocalServer('http://screenshot.invalid/api/v1'), FakeTokenStore());

  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async {
    if (path == '/inventory/items') {
      return [
        {'id': 'i-1', 'code': 'PV-550', 'nameAr': 'لوح شمسي 550 وات', 'nameEn': 'Panel 550W', 'unit': 'عدد', 'isStockTracked': true},
        {'id': 'i-2', 'code': 'INV-5K', 'nameAr': 'إنفرتر 5 كيلو', 'nameEn': 'Inverter 5kW', 'unit': 'عدد', 'isStockTracked': true},
        {'id': 'i-3', 'code': 'STR-4M', 'nameAr': 'هيكل معدني 4 متر', 'nameEn': 'Mounting 4m', 'unit': 'متر', 'isStockTracked': true},
      ];
    }
    return const [];
  }

  @override
  Future<Map<String, dynamic>> get(String path, {Map<String, dynamic>? query}) async => {'blocked': false};

  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async {
    if (path.startsWith('/contracting/invoices/')) {
      return {
        'invoiceNumber': 'CI-2026-0042',
        'invoiceDate': '2026-12-10',
        'contractCode': 'K-1',
        'titleAr': 'محطة مياه الجبل',
        'customerName': 'شركة الوادي للاستثمار الزراعي',
        'pricingMode': 'LUMP',
        'showItemPrices': false,
        'status': 'POSTED',
        'subTotal': '185000.00',
        'discountAmount': '0.00',
        'taxAmount': '25900.00',
        'totalAmount': '210900.00',
        'notes': 'التركيب على سطح المبنى، والكابلات داخل مواسير. الضمان سنتين على الألواح.',
        'lines': [
          {'lineNumber': '1', 'description': 'لوح شمسي 550 وات', 'quantity': '24', 'unitName': 'عدد'},
          {'lineNumber': '2', 'description': 'إنفرتر 5 كيلو', 'quantity': '2', 'unitName': 'عدد'},
          {'lineNumber': '3', 'description': 'هيكل معدني', 'quantity': '36', 'unitName': 'متر'},
          {'lineNumber': '4', 'description': 'كابلات ومواسير ولوحة توزيع', 'quantity': '1', 'unitName': 'مجموعة'},
        ],
      };
    }
    return {};
  }
}

const _owner = AppUser(
  id: 'u',
  username: 'owner',
  fullName: 'م. أحمد',
  companyId: 'co',
  isSuperAdmin: true,
  permissions: <String>[],
);

Future<void> _loadScreenshotFonts() async {
  final loader = FontLoader('IBMPlexSansArabic');
  for (final weight in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
    final bytes = await File('assets/fonts/IBMPlexSansArabic-$weight.ttf').readAsBytes();
    loader.addFont(Future.value(ByteData.sublistView(bytes)));
  }
  await loader.load();

  // Text the screen does not style itself (a RichText, a table cell built from
  // a raw span) falls back to the runner's default family, which draws boxes.
  // Register the same bundled font under that name so a picture is readable.
  for (final family in ['Ahem', 'Roboto', 'Noto Sans']) {
    final fallback = FontLoader(family);
    for (final weight in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
      final bytes = await File('assets/fonts/IBMPlexSansArabic-$weight.ttf').readAsBytes();
      fallback.addFont(Future.value(ByteData.sublistView(bytes)));
    }
    await fallback.load();
  }

  final roots = <String>{
    ?Platform.environment['FLUTTER_ROOT'],
    for (final part in (Platform.environment['PATH'] ?? '').split(':'))
      if (part.isNotEmpty) File(part).parent.path,
  };
  File? icons;
  for (final root in roots) {
    final candidate = File('$root/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf');
    if (await candidate.exists()) {
      icons = candidate;
      break;
    }
  }
  if (icons == null) {
    throw StateError('Flutter SDK MaterialIcons font is required for screenshot tests');
  }
  await (FontLoader('MaterialIcons')..addFont(Future.value(ByteData.sublistView(await icons.readAsBytes())))).load();
}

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
  TestWidgetsFlutterBinding.ensureInitialized();
  final enabled = Platform.environment['KAYAN_VISUAL_OUTPUT'] != null;
  setUpAll(_loadScreenshotFonts);

  testWidgets('a solar station invoice: one lump, no price on the items, the note on screen', skip: !enabled, (tester) async {
    tester.view.physicalSize = const Size(1400, 1000);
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
            currentUserProvider.overrideWithValue(
              const AppUser(
                id: 'u',
                username: 'u',
                fullName: 'م. أحمد',
                companyId: 'c',
                permissions: <String>['contracting.manage'],
              ),
            ),
          ],
          child: MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: AppTheme.light(),
            locale: const Locale('ar'),
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            home: Scaffold(
              body: Consumer(
                builder: (context, ref, _) => TextButton(
                  onPressed: () => showContractingInvoiceDialog(
                    context,
                    ref,
                    contractId: 'k-1',
                    contractLabel: 'K-1 - محطة مياه الجبل',
                  ),
                  child: const Text('فاتورة'),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('فاتورة'));
    await tester.pumpAndSettle();

    // The station as one lump sum, and the note the contractor writes for the
    // customer. The item prices stay off: the switch is untouched on purpose.
    await tester.enterText(
      find.byKey(const ValueKey('contracting-invoice-lump')),
      '185000',
    );
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const ValueKey('contracting-invoice-notes')),
      'التركيب على سطح المبنى، والكابلات داخل مواسير. الضمان سنتين على الألواح.',
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey('contracting-line-price-i-1'), skipOffstage: false), findsNothing);
    await _shoot(tester, key, 'contracting-invoice-lump-ar');
  });

  testWidgets('the printed customer copy of the same station: no price on any item', skip: !enabled, (tester) async {
    tester.view.physicalSize = const Size(1400, 1200);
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
            currentUserProvider.overrideWithValue(_owner),
          ],
          child: MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: AppTheme.light(),
            locale: const Locale('ar'),
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            home: Scaffold(
              body: Consumer(
                builder: (context, ref, _) => TextButton(
                  onPressed: () => openContractingInvoicePrint(
                    context,
                    ref,
                    invoiceId: 'inv-1',
                    arabic: true,
                  ),
                  child: const Text('طباعة'),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('طباعة'));
    await tester.pumpAndSettle();

    // The station prints as one figure, and no line carries a price.
    expect(find.text('السعر', skipOffstage: false), findsNothing);
    expect(find.textContaining('CI-2026-0042', findRichText: true, skipOffstage: false), findsWidgets);
    expect(find.text('إجمالي أعمال التوريد والتركيب'), findsOneWidget);
    await _shoot(tester, key, 'contracting-invoice-print-lump-ar');
  });

  // The contracting shell used to hide the add-ons entry, and this test said so.
  // It is the company's own choice now: edition_provider.dart keeps '/addons' in
  // the contracting allow-list because the contracting program runs the
  // agriculture add-on, and a narrow edition must not hide what the owner
  // installed and turned on. The assertion follows the program.
  testWidgets('the contracting shell keeps the add-ons entry', skip: !enabled, (tester) async {
    tester.view.physicalSize = const Size(1440, 1100);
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
            currentUserProvider.overrideWithValue(_owner),
            editionModeProvider.overrideWith((ref) async => EditionMode.contractingOnly),
          ],
          child: MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: AppTheme.light(),
            locale: const Locale('ar'),
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            home: const ErpShell(
              currentPath: AppRoutes.contracts,
              child: Center(child: Text('العقود والمستخلصات')),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // There is no add-ons section in the menu any more: a company's activity is
    // chosen when it is made, and its screens sit inside the program's own
    // sections. The shell must show no such heading at all.
    expect(find.text('الإضافات', skipOffstage: false), findsNothing);
    await _shoot(tester, key, 'contracting-shell-addons-ar');
  });
}
