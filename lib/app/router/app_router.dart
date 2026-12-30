import 'draft_exit_guard.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../features/agriculture/presentation/screens/agriculture_home_screen.dart';
import '../../features/agriculture/presentation/screens/cycle_workspace_screen.dart';
import '../../features/cheques/presentation/cheques_screen.dart';
import '../../features/withholding/presentation/withholding_screen.dart';
import '../../features/commissions/presentation/commissions_screen.dart';
import '../../features/currency/presentation/currencies_screen.dart';
import '../../features/contracts/presentation/contracts_screen.dart';
import '../../features/payroll/presentation/payroll_screen.dart';
import '../../features/installments/presentation/installments_screen.dart';
import '../../features/serials/presentation/serials_screen.dart';
import '../../features/accounting/presentation/screens/budgets_screen.dart';
import '../../features/accounting/presentation/screens/chart_of_accounts_screen.dart';
import '../../features/accounting/presentation/screens/cost_centers_screen.dart';
import '../../features/accounting/presentation/screens/fiscal_periods_screen.dart';
import '../../features/fixed_assets/presentation/fixed_assets_screen.dart';
import '../../features/admin/presentation/screens/admin_screen.dart';
import '../../features/accounting/presentation/screens/journal_entries_screen.dart';
import '../../features/accounting/presentation/screens/opening_balances_screen.dart';
import '../../features/auth/presentation/providers/auth_providers.dart';
import '../../features/auth/presentation/screens/login_screen.dart';
import '../../features/cash/presentation/screens/cash_screen.dart';
import '../../features/cash/presentation/screens/cash_statement_screen.dart';
import '../../features/dashboard/presentation/screens/dashboard_screen.dart';
import '../../features/data/presentation/screens/backup_screen.dart';
import '../../features/data/presentation/screens/import_screen.dart';
import '../../features/inventory/presentation/screens/items_screen.dart';
import '../../features/inventory/presentation/screens/stock_screen.dart';
import '../../features/inventory/presentation/screens/warehouses_screen.dart';
import '../../features/inventory/presentation/screens/batches_screen.dart';
import '../../features/inventory/presentation/screens/expiry_alerts_screen.dart';
import '../../features/notifications/presentation/screens/notification_center_screen.dart';
import '../../features/inventory/presentation/screens/storage_locations_screen.dart';
import '../../features/inventory/presentation/screens/item_thresholds_screen.dart';
import '../../features/inventory/presentation/screens/cost_adjustment_screen.dart';
import '../../features/inventory/presentation/screens/stock_takes_screen.dart';
import '../../features/inventory/presentation/screens/write_offs_screen.dart';
import '../../features/inventory/presentation/screens/stock_documents_screen.dart';
import '../../features/inventory/presentation/screens/stock_transfers_screen.dart';
import '../../features/inventory/presentation/screens/inventory_reports_screen.dart';
import '../../features/inventory/presentation/screens/warehouse_access_screen.dart';
import '../../features/invoicing/presentation/providers/invoice_providers.dart';
import '../../features/licensing/presentation/screens/licence_screen.dart';
import '../../features/invoicing/presentation/screens/invoice_list_screen.dart';
import '../../features/invoicing/presentation/screens/return_editor_screen.dart';
import '../../features/invoicing/presentation/screens/returns_screen.dart';
import '../../features/parties/presentation/screens/parties_screen.dart';
import '../../features/parties/presentation/screens/party_offsets_screen.dart';
import '../../features/orders/presentation/orders_screen.dart';
import '../../features/quotations/presentation/screens/quotation_editor_screen.dart';
import '../../features/quotations/presentation/screens/quotation_list_screen.dart';
import '../../features/operations/operations_center_screen.dart';
import '../../features/operations/operations_registry.dart';
import '../../features/reports/presentation/reports_screen.dart';
import '../../features/pos/presentation/screens/pos_devices_screen.dart';
import '../../features/settings/presentation/screens/company_settings_screen.dart';
import '../../features/settings/presentation/screens/approval_policies_screen.dart';
import '../../features/settings/presentation/providers/edition_provider.dart';
import '../../features/plugins/presentation/screens/addons_screen.dart';
import '../../features/plugins/presentation/screens/plugin_screen_page.dart';
import '../../features/settings/presentation/screens/settings_screen.dart';
import '../shell/erp_shell.dart';

