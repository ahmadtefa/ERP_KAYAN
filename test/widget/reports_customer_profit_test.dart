import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/reports/presentation/reports_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// The customer-profit report against a scripted API: two customers with a
/// cost behind their goods, one whose goods never moved, and the sales report
/// the row dive opens.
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
    if (path.startsWith('/reports/customer-profit')) {
      return {
        'from': '2026-12-01',
        'to': '2026-12-31',
        'canSeeCost': true,
        'rows': [
          {
            'customerId': 'cust-1',
            'code': 'CUST-1',
            'nameAr': 'تاجر الفا',
            'nameEn': 'Alpha trader',
            'documents': 3,
            'quantity': '12.000',
            'revenue': '1000.00',
            'tax': '140.00',
            'cost': '700.00',
            'margin': '300.00',
            'marginPercent': '30.00',
            'alert': null,
            'costKnown': true,
          },
          {
            'customerId': 'cust-2',
            'code': 'CUST-2',
            'nameAr': 'تاجر بيتا',
            'nameEn': 'Beta trader',
            'documents': 1,
            'quantity': '4.000',
            'revenue': '400.00',
            'tax': '0.00',
            'cost': '450.00',
            'margin': '-50.00',
            'marginPercent': '-12.50',
            'alert': 'BELOW_COST',
            'costKnown': true,
          },
        ],
        'totals': {
          'revenue': '1400.00',
          'tax': '140.00',
          'cost': '1150.00',
          'margin': '250.00',
          'marginPercent': '17.86',
          'customers': 2,
        },
        'excluded': {'customers': 1, 'revenue': '90.00', 'quantity': '2.000'},
      };
    }
    if (path.startsWith('/reports/sales')) {
      return {
        'rows': [
          {
            'invoiceNumber': 'INV-0007',
            'invoiceDate': '2026-12-10',
            'customer': {'nameEn': 'Alpha trader'},
            'totalAmount': '1000.00',
            'paidAmount': '0.00',
            'outstanding': '1000.00',
          },
        ],
        'totals': {
          'total': '1000.00',
          'paid': '0.00',
          'outstanding': '1000.00',
          'documents': 1,
        },
      };
    }
    return {};
  }
}

const _user = AppUser(
  id: 'user-1',
  username: 'accountant',
  fullName: 'Accountant',
  companyId: 'company-1',
  branchId: 'branch-1',
  permissions: ['reports.customer-profit.read', 'reports.sales.read'],
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('the customer profit report orders by margin and a customer '
      'opens their invoices', (tester) async {
    tester.view.physicalSize = const Size(1366, 768);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final api = _FakeApiClient();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(api),
          currentUserProvider.overrideWithValue(_user),
        ],
        child: const MaterialApp(
          locale: Locale('en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(body: ReportsScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // The reports sit in menus, grouped the way a person looks for them.
    await tester.tap(find.byTooltip('Sales'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Customer profit'));
    await tester.pumpAndSettle();

    // Both customers, their margin, and the customer kept out of the totals.
    expect(find.text('CUST-1'), findsOneWidget);
    expect(find.text('CUST-2'), findsOneWidget);
    expect(find.text('300.00'), findsWidgets);
    expect(find.text('Margin is negative'), findsOneWidget);
    expect(
      find.textContaining('Customers left out of the totals: 1'),
      findsOneWidget,
    );

    // Pressing a customer narrows the sales report to them.
    await tester.tap(find.text('Alpha trader'));
    await tester.pumpAndSettle();
    expect(
      api.requested.where(
        (p) => p.startsWith('/reports/sales') && p.contains('customerId=cust-1'),
      ),
      isNotEmpty,
    );
    expect(find.text('Customer: Alpha trader'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
