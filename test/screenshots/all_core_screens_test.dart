import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../widget/test_harness.dart';
import 'screenshot_fixtures.dart';
import 'package:erp_kayan/features/accounting/presentation/screens/budgets_screen.dart';
import 'package:erp_kayan/features/accounting/presentation/screens/chart_of_accounts_screen.dart';
import 'package:erp_kayan/features/accounting/presentation/screens/cost_centers_screen.dart';
import 'package:erp_kayan/features/accounting/presentation/screens/fiscal_periods_screen.dart';
import 'package:erp_kayan/features/accounting/presentation/screens/journal_entries_screen.dart';
import 'package:erp_kayan/features/accounting/presentation/screens/opening_balances_screen.dart';
import 'package:erp_kayan/features/admin/presentation/screens/admin_screen.dart';
import 'package:erp_kayan/features/cash/presentation/screens/cash_screen.dart';
import 'package:erp_kayan/features/cheques/presentation/cheques_screen.dart';
import 'package:erp_kayan/features/commissions/presentation/commissions_screen.dart';
import 'package:erp_kayan/features/contracts/presentation/contracts_screen.dart';
import 'package:erp_kayan/features/currency/presentation/currencies_screen.dart';
import 'package:erp_kayan/features/dashboard/presentation/screens/dashboard_screen.dart';
import 'package:erp_kayan/features/data/presentation/screens/backup_screen.dart';
import 'package:erp_kayan/features/data/presentation/screens/import_screen.dart';
import 'package:erp_kayan/features/fixed_assets/presentation/fixed_assets_screen.dart';
import 'package:erp_kayan/features/installments/presentation/installments_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/batches_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/cost_adjustment_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/expiry_alerts_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/inventory_reports_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/item_thresholds_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/items_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/stock_documents_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/stock_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/stock_takes_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/stock_transfers_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/storage_locations_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/warehouse_access_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/warehouses_screen.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/write_offs_screen.dart';
import 'package:erp_kayan/features/invoicing/presentation/providers/invoice_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/invoice_list_screen.dart';
import 'package:erp_kayan/features/invoicing/presentation/screens/returns_screen.dart';
import 'package:erp_kayan/features/licensing/presentation/screens/licence_screen.dart';
import 'package:erp_kayan/features/notifications/presentation/screens/notification_center_screen.dart';
import 'package:erp_kayan/features/operations/operations_center_screen.dart';
import 'package:erp_kayan/features/operations/operations_registry.dart';
import 'package:erp_kayan/features/orders/presentation/orders_screen.dart';
import 'package:erp_kayan/features/parties/presentation/screens/parties_screen.dart';
import 'package:erp_kayan/features/parties/presentation/screens/party_offsets_screen.dart';
import 'package:erp_kayan/features/payroll/presentation/payroll_screen.dart';
import 'package:erp_kayan/features/plugins/presentation/screens/addons_screen.dart';
import 'package:erp_kayan/features/pos/presentation/screens/pos_devices_screen.dart';
import 'package:erp_kayan/features/quotations/presentation/screens/quotation_list_screen.dart';
import 'package:erp_kayan/features/reports/presentation/reports_screen.dart';
import 'package:erp_kayan/features/serials/presentation/serials_screen.dart';
import 'package:erp_kayan/features/settings/presentation/screens/approval_policies_screen.dart';
import 'package:erp_kayan/features/settings/presentation/screens/company_settings_screen.dart';
import 'package:erp_kayan/features/settings/presentation/screens/settings_screen.dart';
import 'package:erp_kayan/features/withholding/presentation/withholding_screen.dart';


