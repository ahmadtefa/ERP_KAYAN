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

/// The income statement tab, rendered from the real screen with a trading
/// company's books: revenue, a return taken off inside it, the cost of the
/// goods, the gross profit, the running expenses and the net profit.
///
/// The figures are the shape the server returns for the demo company, with one
/// return added so the deduction shows. Synthetic data, no backend; CI uploads
/// the picture from KAYAN_VISUAL_OUTPUT so a person can look at it.
class _Api extends ApiClient {
  _Api() : super(AppConfig.forLocalServer('http://screenshot.invalid/api/v1'), FakeTokenStore());

  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async {
    if (path.startsWith('/reports/profit-and-loss')) return _statement;
    return <String, dynamic>{};
  }

  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async =>
      const <Map<String, dynamic>>[];
}

Map<String, dynamic> _row(String code, String nameAr, String nameEn, String amount) => {
      'accountId': 'account-$code',
      'code': code,
      'nameAr': nameAr,
      'nameEn': nameEn,
      'type': amount.startsWith('-') ? 'revenue' : 'expense',
      'amount': amount,
    };

const _statement = <String, dynamic>{
  'from': '2026-01-01',
  'to': '2026-12-31',
  'revenue': [
    {'accountId': 'a-4101', 'code': '4101', 'nameAr': 'إيرادات مبيعات الجملة', 'nameEn': 'Wholesale sales', 'type': 'revenue', 'amount': '666394.5700'},
    {'accountId': 'a-4102', 'code': '4102', 'nameAr': 'إيرادات مبيعات التجزئة', 'nameEn': 'Retail sales', 'type': 'revenue', 'amount': '160095.9100'},
    {'accountId': 'a-4103', 'code': '4103', 'nameAr': 'مردودات المبيعات', 'nameEn': 'Sales returns', 'type': 'revenue', 'amount': '-18400.0000'},
  ],
  'costOfSales': [
    {'accountId': 'a-5101', 'code': '5101', 'nameAr': 'تكلفة البضاعة المباعة', 'nameEn': 'Cost of goods sold', 'type': 'expense', 'amount': '680992.7500'},
  ],
  'operatingExpenses': [
    {'accountId': 'a-5201', 'code': '5201', 'nameAr': 'الرواتب والأجور', 'nameEn': 'Salaries and wages', 'type': 'expense', 'amount': '3465000.0000'},
    {'accountId': 'a-5202', 'code': '5202', 'nameAr': 'الإيجار', 'nameEn': 'Rent', 'type': 'expense', 'amount': '675000.0000'},
    {'accountId': 'a-5203', 'code': '5203', 'nameAr': 'الكهرباء والمياه', 'nameEn': 'Electricity and water', 'type': 'expense', 'amount': '245360.0000'},
    {'accountId': 'a-5204', 'code': '5204', 'nameAr': 'النقل والوقود', 'nameEn': 'Transport and fuel', 'type': 'expense', 'amount': '354760.0000'},
    {'accountId': 'a-5205', 'code': '5205', 'nameAr': 'التسويق والإعلان', 'nameEn': 'Marketing and advertising', 'type': 'expense', 'amount': '318555.0000'},
    {'accountId': 'a-5206', 'code': '5206', 'nameAr': 'مصروف الإهلاك', 'nameEn': 'Depreciation', 'type': 'expense', 'amount': '279000.0000'},
    {'accountId': 'a-5207', 'code': '5207', 'nameAr': 'مصروفات بنكية', 'nameEn': 'Bank charges', 'type': 'expense', 'amount': '12400.0000'},
    {'accountId': 'a-5208', 'code': '5208', 'nameAr': 'الصيانة والإصلاح', 'nameEn': 'Repairs and maintenance', 'type': 'expense', 'amount': '96000.0000'},
  ],
  'expenses': [
    {'accountId': 'a-5101', 'code': '5101', 'nameAr': 'تكلفة البضاعة المباعة', 'nameEn': 'Cost of goods sold', 'type': 'expense', 'amount': '680992.7500'},
  ],
  'classification': {
    'basis': 'mapped-accounts',
    'group': null,
    'codes': ['5101', '5107'],
  },
  'priorPeriodReturns': {'count': 0, 'revenue': '0.0000', 'cost': '0.0000', 'profit': '0.0000'},
  'totals': {
    'revenue': '808090.4800',
    'costOfSales': '680992.7500',
    'grossProfit': '127097.7300',
    'operatingExpenses': '5446075.0000',
    'expenses': '6127067.7500',
    'netProfit': '-5318977.2700',
    'periodNetProfit': '-5318977.2700',
    'priorPeriodReturns': '0.0000',
  },
};

const _user = AppUser(
  id: 'user-1',
  username: 'accountant',
  fullName: 'Accountant',
  companyId: 'company-1',
  branchId: 'branch-1',
  permissions: ['reports.profit-and-loss.read'],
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

  testWidgets('income statement picture (Arabic)', (tester) async {
    await _fonts(tester);
    tester.view.physicalSize = const Size(1440, 1500);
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

    final tab = find.descendant(of: find.byType(TabBar), matching: find.text('قائمة الدخل'));
    await tester.scrollUntilVisible(
      tab,
      200,
      scrollable: find.descendant(of: find.byType(TabBar), matching: find.byType(Scrollable)),
    );
    await tester.pumpAndSettle();
    await tester.tap(tab);
    await tester.pumpAndSettle();

    await _shoot(tester, key, 'income_statement_ar');
  });
}