/// Bridges Riverpod session state to a [Listenable] that `GoRouter` can watch.
class AuthRouterNotifier extends ChangeNotifier {
  AuthRouterNotifier(Ref ref) {
    ref.listen(authControllerProvider, (_, _) => notifyListeners());
    // The edition arrives after sign-in; a warehouse-only company is moved off
    // the screens it does not use as soon as it is known.
    ref.listen(editionModeProvider, (_, _) => notifyListeners());
  }
}

final _routerNotifierProvider = Provider<AuthRouterNotifier>(
  AuthRouterNotifier.new,
);

class AppRoutes {
  AppRoutes._();

  static const login = '/login';
  /// Where the owner installs and enables add-ons.
  static const dashboard = '/dashboard';
  static const chartOfAccounts = '/accounting/chart-of-accounts';
  static const costCenters = '/accounting/cost-centers';
  static const budgets = '/accounting/budgets';
  static const journalEntries = '/accounting/journal-entries';
  static const fiscalPeriods = '/accounting/fiscal-periods';
  static const fixedAssets = '/accounting/fixed-assets';
  static const openingBalances = '/accounting/opening-balances';
  static const cash = '/cash';
  static const cheques = '/cheques';
  static const withholding = '/withholding';
  static const serials = '/inventory/serials';
  static const commissions = '/sales/commissions';
  static const payroll = '/hr/payroll';
  static const contracts = '/sales/contracts';
  static const currencies = '/accounting/currencies';
  static const installments = '/sales/installments';
  static const customers = '/parties/customers';
  static const suppliers = '/parties/suppliers';
  static const partyOffsets = '/parties/offsets';
  static const items = '/inventory/items';
  static const stock = '/inventory/stock';
  static const salesOrders = '/sales/orders';
  static const purchaseOrders = '/purchases/orders';
  static const salesInvoices = '/sales/invoices';
  static const purchaseInvoices = '/purchases/invoices';
  static const quotations = '/sales/quotations';
  static const quotationNew = '/sales/quotations/new';
  static const salesReturns = '/sales/returns';
  static const purchaseReturns = '/purchases/returns';
  static const salesReturnNew = '/sales/returns/new';
  static const purchaseReturnNew = '/purchases/returns/new';
  static const reports = '/reports';
  static const importData = '/data/import';
  static const backup = '/data/backup';
  static const administration = '/administration';
  static const companySettings = '/settings/company';
  static const settings = '/settings';
  /// The farm program's home: the cycles running now and the harvest due.
  static const agriculture = '/agriculture';
  /// One crop cycle, opened from a card on the farm home.
  static String agricultureCycle(String number) =>
      '/agriculture/cycle/${Uri.encodeComponent(number)}';
  static const licence = '/settings/licence';
  static const addons = '/settings/addons';
  static const approvalPolicies = '/settings/approvals';

  /// The tills that sell into the company: registered, paired and stopped here.
  static const posDevices = '/pos/devices';

  // Inventory sub-screens. The routes are declared here so the navigation and
  // the screens can be added one at a time; a path is only registered in the
  // router once its screen exists, so none of these is reachable yet.
  static const warehouses = '/inventory/warehouses';
  static const batches = '/inventory/batches';
  static const expiryAlerts = '/inventory/expiry-alerts';
  static const notifications = '/notifications';
  static const storageLocations = '/inventory/locations';
  static const itemThresholds = '/inventory/thresholds';
  static const costAdjustment = '/inventory/cost-adjustment';
  static const stockTakes = '/inventory/stock-takes';
  static const writeOffs = '/inventory/write-offs';
  static const warehouseAccess = '/inventory/warehouse-access';
  static const inventoryReports = '/inventory/reports';
  static const stockDocuments = '/inventory/documents';
  static const stockTransfers = '/inventory/stock-transfers';
  static const operationsInputs = '/operations/inputs';
  static const operationsOutputs = '/operations/outputs';
}

