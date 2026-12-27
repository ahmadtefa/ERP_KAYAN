import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/cash/presentation/screens/cash_statement_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';
import 'screenshot_fixtures.dart';

/// A bank with a year of money moving through it: deposits, cheques, supplier
/// payments, a transfer to the cash box. The statement is only proved by a
/// period with more movements in it than a page can hold.
const _account = {
  'id': '77777777-7777-4777-8777-777777777701',
  'code': 'BNK-01',
  'nameAr': 'البنك الأهلي المصري — الحساب الجاري',
  'nameEn': 'NBE — current account',
  'kind': 'BANK',
  'currency': 'EGP',
};

List<Map<String, dynamic>> _movements() {
  final rows = <Map<String, dynamic>>[];
  var balance = 48250.00;
  // Each movement is the document the server actually writes for it: money in
  // or out of the bank is a cash voucher (receipt or payment by direction), a
  // move between boxes is a transfer, and a supplier invoice paid straight
  // from the bank carries the invoice. Nothing here is invented to look varied.
  final shapes = <(String, String, bool)>[
    ('CASH_VOUCHER', 'تحصيل دفعة من عميل — مؤسسة النور', true),
    ('CASH_VOUCHER', 'سند صرف مصروفات نقل', false),
    ('PURCHASE_INVOICE', 'سداد فاتورة شراء — شركة الأمل', false),
    ('CASH_TRANSFER', 'تحويل إلى خزنة النقدية الرئيسية', false),
    ('CASH_VOUCHER', 'تحصيل شيك رقم ٤٤٢١٩', true),
    ('CASH_VOUCHER', 'مصروفات كهرباء ومياه', false),
  ];
  for (var index = 0; index < 63; index++) {
    final day = 3 + index;
    final shape = shapes[index % shapes.length];
    final debit = shape.$3 ? 1200.0 + index * 137.45 : 0.0;
    // One heavy payment takes the account under zero for a few days: a
    // statement that never shows a negative balance never proves the balance
    // turns a different colour when it does.
    final credit = (shape.$3 ? 0.0 : 950.0 + index * 61.25) +
        (index == 4 ? 62000.0 : 0.0);
    balance += debit - credit;
    rows.add({
      'entryId': 'e-$index',
      'entryNumber': 'JV-${(1000 + index)}',
      'entryDate':
          '2026-${(1 + index ~/ 28).toString().padLeft(2, '0')}-${(1 + day % 28).toString().padLeft(2, '0')}',
      'sourceType': shape.$1,
      'sourceNumber': '${2000 + index}',
      'description': shape.$2,
      'debit': debit.toStringAsFixed(4),
      'credit': credit.toStringAsFixed(4),
      'runningBalance': balance.toStringAsFixed(4),
    });
  }
  return rows;
}

class _Api extends ApiClient {
  _Api()
    : super(
        AppConfig.forLocalServer('http://screenshot.invalid/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async =>
      _payload();

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async =>
      _payload();

  Map<String, dynamic> _payload() => {
        'cashAccount': _account,
        'from': '2026-01-01',
        'to': '2026-12-27',
        'opening': '48250.0000',
        'movements': _movements(),
        'closing': _movements().isEmpty
            ? '48250.0000'
            : _movements().last['runningBalance'],
      };
}

Future<void> _fonts() async {
  final loader = FontLoader('IBMPlexSansArabic');
  for (final weight in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
    loader.addFont(Future.value(ByteData.sublistView(
        File('assets/fonts/IBMPlexSansArabic-$weight.ttf').readAsBytesSync())));
  }
  await loader.load();
  var dir = File(Platform.resolvedExecutable).parent;
  while (dir.path != dir.parent.path) {
    final file = File(
        '${dir.path}/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf');
    if (file.existsSync()) {
      await (FontLoader('MaterialIcons')
            ..addFont(Future.value(ByteData.sublistView(file.readAsBytesSync()))))
          .load();
      break;
    }
    dir = dir.parent;
  }
}

Future<void> _shoot(
  WidgetTester tester,
  String name, {
  required bool dark,
  Size size = const Size(1366, 768),
}) async {
  await _fonts();
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final key = GlobalKey();
  await tester.pumpWidget(
    RepaintBoundary(
      key: key,
      child: ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_Api()),
          currentUserProvider.overrideWithValue(screenshotAdmin),
        ],
        child: MaterialApp(
          theme: dark ? AppTheme.dark() : AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(
            body: CashStatementScreen(
              cashAccountId: '77777777-7777-4777-8777-777777777701',
            ),
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();

  // The picture is evidence only if the screen really drew the statement:
  // the opening and closing lines, a movement with its document, and the
  // pager saying where in the period the reader is.
  expect(find.text('رصيد أول المدة'), findsWidgets);
  expect(find.text('رصيد آخر المدة'), findsWidgets);
  expect(find.text('سند قبض'), findsWidgets);
  expect(find.text('سند صرف'), findsWidgets);
  expect(find.text('1\u201350 / 63'), findsOneWidget);

  final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
  await tester.runAsync(() async {
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
    image.dispose();
  });
}

void main() {
  for (final dark in [false, true]) {
    final mode = dark ? 'dark' : 'light';
    testWidgets('cash statement $mode', (tester) async {
      await _shoot(tester, 'cash-statement-$mode', dark: dark);
    });
    testWidgets('cash statement narrow $mode', (tester) async {
      await _shoot(
        tester,
        'cash-statement-narrow-$mode',
        dark: dark,
        size: const Size(1024, 768),
      );
    });
  }
}
