import 'dart:io';
import 'dart:ui' as ui;

import 'package:decimal/decimal.dart';
import 'package:erp_kayan/pos/company_stores.dart';
import 'package:erp_kayan/pos/last_send_attempt.dart';
import 'package:erp_kayan/pos/pos_catalog.dart';
import 'package:erp_kayan/pos/sale_queue.dart';
import 'package:erp_kayan/pos/screens/pos_cashier_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// The till's send line, as the cashier sees it after a send the office
/// refused: «آخر محاولة إرسال: 10:30 / فشلت — السبب» under the add bar, and the
/// same line when the till is opened again. Synthetic data, no backend. CI
/// uploads the picture from KAYAN_VISUAL_OUTPUT so a person can look at it.
class _MemoryStore implements PosSendAttemptStore {
  _MemoryStore([this.saved]);

  PosSendAttempt? saved;

  @override
  Future<PosSendAttempt?> read() async => saved;

  @override
  Future<void> write(PosSendAttempt attempt) async => saved = attempt;
}

/// The test runner defaults to Ahem and does not load application fonts, which
/// would put unreadable boxes where the Arabic line goes. Load the bundled
/// Arabic font and the SDK icon font the way the golden test does.
Future<void> _loadScreenshotFonts() async {
  final loader = FontLoader('IBMPlexSansArabic');
  for (final weight in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
    final bytes = await File(
      'assets/fonts/IBMPlexSansArabic-$weight.ttf',
    ).readAsBytes();
    loader.addFont(Future.value(ByteData.sublistView(bytes)));
  }
  await loader.load();

  final roots = <String>{
    ?Platform.environment['FLUTTER_ROOT'],
    for (final part in (Platform.environment['PATH'] ?? '').split(':') )
      if (part.isNotEmpty) File(part).parent.path,
  };
  File? icons;
  for (final root in roots) {
    final candidate = File(
      '$root/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
    );
    if (await candidate.exists()) {
      icons = candidate;
      break;
    }
  }
  if (icons == null) {
    throw StateError('Flutter SDK MaterialIcons font is required for screenshot tests');
  }
  final iconLoader = FontLoader('MaterialIcons')
    ..addFont(Future.value(ByteData.sublistView(await icons.readAsBytes())));
  await iconLoader.load();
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

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  // These write pictures for a person to look at, so they run in the job that
  // renders and uploads them, not in the ordinary test run.
  final enabled = Platform.environment['KAYAN_VISUAL_OUTPUT'] != null;
  setUpAll(_loadScreenshotFonts);

  final catalog = PosCatalog(<PosItem>[
    PosItem(
      id: 'milk',
      code: 'M1',
      barcode: '6221034500011',
      nameAr: 'لبن كامل الدسم 1 لتر',
      price: Decimal.parse('42'),
    ),
    PosItem(
      id: 'bread',
      code: 'B7',
      barcode: '6221034500028',
      nameAr: 'عيش فينو ٥ قطع',
      price: Decimal.parse('15'),
    ),
  ]);

  Widget app({
    required PosSendAttemptStore store,
    Future<SyncOutcome> Function()? sync,
    GlobalKey? key,
    List<CompanyStore> stores = const <CompanyStore>[],
  }) {
    final till = PosCashierScreen(
      catalog: catalog,
      deviceCode: 'POS-01',
      cashierName: 'محمود',
      clock: () => DateTime(2026, 12, 10, 10, 30),
      sync: sync,
      attemptStore: store,
      companyStores: stores,
      pendingCount: () => 3,
      onSale: (_) async {},
    );
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: posTheme(),
      locale: const Locale('ar'),
      supportedLocales: const [Locale('ar'), Locale('en')],
      localizationsDelegates: const [
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      home: key == null ? till : RepaintBoundary(key: key, child: till),
    );
  }

  testWidgets('a refused send is on the line', skip: !enabled, (tester) async {
    tester.view.physicalSize = const Size(1440, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final key = GlobalKey();
    await tester.pumpWidget(
      app(
        store: _MemoryStore(),
        key: key,
        sync: () async => const SyncOutcome(
          sent: 0,
          synced: 0,
          held: 3,
          refused: 0,
          failure: 'مفيش اتصال بالمكتب — ٣ فواتير مستنية',
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(
      tester.widget<Text>(find.byKey(const Key('lastSendAttempt'))).data,
      contains('فشلت'),
    );
    await _shoot(tester, key, 'pos-last-send-attempt-refused-ar');
  });

  testWidgets('the line survives closing and opening the till', skip: !enabled, (tester) async {
    tester.view.physicalSize = const Size(1440, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final store = _MemoryStore(
      PosSendAttempt(
        at: DateTime(2026, 12, 10, 9, 5),
        ok: false,
        reason: 'المكتب رفض الفاتورة: الصنف مش في مخزن الفرع',
      ),
    );

    final key = GlobalKey();
    await tester.pumpWidget(app(store: store, key: key));
    await tester.pumpAndSettle();

    expect(
      tester.widget<Text>(find.byKey(const Key('lastSendAttempt'))).data,
      contains('09:05'),
    );
    await _shoot(tester, key, 'pos-last-send-attempt-after-restart-ar');
  });

  testWidgets('the office stores panel, read only', skip: !enabled, (tester) async {
    tester.view.physicalSize = const Size(1440, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final stores = companyStoresFromBootstrap({
      'canSeeCompanyWarehouses': true,
      'items': [
        {'id': 'i1', 'code': 'M1', 'nameAr': 'لبن كامل الدسم 1 لتر', 'salePrice': '42', 'isActive': true},
        {'id': 'i2', 'code': 'B7', 'nameAr': 'عيش فينو ٥ قطع', 'salePrice': '15', 'isActive': true},
        {'id': 'i3', 'code': 'OIL3', 'nameAr': 'زيت عافية ١ لتر', 'salePrice': '70', 'isActive': true},
      ],
      'companyWarehouses': [
        {'id': 'w1', 'code': 'WH-01', 'nameAr': 'المخزن الرئيسي'},
        {'id': 'w2', 'code': 'WH-02', 'nameAr': 'مخزن الفرع'},
      ],
      'companyWarehouseStock': [
        {'warehouseId': 'w1', 'itemId': 'i1', 'quantity': '12.0000'},
        {'warehouseId': 'w1', 'itemId': 'i2', 'quantity': '3.0000'},
        {'warehouseId': 'w1', 'itemId': 'i3', 'quantity': '0.5000'},
        {'warehouseId': 'w2', 'itemId': 'i1', 'quantity': '2.0000'},
      ],
    });

    final key = GlobalKey();
    await tester.pumpWidget(
      app(
        store: _MemoryStore(
          PosSendAttempt(at: DateTime(2026, 12, 10, 10, 30), ok: true),
        ),
        key: key,
        stores: stores,
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('companyStoresBtn')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('companyStoresPanel')), findsOneWidget);
    expect(find.text('WH-02 مخزن الفرع'), findsOneWidget);
    await _shoot(tester, key, 'pos-company-stores-panel-ar');
  });

  testWidgets('the refusal the office sends names the item and the shelf', skip: !enabled, (tester) async {
    tester.view.physicalSize = const Size(1440, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    // The sentence pos.service.ts writes when the till's own shelf cannot cover
    // the sale, with the item and this till's balance in it.
    const refusal =
        'البيعة معلّقة: الكمية أكبر من رصيد مخزن الجهاز — '
        'M1 لبن كامل الدسم 1 لتر — المتاح في مخزن الجهاز 2.0000 والمطلوب 5.0000. '
        'راجع الجرد، أو خلّي المكتب يسمح بالبيع فوق المخزون.';

    final key = GlobalKey();
    await tester.pumpWidget(
      app(
        store: _MemoryStore(),
        key: key,
        sync: () async => const SyncOutcome(
          sent: 0,
          synced: 0,
          held: 1,
          refused: 1,
          failure: refusal,
        ),
      ),
    );
    await tester.pumpAndSettle();

    final line =
        tester.widget<Text>(find.byKey(const Key('lastSendAttempt'))).data!;
    expect(line, contains('M1'));
    expect(line, contains('المتاح في مخزن الجهاز'));
    await _shoot(tester, key, 'pos-refusal-names-item-and-shelf-ar');
  });

  testWidgets('a send that went through says so', skip: !enabled, (tester) async {
    tester.view.physicalSize = const Size(1440, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final key = GlobalKey();
    await tester.pumpWidget(
      app(
        store: _MemoryStore(),
        key: key,
        sync: () async =>
            const SyncOutcome(sent: 3, synced: 3, held: 0, refused: 0),
      ),
    );
    await tester.pumpAndSettle();

    expect(
      tester.widget<Text>(find.byKey(const Key('lastSendAttempt'))).data,
      contains('نجحت'),
    );
    await _shoot(tester, key, 'pos-last-send-attempt-ok-ar');
  });
}