final routerProvider = Provider<GoRouter>((ref) {
  final notifier = ref.watch(_routerNotifierProvider);

  return GoRouter(
    initialLocation: AppRoutes.login,
    refreshListenable: notifier,
    redirect: (context, state) {
      final auth = ref.read(authControllerProvider);
      final location = state.matchedLocation;

      // While the persisted session is still being restored, do not redirect:
      // bouncing to /login first would flash the login screen on every start.
      if (auth.isLoading && auth.value == null) return null;

      final isSignedIn = auth.value != null;
      final onLogin = location == AppRoutes.login;

      if (!isSignedIn) return onLogin ? null : AppRoutes.login;
      final edition = effectiveEdition(ref.read(editionModeProvider).value);
      if (edition == EditionMode.warehouseOnly) {
        if (onLogin || !isWarehouseOnlyPath(location)) return warehouseOnlyHome;
      }
      if (edition == EditionMode.contractingOnly) {
        if (onLogin || !isContractingOnlyPath(location)) return contractingOnlyHome;
      }
      if (edition == EditionMode.agricultureOnly) {
        if (onLogin || !isAgricultureOnlyPath(location)) return agricultureOnlyHome;
      }
      if (onLogin) return AppRoutes.dashboard;
      // A quotation editor opened from a saved or shared address needs the same
      // permission as the button that normally opens it; without it the person
      // lands on the quotation list instead of an editor the server will refuse.
      final isQuotationEditor =
          location == AppRoutes.quotationNew ||
          (location.startsWith('${AppRoutes.quotations}/') && location.endsWith('/edit'));
      if (isQuotationEditor) {
        final user = ref.read(currentUserProvider);
        if (user != null && !user.can('sales.quotations.manage')) return AppRoutes.quotations;
      }
      return null;
    },
    routes: [
      GoRoute(
        path: AppRoutes.login,
        builder: (context, state) => const LoginScreen(),
      ),
      GoRoute(
        path: AppRoutes.salesReturnNew,
        onExit: (context, state) => ref.read(currentUserProvider) == null
            ? true : ref.read(draftExitGuardProvider).canLeave(state.pageKey),
        builder: (context, state) => ErpShell(
          currentPath: AppRoutes.salesReturns,
          guardKey: state.pageKey,
          child: ReturnEditorScreen(kind: InvoiceKind.sales, navigationKey: state.pageKey),
        ),
      ),
      GoRoute(
        path: AppRoutes.purchaseReturnNew,
        onExit: (context, state) => ref.read(currentUserProvider) == null
            ? true : ref.read(draftExitGuardProvider).canLeave(state.pageKey),
        builder: (context, state) => ErpShell(
          currentPath: AppRoutes.purchaseReturns,
          guardKey: state.pageKey,
          child: ReturnEditorScreen(kind: InvoiceKind.purchase, navigationKey: state.pageKey),
        ),
      ),
      GoRoute(
        path: AppRoutes.quotationNew,
        onExit: (context, state) => ref.read(currentUserProvider) == null
            ? true : ref.read(draftExitGuardProvider).canLeave(state.pageKey),
        builder: (context, state) => ErpShell(
          currentPath: AppRoutes.quotations,
          guardKey: state.pageKey,
          child: QuotationEditorScreen(navigationKey: state.pageKey),
        ),
      ),
      GoRoute(
        path: '${AppRoutes.quotations}/:id/edit',
        onExit: (context, state) => ref.read(currentUserProvider) == null
            ? true : ref.read(draftExitGuardProvider).canLeave(state.pageKey),
        builder: (context, state) => ErpShell(
          currentPath: AppRoutes.quotations,
          guardKey: state.pageKey,
          child: QuotationEditorScreen(
            key: ValueKey('quotation-edit-${state.pathParameters['id']}'),
            navigationKey: state.pageKey,
            quotationId: state.pathParameters['id'],
          ),
        ),
      ),
      GoRoute(
        path: '${AppRoutes.openingBalances}/:id',
        onExit: (_, state) => ref.read(currentUserProvider) == null
            ? true : ref.read(draftExitGuardProvider).canLeave(state.pageKey),
        builder: (context, state) => ErpShell(
          currentPath: AppRoutes.openingBalances,
          guardKey: state.pageKey,
          child: OpeningBalancesScreen(
            documentId: state.pathParameters['id'],
            navigationKey: state.pageKey,
          ),
        ),
      ),
      // One box or bank's statement. A screen rather than a dialogue: it
      // carries a period, an opening balance and a printout, and the whole
      // page is the report.
      GoRoute(
        path: '/cash/accounts/:id/statement',
        builder: (context, state) => ErpShell(
          currentPath: AppRoutes.cash,
          child: CashStatementScreen(
            cashAccountId: state.pathParameters['id'] ?? '',
          ),
        ),
      ),
      // The farm program's home and one crop cycle. Both are the program's own
      // screens - the add-on keeps the data and the rules, the program draws
      // the day - so a farm opens on its cycles rather than on a trading
      // dashboard it has no numbers for.
      GoRoute(
        path: AppRoutes.agriculture,
        builder: (context, state) => ErpShell(
          currentPath: AppRoutes.agriculture,
          child: const AgricultureHomeScreen(),
        ),
      ),
      GoRoute(
        path: '/agriculture/cycle/:number',
        builder: (context, state) => ErpShell(
          currentPath: AppRoutes.agriculture,
          child: CycleWorkspaceScreen(
            number: state.pathParameters['number'] ?? '',
          ),
        ),
      ),
      // An add-on's own screen. The frame draws it; the add-on supplies no UI
      // code, only the screen's name and the columns or fields it wants. The
      // route carries both ids, so two add-ons can be open without colliding.
      GoRoute(
        path: '/addons/:plugin/:screen',
        builder: (context, state) {
          final plugin = state.pathParameters['plugin'] ?? '';
          final screen = state.pathParameters['screen'] ?? '';
          return ErpShell(
            currentPath: '/addons/$plugin/$screen',
            guardKey: state.pageKey,
            child: AddonScreenGate(
              pluginId: plugin,
              screenId: screen,
              navigationKey: state.pageKey,
              // A form opened from a row carries that row's value in the
              // address, so the number is filled rather than retyped.
              initial: state.uri.queryParameters,
            ),
          );
        },
      ),
      for (final route in _shellRoutes)
        GoRoute(
          path: route.path,
          onExit: _guardedShellPaths.contains(route.path)
            ? (context,state) => ref.read(currentUserProvider) == null
                ? true : ref.read(draftExitGuardProvider).canLeave(state.pageKey)
            : null,
          builder: (context, state) => ErpShell(currentPath: route.path,
            guardKey: _guardedShellPaths.contains(route.path) ? state.pageKey : null,
            child:route.path == AppRoutes.operationsInputs
              ? const OperationsCenterScreen(kind: OpsKind.entry)
              : route.path == AppRoutes.operationsOutputs
              ? const OperationsCenterScreen(kind: OpsKind.output)
              : route.path == AppRoutes.administration
              ? AdminScreen(navigationKey:state.pageKey)
              : route.path == AppRoutes.chartOfAccounts
              ? ChartOfAccountsScreen(navigationKey:state.pageKey)
              : route.path == AppRoutes.budgets
              ? BudgetsScreen(navigationKey:state.pageKey)
              : route.path == AppRoutes.fiscalPeriods
              ? FiscalPeriodsScreen(navigationKey:state.pageKey)
              : route.path == AppRoutes.fixedAssets
              ? FixedAssetsScreen(navigationKey:state.pageKey)
              : route.path == AppRoutes.costCenters
              ? CostCentersScreen(navigationKey:state.pageKey)
              : route.path == AppRoutes.items
              ? ItemsScreen(navigationKey:state.pageKey)
              : route.path == AppRoutes.customers
                ? PartiesScreen(kind:PartyKind.customer,navigationKey:state.pageKey)
                : route.path == AppRoutes.suppliers
                  ? PartiesScreen(kind:PartyKind.supplier,navigationKey:state.pageKey)
                  : route.path == AppRoutes.cash
              ? CashScreen(navigationKey:state.pageKey)
              : route.path == AppRoutes.journalEntries
              ? JournalEntriesScreen(navigationKey:state.pageKey)
              : route.path == AppRoutes.companySettings
                ? CompanySettingsScreen(navigationKey:state.pageKey)
              : route.path == AppRoutes.salesInvoices
                ? InvoiceListScreen(
                    kind: InvoiceKind.sales,
                    navigationKey: state.pageKey,
                    initialInvoiceId: state.uri.queryParameters['invoice'],
                  )
                : route.path == AppRoutes.purchaseInvoices
                  ? InvoiceListScreen(
                      kind: InvoiceKind.purchase,
                      navigationKey: state.pageKey,
                      initialInvoiceId: state.uri.queryParameters['invoice'],
                    )
                  : route.path == AppRoutes.salesOrders
                    ? OrdersScreen(
                        kind: InvoiceKind.sales,
                        navigationKey: state.pageKey,
                        initialOrderId: state.uri.queryParameters['order'],
                      )
                    : route.path == AppRoutes.purchaseOrders
                      ? OrdersScreen(
                          kind: InvoiceKind.purchase,
                          navigationKey: state.pageKey,
                          initialOrderId: state.uri.queryParameters['order'],
                        )
                      : route.path == AppRoutes.stock
                        ? StockScreen(
                            navigationKey: state.pageKey,
                            autoCreateVoucherKind: state.uri.queryParameters['voucher'],
                          )
                        : route.path == AppRoutes.warehouses
                          ? WarehousesScreen(navigationKey: state.pageKey)
                          : route.path == AppRoutes.openingBalances
                            ? OpeningBalancesScreen(navigationKey: state.pageKey)
                          : route.path == AppRoutes.batches
                            ? BatchesScreen()
                            : route.path == AppRoutes.storageLocations
                              ? StorageLocationsScreen()
                              : route.path == AppRoutes.itemThresholds
                                ? ItemThresholdsScreen()
                              : route.path == AppRoutes.costAdjustment
                                ? CostAdjustmentScreen()
                                : route.path == AppRoutes.stockTakes
                                  ? StockTakesScreen()
                                  : route.path == AppRoutes.installments
                                    ? InstallmentsScreen()
                                  : route.path == AppRoutes.currencies
                                    ? CurrenciesScreen()
                                  : route.path == AppRoutes.contracts
                                    ? ContractsScreen()
                                  : route.path == AppRoutes.payroll
                                    ? PayrollScreen()
                                  : route.path == AppRoutes.commissions
                                    ? CommissionsScreen()
                                  : route.path == AppRoutes.serials
                                    ? SerialsScreen()
                                  : route.path == AppRoutes.withholding
                                    ? WithholdingScreen()
                                  : route.path == AppRoutes.cheques
                                    ? ChequesScreen()
                                  : route.path == AppRoutes.writeOffs
                                    ? WriteOffsScreen()
                                    : route.path == AppRoutes.stockDocuments
                                      ? StockDocumentsScreen(navigationKey: state.pageKey)
                                      : route.path == AppRoutes.stockTransfers
                                        ? StockTransfersScreen()
                                      : route.path == AppRoutes.inventoryReports
                                        ? InventoryReportsScreen(
                                            initialReportSlug: state.uri.queryParameters['report'],
                                            initialItemId: state.uri.queryParameters['itemId'],
                                            initialItemLabel: state.uri.queryParameters['itemName'],
                                          )
                                        : route.path == AppRoutes.reports
                                          ? ReportsScreen(initialTab: state.uri.queryParameters['tab'])
                                          : route.path == AppRoutes.warehouseAccess
                                            ? WarehouseAccessScreen()
                                            : route.path == AppRoutes.posDevices
                                              ? PosDevicesScreen(navigationKey: state.pageKey)
                                            : route.child),
        ),
    ],
  );
});

