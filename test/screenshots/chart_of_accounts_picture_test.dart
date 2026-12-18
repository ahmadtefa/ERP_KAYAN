import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/features/accounting/data/datasources/chart_of_accounts_data_source.dart';
import 'package:erp_kayan/features/accounting/domain/entities/account.dart';
import 'package:erp_kayan/features/accounting/domain/entities/account_type.dart';
import 'package:erp_kayan/features/accounting/presentation/providers/chart_of_accounts_providers.dart';
import 'package:erp_kayan/features/accounting/presentation/screens/chart_of_accounts_screen.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/data/presentation/providers/data_providers.dart'
    show exportCapabilitiesProvider, ExportCapabilities;
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// «دليل الحسابات» at 1366x768: the search, the filter and the count on one
/// thin line, then the chart itself.
class _Source implements ChartOfAccountsDataSource {
  final accounts = const [
    Account(id: 'a1', companyId: 'c', code: '1', name: 'Assets', nameEn: 'Assets', nameAr: 'الأصول', type: AccountType.asset, isPostable: false),
    Account(id: 'a2', companyId: 'c', code: '11', name: 'Current assets', nameEn: 'Current assets', nameAr: 'أصول متداولة', type: AccountType.asset, parentId: 'a1', isPostable: false),
    Account(id: 'a3', companyId: 'c', code: '11010001', name: 'Cash on hand', nameEn: 'Cash on hand', nameAr: 'نقدية بالصندوق', type: AccountType.asset, parentId: 'a2'),
    Account(id: 'a4', companyId: 'c', code: '11020001', name: 'Bank - current', nameEn: 'Bank - current', nameAr: 'بنك - جاري', type: AccountType.asset, parentId: 'a2'),
    Account(id: 'a5', companyId: 'c', code: '2', name: 'Liabilities', nameEn: 'Liabilities', nameAr: 'الالتزامات', type: AccountType.liability, isPostable: false),
    Account(id: 'a6', companyId: 'c', code: '21010001', name: 'Suppliers', nameEn: 'Suppliers', nameAr: 'الموردون', type: AccountType.liability, parentId: 'a5'),
    Account(id: 'a7', companyId: 'c', code: '3', name: 'Revenue', nameEn: 'Revenue', nameAr: 'الإيرادات', type: AccountType.revenue, isPostable: false),
    Account(id: 'a8', companyId: 'c', code: '31010001', name: 'Sales', nameEn: 'Sales', nameAr: 'المبيعات', type: AccountType.revenue, parentId: 'a7'),
  ];

  @override
  Future<List<Account>> fetchAccounts() async => [...accounts];

  @override
  Future<String> suggestCode({String? parentId}) async => '9';

  @override
  noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Future<void> _shoot(WidgetTester tester, GlobalKey key, String name) async {
  await tester.runAsync(() async {
    final boundary =
        key.currentContext!.findRenderObject() as RenderRepaintBoundary;
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
  });
}

void main() {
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

  testWidgets('the chart of accounts', (tester) async {
    tester.view.physicalSize = const Size(1366, 768);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final key = GlobalKey();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          chartOfAccountsDataSourceProvider.overrideWithValue(_Source()),
          currentUserProvider.overrideWithValue(
            const AppUser(
              id: 'u',
              username: 'accountant',
              fullName: 'Accountant',
              companyId: 'c',
              isSuperAdmin: true,
            ),
          ),
          exportCapabilitiesProvider.overrideWith(
            (ref) async => ExportCapabilities.unknown,
          ),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: RepaintBoundary(
            key: key,
            child: const Scaffold(body: ChartOfAccountsScreen()),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'chart-of-accounts-ar');
  });
}
