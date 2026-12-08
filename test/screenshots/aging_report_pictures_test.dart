import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/reports/presentation/reports_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// The aging report, rendered from the real screen with figures a shop would
/// recognise: four customers spread over the buckets, and one of them opened
/// to the invoices behind the balance. Synthetic data, no backend. CI uploads
/// the picture from KAYAN_VISUAL_OUTPUT so a person can look at it.
class _Api extends ApiClient {
  _Api() : super(AppConfig.forLocalServer('http://screenshot.invalid/api/v1'), FakeTokenStore());

  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async {
    if (path.startsWith('/reports/receivables-aging')) {
      if (path.contains('detailPartyId=')) {
        return {
          'invoices': {'rows': _invoices, 'total': _invoices.length},
        };
      }
      return _aging;
    }
    return <String, dynamic>{};
  }

  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async =>
      const <Map<String, dynamic>>[];
}

const _buckets = [
  {'key': 'current', 'labelAr': 'غير مستحق', 'labelEn': 'Not due'},
  {'key': 'd1_30', 'labelAr': '١-٣٠ يوم', 'labelEn': '1-30 days'},
  {'key': 'd31_60', 'labelAr': '٣١-٦٠ يوم', 'labelEn': '31-60 days'},
  {'key': 'd61_90', 'labelAr': '٦١-٩٠ يوم', 'labelEn': '61-90 days'},
  {'key': 'd90_plus', 'labelAr': 'أكثر من ٩٠ يوم', 'labelEn': 'More than 90 days'},
];

const _aging = <String, dynamic>{
  'asOf': '2026-12-08',
  'buckets': _buckets,
  'rows': [
    {
      'partyId': 'p1',
      'code': 'CUS-001',
      'nameAr': 'مؤسسة الأمل للمقاولات',
      'nameEn': 'Al Amal Contracting',
      'current': '0.00',
      'd1_30': '18400.00',
      'd31_60': '9250.00',
      'd61_90': '0.00',
      'd90_plus': '4300.00',
      'total': '31950.00',
    },
    {
      'partyId': 'p2',
      'code': 'CUS-004',
      'nameAr': 'شركة دلتا للتوريدات',
      'nameEn': 'Delta Supplies',
      'current': '12750.00',
      'd1_30': '0.00',
      'd31_60': '0.00',
      'd61_90': '0.00',
      'd90_plus': '0.00',
      'total': '12750.00',
    },
    {
      'partyId': 'p3',
      'code': 'CUS-009',
      'nameAr': 'بقالة النور',
      'nameEn': 'Al Nour Grocery',
      'current': '0.00',
      'd1_30': '0.00',
      'd31_60': '0.00',
      'd61_90': '3180.00',
      'd90_plus': '0.00',
      'total': '3180.00',
    },
    {
      'partyId': 'p4',
      'code': 'CUS-012',
      'nameAr': 'ورشة السلام',
      'nameEn': 'Al Salam Workshop',
      'current': '0.00',
      'd1_30': '0.00',
      'd31_60': '0.00',
      'd61_90': '0.00',
      'd90_plus': '940.00',
      'total': '940.00',
    },
  ],
  'totals': {'total': '48820.00'},
};

const _invoices = [
  {
    'documentType': 'SALES_INVOICE',
    'invoiceNumber': 'INV-1042',
    'invoiceDate': '2026-10-12',
    'dueDate': '2026-11-11',
    'daysOverdue': 27,
    'bucket': 'd1_30',
    'balance': '18400.00',
  },
  {
    'documentType': 'SALES_INVOICE',
    'invoiceNumber': 'INV-1061',
    'invoiceDate': '2026-10-28',
    'dueDate': '2026-11-27',
    'daysOverdue': 11,
    'bucket': 'd1_30',
    'balance': '9250.00',
  },
  {
    'documentType': 'SALES_INVOICE',
    'invoiceNumber': 'INV-0987',
    'invoiceDate': '2026-07-15',
    'dueDate': '2026-08-14',
    'daysOverdue': 116,
    'bucket': 'd90_plus',
    'balance': '4300.00',
  },
];

const _user = AppUser(
  id: 'user-1',
  username: 'accountant',
  fullName: 'Accountant',
  companyId: 'company-1',
  branchId: 'branch-1',
  permissions: ['reports.receivables-aging.read'],
);

Future<void> _fonts(WidgetTester tester) async {
  await tester.runAsync(() async {
    final loader = FontLoader('IBMPlexSansArabic');
    for (final w in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
      loader.addFont(
        Future.value(ByteData.sublistView(File('assets/fonts/IBMPlexSansArabic-$w.ttf').readAsBytesSync())),
      );
    }
    await loader.load();
    await (FontLoader('MaterialIcons')
          ..addFont(Future.value(ByteData.sublistView(File(materialIconsFontPath).readAsBytesSync()))))
        .load();
  });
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

  testWidgets('aging report picture (Arabic, one customer opened)', (tester) async {
    await _fonts(tester);
    tester.view.physicalSize = const Size(1440, 1000);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final key = GlobalKey();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_Api()),
          currentUserProvider.overrideWithValue(_user),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          locale: const Locale('ar'),
          home: RepaintBoundary(
            key: key,
            child: const Scaffold(body: ReportsScreen()),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Walk the tab strip to the aging report, then open the first customer so
    // the picture shows the invoices behind a balance, not just the balance.
    final tab = find.descendant(of: find.byType(TabBar), matching: find.text('تقرير الأعمار'));
    await tester.scrollUntilVisible(
      tab,
      200,
      scrollable: find.descendant(of: find.byType(TabBar), matching: find.byType(Scrollable)),
    );
    await tester.pumpAndSettle();
    await tester.tap(tab);
    await tester.pumpAndSettle();

    await tester.tap(find.textContaining('مؤسسة الأمل').first);
    await tester.pumpAndSettle();

    await _shoot(tester, key, 'aging_report_ar');
  });
}