const _guardedShellPaths = <String>{
  AppRoutes.administration, AppRoutes.chartOfAccounts, AppRoutes.budgets, AppRoutes.fiscalPeriods, AppRoutes.fixedAssets, AppRoutes.costCenters, AppRoutes.items, AppRoutes.customers, AppRoutes.suppliers, AppRoutes.partyOffsets, AppRoutes.cash, AppRoutes.cheques, AppRoutes.withholding, AppRoutes.serials, AppRoutes.commissions, AppRoutes.payroll, AppRoutes.contracts, AppRoutes.currencies, AppRoutes.installments, AppRoutes.companySettings, AppRoutes.journalEntries, AppRoutes.salesInvoices, AppRoutes.purchaseInvoices,
  AppRoutes.salesOrders, AppRoutes.purchaseOrders, AppRoutes.stock,
  AppRoutes.warehouses, AppRoutes.openingBalances,
  AppRoutes.batches,
  AppRoutes.expiryAlerts,
  AppRoutes.storageLocations,
  AppRoutes.itemThresholds,
  AppRoutes.costAdjustment,
  AppRoutes.stockTakes,
  AppRoutes.writeOffs,
  AppRoutes.stockDocuments,
  AppRoutes.stockTransfers,
  AppRoutes.inventoryReports,
  AppRoutes.warehouseAccess,
  AppRoutes.notifications,
  AppRoutes.operationsInputs,
  AppRoutes.operationsOutputs,
};