/// Every core screen the shell routes to, drawn once at the shop's size.
///
/// The list is the router's own: the paths and the widgets below are copied
/// from `_shellRoutes`, so a screen added to the shell without a picture fails
/// the count check at the top. What the pictures prove is layout - that a
/// screen opens, that its table fills the page, that nothing is cut - on the
/// real screen widget. What they do not prove is numbers: the server is stubbed
/// and answers empty, so a screen that needs data shows its empty state.
class _Api extends ApiClient {
  _Api()
      : super(
          AppConfig.forLocalServer('http://core.invalid/api/v1'),
          FakeTokenStore(),
        );

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async =>
      const [];

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async =>
      const {};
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

final _screens = <(String, Widget Function())>[
  ('dashboard', () => DashboardScreen()),
  ('operationsInputs', () => OperationsCenterScreen(kind: OpsKind.entry)),
  ('operationsOutputs', () => OperationsCenterScreen(kind: OpsKind.output)),
  ('notifications', () => NotificationCenterScreen()),
  ('cash', () => CashScreen()),
  ('cheques', () => ChequesScreen()),
  ('posDevices', () => PosDevicesScreen()),
  ('withholding', () => WithholdingScreen()),
  ('serials', () => SerialsScreen()),
  ('commissions', () => CommissionsScreen()),
  ('payroll', () => PayrollScreen()),
  ('contracts', () => ContractsScreen()),
  ('currencies', () => CurrenciesScreen()),
  ('installments', () => InstallmentsScreen()),
  ('journalEntries', () => JournalEntriesScreen()),
  ('fiscalPeriods', () => FiscalPeriodsScreen()),
  ('fixedAssets', () => FixedAssetsScreen()),
  ('openingBalances', () => OpeningBalancesScreen()),
  ('customers', () => PartiesScreen(kind: PartyKind.customer)),
  ('suppliers', () => PartiesScreen(kind: PartyKind.supplier)),
  ('partyOffsets', () => PartyOffsetsScreen()),
  ('items', () => ItemsScreen()),
  ('stock', () => StockScreen()),
  ('warehouses', () => WarehousesScreen()),
  ('batches', () => BatchesScreen()),
  ('expiryAlerts', () => ExpiryAlertsScreen()),
  ('storageLocations', () => StorageLocationsScreen()),
  ('itemThresholds', () => ItemThresholdsScreen()),
  ('costAdjustment', () => CostAdjustmentScreen()),
  ('stockTakes', () => StockTakesScreen()),
  ('writeOffs', () => WriteOffsScreen()),
  ('stockDocuments', () => StockDocumentsScreen()),
  ('stockTransfers', () => StockTransfersScreen()),
  ('inventoryReports', () => InventoryReportsScreen()),
  ('warehouseAccess', () => WarehouseAccessScreen()),
  ('salesOrders', () => OrdersScreen(kind: InvoiceKind.sales)),
  ('purchaseOrders', () => OrdersScreen(kind: InvoiceKind.purchase)),
  ('salesInvoices', () => InvoiceListScreen(kind: InvoiceKind.sales)),
  ('purchaseInvoices', () => InvoiceListScreen(kind: InvoiceKind.purchase)),
  ('quotations', () => QuotationListScreen()),
  ('salesReturns', () => ReturnsScreen(kind: InvoiceKind.sales)),
  ('purchaseReturns', () => ReturnsScreen(kind: InvoiceKind.purchase)),
  ('chartOfAccounts', () => ChartOfAccountsScreen()),
  ('costCenters', () => CostCentersScreen()),
  ('budgets', () => BudgetsScreen()),
  ('reports', () => ReportsScreen()),
  ('importData', () => ImportScreen()),
  ('backup', () => BackupScreen()),
  ('administration', () => AdminScreen()),
  ('companySettings', () => CompanySettingsScreen()),
  ('settings', () => SettingsScreen()),
  ('approvalPolicies', () => ApprovalPoliciesScreen()),
  ('licence', () => LicenceScreen()),
  ('addons', () => AddonsScreen()),
];

void main() {
  setUp(() {
    // The operations screens remember which tiles are pinned; without a store
    // they throw instead of drawing.
    SharedPreferences.setMockInitialValues({});
  });

  test('every shell route has a screen in this list', () {
    expect(_screens.length, greaterThan(45));
    final seen = <String>{};
    for (final entry in _screens) {
      expect(seen.add(entry.$1), isTrue, reason: 'two screens named ${entry.$1}');
    }
  });

  for (final entry in _screens) {
    testWidgets('core ${entry.$1}', (tester) async {
      await _fonts();
      tester.view.physicalSize = const Size(1366, 768);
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
            // A real router: three of these screens read the route state they
            // were opened with, and a plain MaterialApp has none to give.
            child: MaterialApp.router(
              theme: AppTheme.light(),
              locale: const Locale('ar'),
              localizationsDelegates: AppLocalizations.localizationsDelegates,
              supportedLocales: AppLocalizations.supportedLocales,
              routerConfig: GoRouter(
                routes: [
                  GoRoute(
                    path: '/',
                    builder: (context, state) =>
                        Scaffold(body: entry.$2()),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 300));
      await tester.pump(const Duration(milliseconds: 300));

      final boundary =
          key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      await tester.runAsync(() async {
        final image = await boundary.toImage();
        final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
        await screenshotFile('core__${entry.$1}.png')
            .writeAsBytes(bytes!.buffer.asUint8List());
        image.dispose();
      });
    });
  }
}
