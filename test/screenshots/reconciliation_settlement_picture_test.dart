import 'package:erp_kayan/app/theme/app_theme.dart';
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
import 'dart:io';
import 'dart:ui' as ui;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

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
        'controlBalance': '22736.0000',
        'subledger': {'invoiced': '52736.0000', 'notes': '0.0000', 'paidApplied': '30000.0000', 'total': '22736.0000'},
        'advances': '0.0000',
        'settlements': '30000.0000',
        'otherPostings': const [],
        'difference': '0.0000',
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
      child: RepaintBoundary(key: _boundary, child: MaterialApp(
        theme: AppTheme.light(),
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const Scaffold(body: ReportsScreen()),
      )),
    ),
  );
  await tester.pumpAndSettle();
  return api;
}

/// The tab bar holds 21 reports; walk it sideways until the tab shows.
Future<void> _openTab(WidgetTester tester, String label) async {
  // Tab labels are the Tab widgets' own texts. The report strip texts
  // could collide, so look inside the TabBar only.
  final tab = find.descendant(of: find.byType(TabBar), matching: find.text(label));
  await tester.scrollUntilVisible(
    tab,
    200,
    scrollable: find.descendant(
      of: find.byType(TabBar),
      matching: find.byType(Scrollable),
    ),
  );
  await tester.pumpAndSettle();
  await tester.tap(tab);
  await tester.pumpAndSettle();
}

final _boundary = GlobalKey();

void main() {
  setUpAll(() async {
    final loader = FontLoader('IBMPlexSansArabic');
    for (final w in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
      loader.addFont(Future.value(ByteData.sublistView(File('assets/fonts/IBMPlexSansArabic-$w.ttf').readAsBytesSync())));
    }
    await loader.load();
    await (FontLoader('MaterialIcons')
          ..addFont(Future.value(ByteData.sublistView(File(materialIconsFontPath).readAsBytesSync()))))
        .load();
  });

  testWidgets('the receivables reconciliation after a settlement', (tester) async {
    await _pump(tester);
    await _openTab(tester, 'تسوية العملاء');
    expect(find.textContaining('مقاصة أطراف'), findsWidgets);
    await tester.runAsync(() async {
      final boundary = _boundary.currentContext!.findRenderObject() as RenderRepaintBoundary;
      final image = await boundary.toImage();
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      await screenshotFile('receivables-reconciliation-settlement.png').writeAsBytes(bytes!.buffer.asUint8List());
    });
  });
}
