import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/cash/presentation/widgets/cash_statement_table.dart';
import 'package:erp_kayan/features/cash/presentation/widgets/cash_statement_toolbar.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';
import '../screenshots/screenshot_fixtures.dart';

class _Api extends ApiClient {
  _Api()
      : super(
          AppConfig.forLocalServer('http://statement.invalid/api/v1'),
          FakeTokenStore(),
        );
}

Widget _wrap(Widget child) => ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(_Api()),
        currentUserProvider.overrideWithValue(screenshotAdmin),
      ],
      child: MaterialApp(
        theme: AppTheme.light(),
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: Scaffold(body: SizedBox(height: 700, child: child)),
      ),
    );

Map<String, dynamic> _row(
  int index, {
  required String balance,
  String type = 'SALES_INVOICE',
  bool moneyIn = true,
}) =>
    {
      'entryId': 'e-$index',
      'entryNumber': 'JV-${1000 + index}',
      'entryDate': '2026-02-0${index + 1}',
      'sourceType': type,
      'sourceNumber': '${2000 + index}',
      'description': 'حركة رقم $index',
      'debit': moneyIn ? '1500.0000' : '0.0000',
      'credit': moneyIn ? '0.0000' : '1500.0000',
      'runningBalance': balance,
    };

void main() {
  testWidgets('the table draws one row per movement between the two balances',
      (tester) async {
    await tester.pumpWidget(_wrap(CashStatementTable(
      rows: [
        _row(0, balance: '12000.0000'),
        _row(1, balance: '-3500.0000', type: 'CASH_VOUCHER', moneyIn: false),
      ],
      opening: '10500.0000',
      closing: '-3500.0000',
      vertical: ScrollController(),
      horizontal: ScrollController(),
      dayLabel: (raw) => raw,
    )));
    await tester.pumpAndSettle();

    expect(find.text('رصيد أول المدة'), findsOneWidget);
    expect(find.text('رصيد آخر المدة'), findsOneWidget);
    // The document behind a ledger line is named, not left as a raw code,
    // and a voucher is named by the direction the money moved.
    expect(find.text('فاتورة بيع'), findsOneWidget);
    expect(find.text('سند صرف'), findsOneWidget);
    expect(find.text('10,500.00'), findsWidgets);
    expect(find.text('-3,500.00'), findsWidgets);
  });

  testWidgets('an empty period still shows the two balances', (tester) async {
    await tester.pumpWidget(_wrap(CashStatementTable(
      rows: const [],
      opening: '0.0000',
      closing: '0.0000',
      vertical: ScrollController(),
      horizontal: ScrollController(),
      dayLabel: (raw) => raw,
    )));
    await tester.pumpAndSettle();

    expect(find.text('رصيد أول المدة'), findsOneWidget);
    expect(find.text('رصيد آخر المدة'), findsOneWidget);
  });

  testWidgets('the toolbar keeps its controls on one row', (tester) async {
    // A desktop window: below it the labels shrink to icons on purpose.
    tester.view.physicalSize = const Size(1400, 800);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(_wrap(CashStatementToolbar(
      from: '2026-01-01',
      to: '2026-12-27',
      accountId: '77777777-7777-4777-8777-777777777701',
      search: TextEditingController(),
      query: '',
      onQuery: (_) {},
      onPickPeriod: () {},
      onPreset: (_) {},
      onClear: () {},
      onJumpToDate: (_) {},
    )));
    await tester.pumpAndSettle();

    final period = tester.getTopLeft(find.text('2026-01-01  •  2026-12-27'));
    final quick = tester.getTopLeft(find.text('فترة سريعة'));
    // Same band, not one under the other: a stack pushes the data off screen.
    expect((period.dy - quick.dy).abs(), lessThan(6));
  });
}
