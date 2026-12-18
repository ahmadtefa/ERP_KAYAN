import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/cash/presentation/screens/cash_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// «النقدية والبنوك» simplified like the catalogue and the parties screen: the
/// header stops stacking and each tab gets one thin line that says what the tab
/// holds and carries that tab's own buttons.
class _CashApi extends ApiClient {
  _CashApi({this.accounts = _accounts, this.vouchers = _vouchers})
    : super(
         AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
         FakeTokenStore(),
       );

  final List<Map<String, dynamic>> accounts;
  final List<Map<String, dynamic>> vouchers;
  final List<Map<String, dynamic>> transfers = _transfers;

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path.endsWith('/cash/accounts')) return accounts;
    if (path.endsWith('/cash/vouchers')) return vouchers;
    if (path.endsWith('/cash/transfers')) return transfers;
    return const [];
  }

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {'rows': []};
}

const _user = AppUser(
  id: 'u1',
  username: 'clerk',
  fullName: 'Clerk',
  companyId: 'company-1',
  branchId: 'branch-1',
  permissions: [
    'cash.accounts.read',
    'cash.accounts.manage',
    'cash.vouchers.read',
    'cash.vouchers.create',
    'cash.transfers.read',
  ],
);

const _accounts = [
  {'id': 'a1', 'code': 'CASH-1', 'nameAr': 'الخزينة الرئيسية', 'nameEn': 'Main box', 'isActive': true},
  {'id': 'a2', 'code': 'BANK-1', 'nameAr': 'بنك مصر', 'nameEn': 'Bank of Egypt', 'isActive': true},
];

const _vouchers = [
  {'id': 'v1', 'voucherNumber': 'RV-1', 'voucherDate': '2026-12-01', 'kind': 'RECEIPT', 'amount': '1500.0000', 'status': 'POSTED'},
];

const _transfers = [
  {'id': 't1', 'transferNumber': 'TR-1', 'transferDate': '2026-12-02', 'fromCode': 'CASH-1', 'toCode': 'BANK-1', 'amount': '700.0000', 'status': 'POSTED'},
  {'id': 't2', 'transferNumber': 'TR-2', 'transferDate': '2026-12-03', 'fromCode': 'BANK-1', 'toCode': 'CASH-1', 'amount': '200.0000', 'status': 'DRAFT'},
];

Future<_CashApi> _pump(WidgetTester tester, {_CashApi? api}) async {
  tester.view.physicalSize = const Size(1366, 768);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final client = api ?? _CashApi();
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(client),
        currentUserProvider.overrideWithValue(_user),
      ],
      child: MaterialApp(
        theme: AppTheme.light(),
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const CashScreen(),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return client;
}

void main() {
  testWidgets('one line says what the tab holds, buttons on the same line',
      (tester) async {
    await _pump(tester);

    expect(find.text('الخزائن والبنوك: 2'), findsOneWidget);

    // The count and the tab's own button share one horizontal line: the header
    // no longer stacks a separate actions row above the table.
    final countLine = tester.getCenter(find.text('الخزائن والبنوك: 2')).dy;
    final buttonLine = tester.getCenter(find.text('خزينة أو حساب بنكي جديد')).dy;
    expect((countLine - buttonLine).abs(), lessThan(4));
  });

  testWidgets('the thin line sits above the list it describes', (tester) async {
    await _pump(tester);

    final strip = tester.getTopLeft(find.text('الخزائن والبنوك: 2')).dy;
    final firstRow = tester.getTopLeft(find.text('CASH-1')).dy;
    expect(strip, lessThan(firstRow));
  });

  testWidgets('each tab counts its own rows', (tester) async {
    await _pump(tester);

    await tester.tap(find.text('سندات القبض والصرف'));
    await tester.pumpAndSettle();
    expect(find.text('السندات: 1'), findsOneWidget);

    await tester.tap(find.text('التحويلات'));
    await tester.pumpAndSettle();
    expect(find.text('التحويلات: 2'), findsOneWidget);
  });

  testWidgets('an empty tab says zero and shows its empty message',
      (tester) async {
    await _pump(tester, api: _CashApi(accounts: const []));

    expect(find.text('الخزائن والبنوك: 0'), findsOneWidget);
    expect(find.text('لا توجد خزائن أو بنوك بعد'), findsOneWidget);
  });

  testWidgets('an empty vouchers tab says zero too', (tester) async {
    await _pump(tester, api: _CashApi(vouchers: const []));

    await tester.tap(find.text('سندات القبض والصرف'));
    await tester.pumpAndSettle();
    expect(find.text('السندات: 0'), findsOneWidget);
    expect(find.text('لا توجد سندات بعد'), findsOneWidget);
  });

  testWidgets('the header stays one row: title, refresh, then the tabs',
      (tester) async {
    await _pump(tester);

    final title = tester.getCenter(find.text('الخزائن والبنوك').first).dy;
    final refresh = tester.getCenter(find.byIcon(Icons.refresh).first).dy;
    expect((title - refresh).abs(), lessThan(20));

    final tabBar = tester.getTopLeft(find.byType(TabBar)).dy;
    expect(tabBar - title, lessThan(60));
  });
}
