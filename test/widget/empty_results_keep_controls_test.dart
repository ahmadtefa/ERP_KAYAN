import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/accounting/data/datasources/chart_of_accounts_data_source.dart';
import 'package:erp_kayan/features/accounting/domain/entities/account.dart';
import 'package:erp_kayan/features/accounting/presentation/providers/chart_of_accounts_providers.dart';
import 'package:erp_kayan/features/accounting/presentation/screens/chart_of_accounts_screen.dart';
import 'package:erp_kayan/features/accounting/presentation/screens/journal_entries_screen.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/cash/presentation/screens/cash_screen.dart';
import 'package:erp_kayan/features/cheques/presentation/cheques_screen.dart';
import 'package:erp_kayan/features/data/presentation/providers/data_providers.dart'
    show exportCapabilitiesProvider, ExportCapabilities;
import 'package:erp_kayan/features/installments/presentation/installments_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/stock_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/stock_vouchers_screen.dart';
import 'package:erp_kayan/features/invoicing/presentation/providers/invoice_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/invoice_list_screen.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/returns_screen.dart';
import 'package:erp_kayan/features/notifications/presentation/screens/notification_center_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// A list that comes back empty must not take its own controls away. Every
/// screen here answers with nothing, and the control that would let the user
/// search, filter or refresh has to still be on the screen, with the message
/// saying there is nothing rather than a blank page.
class _EmptyApi extends ApiClient {
  _EmptyApi()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => const [];

  @override
  Future<List<Map<String, dynamic>>> getListAll(
    String path, {
    Map<String, dynamic>? query,
  }) async => const [];

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {'items': <Object>[], 'total': 0, 'blocked': false};

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {'items': <Object>[], 'rows': <Object>[], 'total': 0};

  @override
  int? lastTotalFor(String path) => 0;
}

class _EmptyChart implements ChartOfAccountsDataSource {
  @override
  Future<List<Account>> fetchAccounts() async => const [];

  @override
  Future<String> suggestCode({String? parentId}) async => '1';

  @override
  noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

const _user = AppUser(
  id: 'u',
  username: 'clerk',
  fullName: 'Clerk',
  companyId: 'c',
  branchId: 'b',
  isSuperAdmin: true,
  permissions: [
    'cash.accounts.read',
    'cash.vouchers.read',
    'inventory.stock.read',
    'inventory.items.read',
    'inventory.warehouses.read',
    'accounting.journal.create',
    'cheques.create',
    'installments.manage',
    'notifications.read',
    'accounting.openingbalances.manage',
    'accounting.accounts.read',
  ],
);

Future<void> _pump(
  WidgetTester tester,
  Widget screen, {
  bool chart = false,
}) async {
  tester.view.physicalSize = const Size(1366, 768);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(_EmptyApi()),
        currentUserProvider.overrideWithValue(_user),
        exportCapabilitiesProvider.overrideWith(
          (ref) async => ExportCapabilities.unknown,
        ),
        if (chart) chartOfAccountsDataSourceProvider.overrideWithValue(_EmptyChart()),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: screen,
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('cash: the tabs and the count survive an empty list',
      (tester) async {
    await _pump(tester, const CashScreen());

    expect(find.text('الخزائن والبنوك: 0'), findsOneWidget);
    expect(find.text('سندات القبض والصرف'), findsOneWidget);
  });

  testWidgets('stock vouchers: the search survives an empty list',
      (tester) async {
    await _pump(tester, const StockVouchersScreen());

    expect(find.text('المعروض: 0'), findsOneWidget);
    expect(find.byType(TextField), findsOneWidget);
  });

  testWidgets('stock balances: the search and the count survive',
      (tester) async {
    await _pump(tester, const StockScreen());

    expect(find.text('الأصناف: 0'), findsOneWidget);
    expect(find.byType(TextField), findsOneWidget);
  });

  testWidgets('invoices: the filter and the count survive', (tester) async {
    await _pump(
      tester,
      const Scaffold(body: InvoiceListScreen(kind: InvoiceKind.sales)),
    );

    // The API answers with a total here, so the line prints both numbers.
    expect(find.text('المعروض: 0 · الإجمالي: 0'), findsOneWidget);
    expect(find.text('كل الحالات'), findsOneWidget);
  });

  testWidgets('returns: the filter and the count survive', (tester) async {
    await _pump(tester, const ReturnsScreen(kind: InvoiceKind.sales));

    expect(find.text('المرتجعات: 0'), findsOneWidget);
    expect(find.text('كل الحالات'), findsOneWidget);
  });

  testWidgets('journal entries: the count and the new-entry button survive',
      (tester) async {
    await _pump(tester, const JournalEntriesScreen());

    expect(find.textContaining('المعروض: 0'), findsOneWidget);
    expect(find.text('قيد يومية جديد'), findsOneWidget);
  });

  testWidgets('cheques: the filters and the count survive', (tester) async {
    await _pump(tester, const ChequesScreen());

    expect(find.text('الشيكات: 0'), findsOneWidget);
    expect(find.text('كل الحالات'), findsOneWidget);
  });

  testWidgets('installments: the views and the count survive', (tester) async {
    await _pump(tester, const InstallmentsScreen());

    expect(find.text('الخطط: 0'), findsOneWidget);
    expect(find.text('الأقساط المتأخرة'), findsOneWidget);
  });

  testWidgets('notifications: the filters and the count survive',
      (tester) async {
    await _pump(tester, const NotificationCenterScreen());

    expect(find.text('التنبيهات: 0'), findsOneWidget);
    expect(find.text('كل الأنواع'), findsOneWidget);
  });

  testWidgets('chart of accounts: the search and the count survive',
      (tester) async {
    await _pump(
      tester,
      const Scaffold(body: ChartOfAccountsScreen()),
      chart: true,
    );

    expect(find.text('الحسابات: 0'), findsOneWidget);
    expect(find.byType(TextField), findsOneWidget);
  });
}
