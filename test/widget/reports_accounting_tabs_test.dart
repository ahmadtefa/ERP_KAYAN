import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/accounting/domain/entities/account.dart';
import 'package:erp_kayan/features/accounting/domain/entities/account_type.dart';
import 'package:erp_kayan/features/accounting/presentation/providers/chart_of_accounts_providers.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/reports/presentation/reports_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// The reports screen, driven the way a user drives it, against a
/// scripted API serving the lifecycle scenario's own figures:
/// cash 148,351 with sections 4,951 / −6,600 / 150,000, a receivable
/// held at −250 by an advance. Proves the numbers reach the screen
/// through the real tabs and that a trial-balance row opens its
/// ledger. The server-side truth of the figures belongs to the
/// PostgreSQL integration scenario.
class _FakeApiClient extends ApiClient {
  _FakeApiClient()
    : super(
        const AppConfig(
          environment: AppEnvironment.development,
          apiBaseUrl: 'https://test.invalid/api/v1',
          connectTimeout: Duration(seconds: 1),
          receiveTimeout: Duration(seconds: 1),
        ),
        FakeTokenStore(),
      );

  final List<String> requested = [];

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    requested.add(path);
    if (path.startsWith('/reports/trial-balance')) {
      return {
        'rows': [
          {
            'accountId': 'acc-cash',
            'code': '1101.REC',
            'nameEn': 'Lifecycle cash',
            'opening': '0.0000',
            'debit': '270763.0000',
            'credit': '122412.0000',
            'closing': '148351.0000',
          },
          {
            'accountId': 'acc-capital',
            'code': '3101',
            'nameEn': 'Capital',
            'opening': '0.0000',
            'debit': '0.0000',
            'credit': '150000.0000',
            'closing': '-150000.0000',
          },
        ],
        'totals': {
          'debit': '270763.0000',
          'credit': '272412.0000',
          'closingDebit': '148351.0000',
          'closingCredit': '150000.0000',
          'difference': '0.0000',
        },
      };
    }
    if (path.startsWith('/reports/account-ledger/')) {
      return {
        'opening': '0.0000',
        'closing': '148351.0000',
        'movements': [
          {
            'entryDate': '2024-01-02',
            'entryNumber': 'JV-000001',
            'description': 'Capital',
            'debit': '150000.0000',
            'credit': '0.0000',
            'runningBalance': '150000.0000',
          },
        ],
      };
    }
    if (path.startsWith('/reports/cash-flow')) {
      return {
        'inflows': const [],
        'outflows': const [],
        'sections': [
          {'cashFlowClass': 'operating', 'inflow': '6163.0000', 'outflow': '1212.0000', 'net': '4951.0000'},
          {'cashFlowClass': 'investing', 'inflow': '120000.0000', 'outflow': '126600.0000', 'net': '-6600.0000'},
          {'cashFlowClass': 'financing', 'inflow': '150000.0000', 'outflow': '0.0000', 'net': '150000.0000'},
          {'cashFlowClass': 'unclassified', 'inflow': '0.0000', 'outflow': '0.0000', 'net': '0.0000'},
        ],
        'totals': {
          'opening': '0.0000',
          'inflow': '276163.0000',
          'outflow': '127812.0000',
          'net': '148351.0000',
          'closing': '148351.0000',
        },
      };
    }
    if (path.startsWith('/reports/vat-return')) {
      return {
        'rows': [
          {'side': 'OUTPUT', 'rate': '14.00', 'taxableBase': '1100.0000', 'tax': '154.0000', 'documents': 3},
          {'side': 'INPUT', 'rate': '14.00', 'taxableBase': '500.0000', 'tax': '70.0000', 'documents': 2},
        ],
        'totals': {'outputTax': '154.0000', 'inputTax': '70.0000', 'net': '84.0000'},
      };
    }
    if (path.startsWith('/reports/reconciliation-center')) {
      return {
        'asOf': '2026-10-22',
        'sections': [
          {
            'key': 'receivables',
            'status': 'difference',
            'fullyExplained': true,
            'subledger': '0.0000',
            'control': '-250.0000',
            'difference': '-250.0000',
            'reason': null,
            'details': {'advances': '250.0000', 'unexplained': '0.0000'},
          },
          {
            'key': 'payables',
            'status': 'matched',
            'fullyExplained': true,
            'subledger': '0.0000',
            'control': '0.0000',
            'difference': '0.0000',
            'reason': null,
            'details': {'unexplained': '0.0000'},
          },
          {
            'key': 'inventory',
            'status': 'difference',
            'fullyExplained': false,
            'subledger': '300.0000',
            'control': '325.0000',
            'difference': '-25.0000',
            'reason': null,
            'details': {'controlCode': '1104'},
          },
          {
            'key': 'fixedAssets',
            'status': 'matched',
            'fullyExplained': true,
            'subledger': '1300.0000',
            'control': '1300.0000',
            'difference': '0.0000',
            'reason': null,
            'details': {},
          },
        ],
      };
    }
    if (path.startsWith('/reports/receivables-reconciliation')) {
      return {
        'controlBalance': '-250.0000',
        'subledger': {
          'invoiced': '684.0000',
          'notes': '171.0000',
          'paidApplied': '513.0000',
          'total': '0.0000',
        },
        'advances': '250.0000',
        'otherPostings': const [],
        'difference': '-250.0000',
        'unexplained': '0.0000',
      };
    }
    return {};
  }
}