/// Every authenticated screen, in the order the navigation shows them.
const _shellRoutes = <({String path, Widget child})>[
  (path: AppRoutes.dashboard, child: DashboardScreen()),
  (
    path: AppRoutes.operationsInputs,
    child: OperationsCenterScreen(kind: OpsKind.entry),
  ),
  (
    path: AppRoutes.operationsOutputs,
    child: OperationsCenterScreen(kind: OpsKind.output),
  ),
  (path: AppRoutes.notifications, child: NotificationCenterScreen()),
  (path: AppRoutes.cash, child: CashScreen()),
  (path: AppRoutes.cheques, child: ChequesScreen()),
  (path: AppRoutes.posDevices, child: PosDevicesScreen()),
  (path: AppRoutes.withholding, child: WithholdingScreen()),
  (path: AppRoutes.serials, child: SerialsScreen()),
  (path: AppRoutes.commissions, child: CommissionsScreen()),
  (path: AppRoutes.payroll, child: PayrollScreen()),
  (path: AppRoutes.contracts, child: ContractsScreen()),
  (path: AppRoutes.currencies, child: CurrenciesScreen()),
  (path: AppRoutes.installments, child: InstallmentsScreen()),
  (path: AppRoutes.journalEntries, child: JournalEntriesScreen()),
  (path: AppRoutes.fiscalPeriods, child: FiscalPeriodsScreen()),
  (path: AppRoutes.fixedAssets, child: FixedAssetsScreen()),
  (path: AppRoutes.openingBalances, child: OpeningBalancesScreen()),
  (
    path: AppRoutes.customers,
    child: PartiesScreen(kind: PartyKind.customer),
  ),
  (
    path: AppRoutes.suppliers,
    child: PartiesScreen(kind: PartyKind.supplier),
  ),
  (path: AppRoutes.partyOffsets, child: PartyOffsetsScreen()),
  (path: AppRoutes.items, child: ItemsScreen()),
  (path: AppRoutes.stock, child: StockScreen()),
  (path: AppRoutes.warehouses, child: WarehousesScreen()),
  (path: AppRoutes.batches, child: BatchesScreen()),
  (path: AppRoutes.expiryAlerts, child: ExpiryAlertsScreen()),
  (path: AppRoutes.storageLocations, child: StorageLocationsScreen()),
  (path: AppRoutes.itemThresholds, child: ItemThresholdsScreen()),
  (path: AppRoutes.costAdjustment, child: CostAdjustmentScreen()),
  (path: AppRoutes.stockTakes, child: StockTakesScreen()),
  (path: AppRoutes.writeOffs, child: WriteOffsScreen()),
  (path: AppRoutes.stockDocuments, child: StockDocumentsScreen()),
  (path: AppRoutes.stockTransfers, child: StockTransfersScreen()),
  (path: AppRoutes.inventoryReports, child: InventoryReportsScreen()),
  (path: AppRoutes.warehouseAccess, child: WarehouseAccessScreen()),
  (path: AppRoutes.salesOrders, child: OrdersScreen(kind: InvoiceKind.sales)),
  (path: AppRoutes.purchaseOrders, child: OrdersScreen(kind: InvoiceKind.purchase)),
  (
    path: AppRoutes.salesInvoices,
    child: InvoiceListScreen(kind: InvoiceKind.sales),
  ),
  (
    path: AppRoutes.purchaseInvoices,
    child: InvoiceListScreen(kind: InvoiceKind.purchase),
  ),
  (path: AppRoutes.quotations, child: QuotationListScreen()),
  (
    path: AppRoutes.salesReturns,
    child: ReturnsScreen(kind: InvoiceKind.sales),
  ),
  (
    path: AppRoutes.purchaseReturns,
    child: ReturnsScreen(kind: InvoiceKind.purchase),
  ),
  (path: AppRoutes.chartOfAccounts, child: ChartOfAccountsScreen()),
  (path: AppRoutes.costCenters, child: CostCentersScreen()),
  (path: AppRoutes.budgets, child: BudgetsScreen()),
  (path: AppRoutes.reports, child: ReportsScreen()),
  (path: AppRoutes.importData, child: ImportScreen()),
  (path: AppRoutes.backup, child: BackupScreen()),
  (path: AppRoutes.administration, child: AdminScreen()),
  (path: AppRoutes.companySettings, child: CompanySettingsScreen()),
  (path: AppRoutes.settings, child: SettingsScreen()),
  (path: AppRoutes.approvalPolicies, child: ApprovalPoliciesScreen()),
  (path: AppRoutes.licence, child: LicenceScreen()),
  (path: AppRoutes.addons, child: AddonsScreen()),
];