class _FakeChart extends ChartOfAccountsController {
  @override
  Future<List<Account>> build() async => const [
    Account(
      id: 'acc-cash',
      companyId: 'company-1',
      code: '1101.REC',
      name: 'Lifecycle cash',
      nameEn: 'Lifecycle cash',
      type: AccountType.asset,
    ),
    Account(
      id: 'acc-capital',
      companyId: 'company-1',
      code: '3101',
      name: 'Capital',
      nameEn: 'Capital',
      type: AccountType.equity,
    ),
  ];
}

const _user = AppUser(
  id: 'user-1',
  username: 'accountant',
  fullName: 'Accountant',
  companyId: 'company-1',
  branchId: 'branch-1',
  permissions: [
    'reports.trial-balance.read',
    'reports.account-ledger.read',
    'reports.cash-flow.read',
    'reports.receivables-reconciliation.read',
    'reports.reconciliation-center.read',
    'reports.vat-return.read',
    'accounting.fixedassets.read',
  ],
);

Future<_FakeApiClient> _pump(
  WidgetTester tester, {
  Size size = const Size(1500, 950),
  AppUser user = _user,
}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final api = _FakeApiClient();
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(api),
        currentUserProvider.overrideWithValue(user),
        chartOfAccountsProvider.overrideWith(() => _FakeChart()),
      ],
      child: const MaterialApp(
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: Scaffold(body: ReportsScreen()),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return api;
}

/// Every report the menus offer: open each menu in turn, read the names it
/// holds, and close it. The names live inside the menus now, not on a strip.
Future<Set<String>> _offered(WidgetTester tester) async {
  final names = <String>{};
  final menus = find.byType(PopupMenuButton<int>);
  final count = menus.evaluate().length;
  for (var i = 0; i < count; i++) {
    await tester.ensureVisible(menus.at(i));
    await tester.pumpAndSettle();
    await tester.tap(menus.at(i));
    await tester.pumpAndSettle();
    for (final element in find.byType(PopupMenuItem<int>).evaluate()) {
      final item = element.widget as PopupMenuItem<int>;
      final child = item.child;
      if (child is Text && child.data != null) names.add(child.data!);
    }
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
  }
  return names;
}

/// The reports are grouped in menus now: open each group in turn until the one
/// holding this report shows it, then choose it.
Future<void> _openTab(WidgetTester tester, String label) async {
  final menus = find.byType(PopupMenuButton<int>);
  final count = menus.evaluate().length;
  for (var i = 0; i < count; i++) {
    await tester.ensureVisible(menus.at(i));
    await tester.pumpAndSettle();
    await tester.tap(menus.at(i));
    await tester.pumpAndSettle();
    if (find.text(label).evaluate().isNotEmpty) {
      await tester.tap(find.text(label).last);
      await tester.pumpAndSettle();
      return;
    }
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
  }
  fail('no report menu offers "$label"');
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('only authorized reports appear and the first allowed report loads', (tester) async {
    const restricted = AppUser(
      id: 'restricted', username: 'restricted', fullName: 'Reader',
      companyId: 'company-1', permissions: ['reports.cash-flow.read'],
    );
    final api = await _pump(tester, user: restricted);
    final offered = await _offered(tester);
    expect(offered, contains('Cash flow'));
    expect(offered, isNot(contains('Trial balance')));
    expect(offered, isNot(contains('Reconciliation center')));
    expect(api.requested.any((path) => path.startsWith('/reports/cash-flow')), isTrue);
    expect(api.requested.any((path) => path.startsWith('/reports/trial-balance')), isFalse);
  });

  testWidgets('the VAT return tab shows output, input and the net, and needs its own permission', (tester) async {
    final api = await _pump(tester);
    await _openTab(tester, 'VAT return');
    expect(api.requested.any((p) => p.startsWith('/reports/vat-return?from=')), isTrue);
    expect(find.text('Sales'), findsWidgets);
    expect(find.text('Purchases'), findsWidgets);
    expect(find.textContaining('154'), findsWidgets);
    expect(find.textContaining('70'), findsWidgets);
    expect(find.textContaining('84'), findsWidgets);
    expect(find.textContaining('Net (positive = payable): '), findsOneWidget);
    expect(find.textContaining('Output VAT (sales): '), findsOneWidget);
    expect(find.textContaining('Input VAT (purchases): '), findsOneWidget);
  });

  testWidgets('a reader without the VAT permission does not see the VAT tab', (tester) async {
    const reader = AppUser(
      id: 'r', username: 'r', fullName: 'R', companyId: 'company-1',
      permissions: ['reports.cash-flow.read', 'reports.sales.read'],
    );
    await _pump(tester, user: reader);
    expect(find.text('VAT return'), findsNothing);
  });

  testWidgets('a trial-balance row opens that account in the ledger', (
    tester,
  ) async {
    final api = await _pump(tester);

    expect(find.text('1101.REC'), findsOneWidget);
    expect(find.textContaining('148,351'), findsWidgets);

    await tester.tap(find.text('1101.REC'));
    await tester.pumpAndSettle();

    expect(
      api.requested.any((p) => p.startsWith('/reports/account-ledger/acc-cash')),
      isTrue,
      reason: 'the ledger tab must load the tapped account',
    );
    expect(find.text('JV-000001'), findsOneWidget);
  });

  testWidgets('the cash-flow tab shows balances and IAS 7 sections', (
    tester,
  ) async {
    await _pump(tester);
    await _openTab(tester, 'Cash flow');

    expect(find.textContaining('Opening cash: 0.00'), findsOneWidget);
    expect(find.textContaining('Closing cash: 148,351'), findsOneWidget);
    expect(find.textContaining('Operating: 4,951'), findsOneWidget);
    expect(find.textContaining('Investing: -6,600'), findsOneWidget);
    expect(find.textContaining('Financing: 150,000'), findsOneWidget);
  });

  testWidgets('the receivables reconciliation tab explains its difference', (
    tester,
  ) async {
    await _pump(tester);
    await _openTab(tester, 'Receivables reconciliation');

    expect(find.textContaining('Subledger: 0.00'), findsOneWidget);
    expect(find.textContaining('Control account: -250'), findsOneWidget);
    expect(find.textContaining('Advances held: 250'), findsOneWidget);
    expect(find.textContaining('Unexplained: 0.00'), findsOneWidget);
  });

  testWidgets('the reconciliation centre shows every subledger at once', (
    tester,
  ) async {
    await _pump(tester);
    await _openTab(tester, 'Reconciliation center');

    // Matched, explained and unexplained differences read differently.
    expect(find.text('Matched'), findsNWidgets(2));
    expect(find.text('Explained difference'), findsOneWidget);
    expect(find.text('Difference'), findsWidgets);
    expect(find.text('Receivables reconciliation'), findsWidgets);
    expect(find.text('Inventory reconciliation'), findsOneWidget);
    expect(find.textContaining('-25.00'), findsOneWidget);
  });

  testWidgets('the trial balance is readable on a 390px phone', (tester) async {
    await _pump(tester, size: const Size(390, 844));

    expect(tester.takeException(), isNull,
        reason: 'no overflow in the phone-width trial balance');
    expect(find.text('1101.REC'), findsWidgets);
    expect(find.textContaining('148,351'), findsWidgets);
  });

  testWidgets('the reconciliation centre is readable on a 320px phone', (
    tester,
  ) async {
    // Capture the first framework error WITH its full text: an
    // overflow's "which widget" section lives in the error as
    // raised, not in the summary takeException hands back.
    Object? caught;
    final previousOnError = FlutterError.onError;
    FlutterError.onError = (details) {
      caught ??= details.exception;
      // The exception's own string is the one-line summary; the rich
      // "which widget" sections live in the diagnostics node.
      // ignore: avoid_print — deliberate: CI needs the whole text.
      print(
        'DIAG-BEGIN\n'
        '${details.toDiagnosticsNode(style: DiagnosticsTreeStyle.error).toStringDeep()}\n'
        'DIAG-END',
      );
    };
    try {
      await _pump(tester, size: const Size(320, 700));
      await _openTab(tester, 'Reconciliation center');
    } finally {
      FlutterError.onError = previousOnError;
    }
    // Whatever we intercepted, the framework may also have recorded;
    // drain it so the assertion below is the single verdict.
    tester.takeException();

    expect(caught, isNull, reason: 'no overflow in the phone-width centre');
    expect(find.text('Matched'), findsWidgets);
    // The differing section is further down the list than a phone
    // screen shows at once; scroll it into existence, as a user does.
    await tester.scrollUntilVisible(
      find.textContaining('-25.00'),
      150,
      scrollable: find.byType(Scrollable).last,
    );
    await tester.pumpAndSettle();
    expect(find.textContaining('-25.00'), findsWidgets);
  });
}
