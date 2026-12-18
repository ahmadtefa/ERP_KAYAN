import 'package:flutter/gestures.dart' show PointerScrollEvent, PointerSignalEvent;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show ScrollCacheExtent;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../features/auth/domain/role_names.dart';
import '../../features/auth/presentation/providers/auth_providers.dart';
import '../../features/auth/presentation/widgets/user_photo.dart';
import '../../features/licensing/presentation/widgets/licence_gate.dart';
import '../../features/notifications/presentation/screens/notification_center_screen.dart';
import '../../features/search/presentation/search_dialog.dart';
import '../../features/plugins/domain/plugin_screen.dart';
import '../../features/plugins/presentation/providers/plugins_providers.dart';
import '../../features/settings/presentation/providers/edition_provider.dart';
import '../../features/settings/presentation/providers/locale_provider.dart';
import '../../features/settings/presentation/providers/appearance_provider.dart';
import '../../shared/extensions/l10n_extension.dart';
import '../../shared/widgets/app_error_dialog.dart';
import '../../shared/widgets/brand_emblem.dart';
import '../../shared/widgets/company_brand_mark.dart';
import '../router/draft_exit_guard.dart';
import '../router/app_router.dart';
import '../theme/design_tokens.dart';

part 'shell_parts/nav_model.dart';
part 'shell_parts/nav_state.dart';
part 'shell_parts/nav_helpers.dart';
part 'shell_parts/sidebar.dart';

Color _sidebarText(BuildContext context) => Theme.of(context).brightness==Brightness.dark ? AppColors.onSidebar : Theme.of(context).colorScheme.onSurface;
Color _sidebarMuted(BuildContext context) => Theme.of(context).brightness==Brightness.dark ? AppColors.onSidebarMuted : Theme.of(context).colorScheme.onSurfaceVariant;

class ErpShell extends ConsumerStatefulWidget {
  const ErpShell({super.key, required this.currentPath, required this.child, this.guardKey});

  final String currentPath;
  final Widget child;
  /// Key for the current route when it registers a draft exit guard.
  final ValueKey<String>? guardKey;

  static const _wideBreakpoint = 900.0;
  static const _extendedBreakpoint = 1280.0;

  @override
  ConsumerState<ErpShell> createState() => _ErpShellState();
}

class _ErpShellState extends ConsumerState<ErpShell> {
  final ScrollController _navScrollController = ScrollController();

  /// Answers "may I leave this guard?" on behalf of screens that hold no
  /// page-level draft.
  ///
  /// `DraftExitGuard.canLeave` answers false for a key nobody registered, which
  /// is the right default: a missing registration is not evidence that a draft
  /// is clean. But nine inventory screens are listed in `_guardedShellPaths`
  /// and never register, so their answer was always "no" and go_router refused
  /// to leave the route. Nothing was thrown and nothing was drawn - the menu
  /// simply did not respond, which is the freeze the operator reported.
  ///
  /// The shell sits above every screen and already knows the route's
  /// [ErpShell.guardKey], so it can hold the floor: register a guard that
  /// permits leaving unless the screen itself registered a stricter one. The
  /// screens that do own drafts keep their own guard, because `register` for
  /// the same key replaces this one. Replacing is not stacking, so when such a
  /// screen later removes its guard the floor is *not* restored - [build] has
  /// to claim it again, or the restrictive default returns while the shell is
  /// still on screen.
  late Future<bool> Function() _permissiveExit;

  /// Captured in initState: `ref` may no longer be usable while this state is
  /// being disposed, and leaving a key registered is worse than a lookup.
  late DraftExitGuard _guard;

  /// The exact key this shell registered, so it can only ever release its own.
  ValueKey<String>? _heldKey;

  bool _floorCheckScheduled = false;

  @override
  void initState() {
    super.initState();
    _permissiveExit = () async => true;
    _guard = ref.read(draftExitGuardProvider);
    _claimGuardFloor();
  }

  /// Registers the permissive guard for the route's key. A parent's
  /// `initState` runs before its child's, so this floor is claimed first and a
  /// screen that owns a draft registers afterwards for the same key, replacing
  /// it - a real draft guard always outranks this one.
  void _claimGuardFloor() {
    final key = widget.guardKey;
    // Ask the map, not `_heldKey`: a screen may have replaced the floor since it
    // was last claimed, and `_heldKey` would then be stale while the map holds
    // somebody else's callback. Registering over that would disarm a real draft
    // guard, so the map is the only safe question.
    if (key == null || _guard.has(key)) return;
    _guard.register(key, _permissiveExit);
    _heldKey = key;
  }

  @override
  void didUpdateWidget(covariant ErpShell oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.guardKey != widget.guardKey) {
      // Release the key we actually hold. `widget` is already the new widget
      // here, so reading `widget.guardKey` would leave the old key registered
      // and open for the rest of the session.
      _releaseGuardFloor();
      _claimGuardFloor();
    }
  }

  void _releaseGuardFloor() {
    final key = _heldKey;
    if (key == null) return;
    _guard.unregister(key, _permissiveExit);
    _heldKey = null;
  }

  /// Re-establishes the floor if the key is free.
  ///
  /// A draft screen replaces the floor with its own guard and removes it again
  /// when it closes. The map holds one callback per key, so that removal does
  /// not restore the floor - the key would simply be gone, and the restrictive
  /// default would take over while the shell is still on screen. That is the
  /// original freeze, arriving late. Called from `build`, which runs whenever a
  /// child removes its guard, so the floor is re-claimed exactly when needed.
  void _scheduleGuardFloor() {
    if (widget.guardKey == null || _floorCheckScheduled) return;
    _floorCheckScheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _floorCheckScheduled = false;
      if (!mounted) return;
      final key = widget.guardKey;
      if (key == null) return;
      if (!_guard.has(key)) _claimGuardFloor();
    });
  }

  @override
  void dispose() {
    _releaseGuardFloor();
    _navScrollController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final width = MediaQuery.sizeOf(context).width;
    final isWide = width >= ErpShell._wideBreakpoint;
    final topNavigation = isWide && (ref.watch(appearanceProvider).value?.topNavigation ?? false);
    final isExtendedByWidth = width >= ErpShell._extendedBreakpoint;
    final isManuallyCollapsed = ref.watch(_sidebarManuallyCollapsedProvider);
    final isExtended = isExtendedByWidth && !isManuallyCollapsed;
    final items = _navigationItems(context);
    final collapsed = ref.watch(_collapsedNavProvider);
    void toggleGroup(String key) => ref.read(_collapsedNavProvider.notifier).toggle(key);
    final selectedIndex = _selectedIndex(items);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final isInputs = widget.currentPath == AppRoutes.operationsInputs;
    final isOutputs = widget.currentPath == AppRoutes.operationsOutputs;
    // The centres are not sidebar entries. Do not mislabel them as Dashboard
    // (the fallback when no sidebar item matches).
    // An add-on's form screen is not a menu entry, so the menu cannot name it.
    // Its own title and its add-on's section are what the top bar should say.
    final addonHere = _addonItemForPath();
    final topItem = isInputs || isOutputs
        ? _NavItem(
            widget.currentPath,
            isInputs ? Icons.input_rounded : Icons.description_rounded,
            isInputs ? (arabic ? 'المدخلات' : 'Inputs') : (arabic ? 'المخرجات' : 'Outputs'),
            group: _NavGroup.overview,
          )
        : (addonHere ?? items[selectedIndex]);

    // A draft screen that closes removes its guard, and the map keeps one
    // callback per key, so the floor does not come back on its own. Re-claim it
    // after this frame if the key is free, otherwise the restrictive default
    // would take over while this shell is still on screen - the original freeze
    // arriving late.
    _scheduleGuardFloor();

    return Scaffold(
      backgroundColor: Theme.of(context).scaffoldBackgroundColor,
      drawer: isWide
          ? null
          : _ModuleDrawer(
              items: items,
              current: widget.currentPath,
              collapsed:collapsed,
              onToggle:toggleGroup,
            ),
      body: SafeArea(
        bottom: false,
        child: Row(
          children: [
            if (isWide && !topNavigation)
              _Sidebar(
                items: items,
                selectedPath: isInputs || isOutputs || addonHere != null
                    ? widget.currentPath
                    : items[selectedIndex].path,
                extended: isExtended,
                scrollController: _navScrollController,
                collapsed: collapsed,
                onToggle: toggleGroup,
                onToggleCollapse: isExtendedByWidth
                    ? ref.read(_sidebarManuallyCollapsedProvider.notifier).toggle
                    : null,
              ),
            Expanded(
              child: Column(
                children: [
                  _TopBar(
                    item: topItem,
                    sectionLabel: isInputs || isOutputs
                        ? (arabic ? 'العمليات' : 'Operations')
                        : _sectionLabel(topItem, arabic),
                    isWide: isWide,
                    isExtended: isExtended,
                    guardKey: widget.guardKey,
                    onOpenMenu: ref.read(_collapsedNavProvider.notifier).close,
                  ),
                  if(topNavigation) _TopDropdownNavigation(items:items,current:widget.currentPath),
                  Expanded(
                    child: LicenceGate(
                      currentPath: widget.currentPath,
                      child: widget.child,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  /// The module a path belongs to. Editors live under their list route
  /// (`/sales/quotations/new`), so the longest matching prefix wins — a
  /// prefixed match is what keeps the header saying "Quotations" while the
  /// new-quotation form is open.
  int _selectedIndex(List<_NavItem> items) {
    var bestIndex = 0;
    var bestLength = -1;
    for (var index = 0; index < items.length; index += 1) {
      final path = items[index].path;
      final matches =
          widget.currentPath == path ||
          widget.currentPath.startsWith('$path/');
      if (matches && path.length > bestLength) {
        bestIndex = index;
        bestLength = path.length;
      }
    }
    return bestIndex;
  }

  List<_NavItem> _navigationItems(BuildContext context) {
    final l10n = context.l10n;
    final user = ref.watch(currentUserProvider);
    final items = [
      _NavItem(
        AppRoutes.dashboard,
        Icons.space_dashboard_outlined,
        l10n.dashboard,
        group: _NavGroup.overview,
      ),
      _NavItem(
        AppRoutes.cash,
        Icons.account_balance_outlined,
        l10n.cashAndBanks,
        permissions: const [
          'cash.accounts.read',
          'cash.vouchers.read',
          'cash.reports.read',
        ],
        group: _NavGroup.accounting,
        // Banks & cashboxes are their own section in daily use, with their
        // own teal, even though they sit under the accounting heading.
        accentOverride: SectionAccents.cash,
      ),
      _NavItem(
        AppRoutes.cheques,
        Icons.payments_outlined,
        Localizations.localeOf(context).languageCode == 'ar' ? 'الشيكات' : 'Cheques',
        permissions: const ['cheques.read'],
        group: _NavGroup.accounting,
        accentOverride: SectionAccents.cash,
      ),
      // The tills themselves: registered here, paired with a one-time code read
      // off this screen, and stopped when they are no longer used. One grant
      // covers all three, because they are one job.
      _NavItem(
        AppRoutes.posDevices,
        Icons.point_of_sale_outlined,
        Localizations.localeOf(context).languageCode == 'ar'
            ? 'أجهزة نقاط البيع'
            : 'POS devices',
        permissions: const ['pos.devices.manage'],
        group: _NavGroup.sales,
      ),
      _NavItem(
        AppRoutes.withholding,
        Icons.percent_outlined,
        Localizations.localeOf(context).languageCode == 'ar' ? 'ضريبة الخصم والإضافة' : 'Withholding tax',
        permissions: const ['withholding.read'],
        group: _NavGroup.accounting,
        accentOverride: SectionAccents.cash,
      ),
      _NavItem(
        AppRoutes.journalEntries,
        Icons.menu_book_outlined,
        l10n.journalEntries,
        permissions: const ['accounting.journal.read'],
        group: _NavGroup.accounting,
      ),
      _NavItem(
        AppRoutes.fiscalPeriods,
        Icons.event_available_outlined,
        l10n.fiscalPeriods,
        permissions: const ['accounting.periods.read'],
        group: _NavGroup.accounting,
      ),
      _NavItem(
        AppRoutes.fixedAssets,
        Icons.precision_manufacturing_outlined,
        l10n.fixedAssets,
        permissions: const ['accounting.fixedassets.read'],
        group: _NavGroup.accounting,
      ),
      _NavItem(
        AppRoutes.openingBalances,
        Icons.tune_outlined,
        l10n.openingBalancesTitle,
        // Seeing the figures needs the read grant; changing them needs manage.
        permissions: const [
          'accounting.openingbalances.read',
          'accounting.openingbalances.manage',
        ],
        group: _NavGroup.accounting,
      ),
      _NavItem(
        AppRoutes.chartOfAccounts,
        Icons.account_tree_outlined,
        l10n.chartOfAccounts,
        permissions: const ['accounting.accounts.read'],
        group: _NavGroup.accounting,
      ),
      // The cost-center dimension and its plans sit beside the chart of
      // accounts: they are accounting master data, not a settings screen.
      _NavItem(
        AppRoutes.costCenters,
        Icons.workspaces_outline,
        l10n.costCenters,
        permissions: const ['accounting.costcenters.read'],
        group: _NavGroup.accounting,
      ),
      _NavItem(
        AppRoutes.budgets,
        Icons.savings_outlined,
        l10n.budgets,
        permissions: const ['accounting.budgets.read', 'company.totals.read'],
        requireAll: true,
        group: _NavGroup.accounting,
      ),
      _NavItem(
        AppRoutes.customers,
        Icons.people_outline,
        l10n.customers,
        permissions: const ['parties.customers.read'],
        group: _NavGroup.parties,
      ),
      _NavItem(
        AppRoutes.suppliers,
        Icons.local_shipping_outlined,
        l10n.suppliers,
        permissions: const ['parties.suppliers.read'],
        group: _NavGroup.parties,
      ),
      _NavItem(
        AppRoutes.partyOffsets,
        Icons.compare_arrows,
        Localizations.localeOf(context).languageCode == 'ar'
            ? 'مقاصة الأطراف'
            : 'Party settlements',
        permissions: const ['parties.suppliers.read'],
        group: _NavGroup.parties,
      ),
      _NavItem(
        AppRoutes.items,
        Icons.category_outlined,
        l10n.items,
        permissions: const ['inventory.items.read'],
        group: _NavGroup.inventory,
      ),
      _NavItem(
        AppRoutes.stock,
        Icons.inventory_2_outlined,
        // Not l10n.stock: the section above is already called "المخزون", and
        // an item with the same name as its own heading reads as a mistake.
        Localizations.localeOf(context).languageCode == 'ar' ? 'أرصدة المخزون' : 'Stock balances',
        permissions: const ['inventory.stock.read'],
        group: _NavGroup.inventory,
      ),
      // The twenty reports the inventory module can answer, read from the
      // server's own catalogue so the two lists cannot drift apart.
      _NavItem(
        AppRoutes.inventoryReports,
        Icons.insights_outlined,
        Localizations.localeOf(context).languageCode == 'ar'
            ? 'تقارير المخزون'
            : 'Inventory reports',
        permissions: const ['inventory.stock.read'],
        group: _NavGroup.inventory,
      ),
      _NavItem(
        AppRoutes.stockTransfers,
        Icons.swap_horiz_rounded,
        Localizations.localeOf(context).languageCode == 'ar'
            ? 'التحويلات المخزنية'
            : 'Stock transfers',
        permissions: const ['inventory.transfer.read'],
        group: _NavGroup.inventory,
      ),
      // Everything that is not a voucher. The voucher list is its own screen
      // and is left exactly as it is.
      _NavItem(
        AppRoutes.stockDocuments,
        Icons.description_outlined,
        Localizations.localeOf(context).languageCode == 'ar'
            ? 'مستندات المخزون'
            : 'Stock documents',
        permissions: const ['inventory.stock.read'],
        group: _NavGroup.inventory,
      ),
      // Where the stock above is actually kept. Reading the list needs the
      // warehouses grant, which is a different question from reading stock.
      _NavItem(
        AppRoutes.warehouses,
        Icons.warehouse_outlined,
        Localizations.localeOf(context).languageCode == 'ar'
            ? 'المخازن'
            : 'Warehouses',
        permissions: const ['inventory.warehouses.read'],
        group: _NavGroup.inventory,
      ),
      // The reorder numbers behind the reorder report. Reading them is the
      // warehouse grant, which is what the backend checks on this route -
      // there is no inventory.thresholds.read in the catalogue.
      _NavItem(
        AppRoutes.itemThresholds,
        Icons.rule_outlined,
        Localizations.localeOf(context).languageCode == 'ar'
            ? 'حدود الأصناف'
            : 'Item thresholds',
        permissions: const ['inventory.warehouses.read'],
        group: _NavGroup.inventory,
      ),
      // The price of what is already on the shelf, changed on its own. Its own
      // grant: seeing stock is not permission to re-value it.
      _NavItem(
        AppRoutes.costAdjustment,
        Icons.price_change_outlined,
        Localizations.localeOf(context).languageCode == 'ar'
            ? 'تسوية تكلفة'
            : 'Cost adjustment',
        permissions: const ['inventory.cost-adjust.manage'],
        group: _NavGroup.inventory,
      ),
      // The lots behind the stock. Reading them is its own grant: a person can
      // be allowed to see quantities without seeing what each lot cost.
      _NavItem(
        AppRoutes.batches,
        Icons.qr_code_scanner_outlined,
        Localizations.localeOf(context).languageCode == 'ar'
            ? 'الدفعات'
            : 'Batches',
        permissions: const ['inventory.batches.read'],
        group: _NavGroup.inventory,
      ),
      // The shelf list behind the alerts: what has expired, what is about to
      // and what is still good. Same grant as the lots themselves - a person
      // allowed to see a lot is allowed to know its date - while pressing
      // "scan now" additionally needs the notification-management grant, which
      // the screen checks and the server enforces.
      _NavItem(
        AppRoutes.expiryAlerts,
        Icons.event_busy_outlined,
        Localizations.localeOf(context).languageCode == 'ar'
            ? 'تنبيهات انتهاء الصلاحية'
            : 'Expiry alerts',
        permissions: const ['inventory.batches.read'],
        group: _NavGroup.inventory,
      ),
      // Where inside the warehouse the goods are. The backend serves these
      // under the warehouse grants, so no new permission is invented here.
      _NavItem(
        AppRoutes.storageLocations,
        Icons.grid_view_outlined,
        Localizations.localeOf(context).languageCode == 'ar'
            ? 'مواقع التخزين'
            : 'Storage locations',
        permissions: const ['inventory.warehouses.read'],
        group: _NavGroup.inventory,
      ),
      // Counting, and the approval that makes a difference real.
      _NavItem(
        AppRoutes.stockTakes,
        Icons.fact_check_outlined,
        Localizations.localeOf(context).languageCode == 'ar'
            ? 'الجرد'
            : 'Stock takes',
        permissions: const ['inventory.stocktake.read'],
        group: _NavGroup.inventory,
      ),
      // Losses with their own number, their own approval and their own
      // journal: a stock document of kind WRITE_OFF, not a mystery adjustment.
      _NavItem(
        AppRoutes.writeOffs,
        Icons.delete_forever_outlined,
        Localizations.localeOf(context).languageCode == 'ar'
            ? 'إعدام المخزون التالف'
            : 'Stock write-offs',
        permissions: const ['inventory.stock.read'],
        group: _NavGroup.inventory,
      ),
      _NavItem(
        AppRoutes.serials,
        Icons.qr_code_2_outlined,
        Localizations.localeOf(context).languageCode == 'ar' ? 'الأرقام التسلسلية والضمان' : 'Serial numbers and warranty',
        permissions: const ['serials.read'],
        group: _NavGroup.inventory,
      ),
      // Who may enter which shelf. Reading it and changing it are two grants,
      // and the entry needs only the first: the screen says which is missing
      // rather than hiding itself from someone allowed to look.
      _NavItem(
        AppRoutes.warehouseAccess,
        Icons.key_outlined,
        Localizations.localeOf(context).languageCode == 'ar'
            ? 'من يدخل أي مخزن'
            : 'Warehouse access',
        permissions: const ['inventory.warehouse.access.read'],
        group: _NavGroup.inventory,
      ),
      _NavItem(
        AppRoutes.salesOrders,
        Icons.playlist_add_check_outlined,
        Localizations.localeOf(context).languageCode == 'ar' ? 'أوامر البيع' : 'Sales orders',
        permissions: const ['sales.orders.read'],
        group: _NavGroup.sales,
      ),
      _NavItem(
        AppRoutes.salesInvoices,
        Icons.point_of_sale_outlined,
        l10n.salesInvoices,
        permissions: const ['sales.invoices.read'],
        group: _NavGroup.sales,
      ),
      _NavItem(
        AppRoutes.installments,
        Icons.event_repeat_outlined,
        Localizations.localeOf(context).languageCode == 'ar' ? 'أقساط العملاء' : 'Customer installments',
        permissions: const ['installments.read'],
        group: _NavGroup.sales,
      ),
      _NavItem(
        AppRoutes.commissions,
        Icons.percent_outlined,
        Localizations.localeOf(context).languageCode == 'ar' ? 'عمولات المندوبين' : 'Sales-rep commissions',
        permissions: const ['commissions.read'],
        group: _NavGroup.sales,
      ),
      _NavItem(
        AppRoutes.contracts,
        Icons.engineering_outlined,
        Localizations.localeOf(context).languageCode == 'ar' ? 'العقود والمستخلصات' : 'Contracts and progress claims',
        permissions: const ['contracts.read'],
        group: _NavGroup.sales,
      ),
      _NavItem(
        AppRoutes.currencies,
        Icons.currency_exchange,
        Localizations.localeOf(context).languageCode == 'ar' ? 'العملات وأسعار الصرف' : 'Currencies and rates',
        permissions: const ['currency.read'],
        group: _NavGroup.accounting,
      ),
      _NavItem(
        AppRoutes.payroll,
        Icons.badge_outlined,
        Localizations.localeOf(context).languageCode == 'ar' ? 'الرواتب وشؤون العاملين' : 'Payroll and HR',
        permissions: const ['payroll.run.read', 'hr.employee.read', 'hr.attendance.read', 'hr.loan.read', 'payroll.settings.read'],
        group: _NavGroup.administration,
      ),
      _NavItem(
        AppRoutes.quotations,
        Icons.request_quote_outlined,
        l10n.quotations,
        permissions: const ['sales.quotations.read'],
        group: _NavGroup.sales,
      ),
      _NavItem(
        AppRoutes.salesReturns,
        Icons.assignment_return_outlined,
        l10n.salesReturns,
        permissions: const ['sales.returns.read'],
        group: _NavGroup.sales,
      ),
      _NavItem(
        AppRoutes.purchaseOrders,
        Icons.playlist_add_check_outlined,
        Localizations.localeOf(context).languageCode == 'ar' ? 'أوامر الشراء' : 'Purchase orders',
        permissions: const ['purchases.orders.read'],
        group: _NavGroup.purchases,
      ),
      _NavItem(
        AppRoutes.purchaseInvoices,
        Icons.shopping_cart_outlined,
        l10n.purchaseInvoices,
        permissions: const ['purchases.invoices.read'],
        group: _NavGroup.purchases,
      ),
      _NavItem(
        AppRoutes.purchaseReturns,
        Icons.keyboard_return_outlined,
        l10n.purchaseReturns,
        permissions: const ['purchases.returns.read'],
        group: _NavGroup.purchases,
      ),
      _NavItem(
        AppRoutes.reports,
        Icons.bar_chart_outlined,
        l10n.reports,
        permissions: const ['reports.read'],
        group: _NavGroup.insights,
      ),
      // Import and the backup tools stay reachable for anyone signed in:
      // their own endpoints still check the resource they touch, and hiding
      // the import screen would strand the opening-balance review button
      // that links to it.
      _NavItem(
        AppRoutes.importData,
        Icons.upload_file_outlined,
        l10n.importData,
        group: _NavGroup.administration,
      ),
      _NavItem(
        AppRoutes.backup,
        Icons.verified_user_outlined,
        l10n.backupTitle,
        permissions: const ['admin.backup'],
        group: _NavGroup.administration,
      ),
      _NavItem(
        AppRoutes.administration,
        Icons.admin_panel_settings_outlined,
        l10n.administration,
        permissions: const ['admin.users.manage', 'admin.roles.manage', 'admin.audit.read'],
        group: _NavGroup.administration,
      ),
      _NavItem(
        AppRoutes.companySettings,
        Icons.business_outlined,
        l10n.companySettings,
        permissions: const ['admin.company.manage'],
        group: _NavGroup.administration,
      ),
      _NavItem(
        AppRoutes.settings,
        Icons.settings_outlined,
        l10n.settings,
        group: _NavGroup.administration,
      ),
      // Add-ons get a door of their own. Installing one is the owner's
      // decision, but turning one on is the decision of the administrator of
      // the company it runs in - and a company created after the first one has
      // its own administrator, who is deliberately not the program's owner.
      // Offering the entry to the owner alone hid the only place a key can be
      // entered in every company but the first.
      if ((user?.isSuperAdmin ?? false) ||
          (user?.can('admin.company.manage') ?? false))
        _NavItem(
          AppRoutes.addons,
          Icons.extension_outlined,
          l10n.addons,
          group: _NavGroup.addons,
        ),
    ];
    // While the session is still being restored there is no user yet. The
    // router sends a signed-out visitor to the login screen, so the menu is
    // never actually seen in this state; showing everything keeps the previous
    // behaviour instead of flashing an empty rail.
    if (user == null) return items;
    // A company running one of the narrower editions sees only the screens the
    // server keeps open for it; the rest of the menu would be refused anyway.
    final edition = ref.watch(editionModeProvider).value;
    final visible = items
        .where((item) => item.allows(user.can))
        .where((item) => _editionAllows(edition, item.path))
        .toList(growable: false);
    return [...visible, ..._addonItems(can: user.can, isOwner: user.isSuperAdmin)];
  }

  /// The menu entries an enabled add-on brings with it: one section per add-on,
  /// named after it, and inside it one entry per list screen it declares.
  ///
  /// The server answers `/plugins/screens` with the screens of the add-ons
  /// **enabled for this company** and nothing else, so an add-on that is
  /// installed but off, or removed, has no entry here and no section at all -
  /// there is nothing to hide, because it was never offered.
  ///
  /// A form screen is an action, not a destination: it belongs on the screen
  /// that starts it (a button there), so it is not a menu entry.
  List<_NavItem> _addonItems({required bool Function(String) can, required bool isOwner}) {
    final screens = ref.watch(pluginScreensProvider).asData?.value ?? const <PluginScreen>[];
    if (screens.isEmpty) return const [];
    final items = <_NavItem>[];
    for (final screen in screens) {
      if (screen.type != PluginScreenType.list) continue;
      final permission = screen.permission;
      final allowed = permission == null || isOwner || can(permission);
      if (!allowed) continue;
      items.add(
        _NavItem(
          screen.route,
          _addonIcons[screen.pluginId] ?? Icons.extension_rounded,
          screen.titleAr,
          // The enum slot is only the bucket the entry is drawn from; the
          // section it is shown in is the add-on's own, below.
          group: _NavGroup.addons,
          addon: _AddonNavGroup(pluginId: screen.pluginId, label: screen.pluginNameAr),
        ),
      );
    }
    return items;
  }

  /// The menu entry for an add-on screen the menu does not list: a form opened
  /// from a row or from a button. Without it the top bar would fall back to the
  /// first entry and call an order-status form "Dashboard".
  _NavItem? _addonItemForPath() {
    final path = widget.currentPath;
    if (!path.startsWith('/addons/')) return null;
    final parts = path.split('/');
    if (parts.length < 4) return null;
    final pluginId = parts[2];
    final screenId = parts[3];
    final screens = ref.watch(pluginScreensProvider).asData?.value ?? const <PluginScreen>[];
    final screen = screens
        .where((s) => s.pluginId == pluginId && s.id == screenId)
        .firstOrNull;
    if (screen == null) return null;
    return _NavItem(
      path,
      _addonIcons[pluginId] ?? Icons.extension_rounded,
      screen.titleAr,
      group: _NavGroup.addons,
      addon: _AddonNavGroup(pluginId: pluginId, label: screen.pluginNameAr),
    );
  }

  /// The section an entry is shown under, in the person's language.
  String _sectionLabel(_NavItem item, bool arabic) =>
      item.addon?.label ?? _Sidebar._groupLabel(item.group, arabic);
}

/// Whether the menu offers a screen under the edition this company runs.
bool _editionAllows(EditionMode? edition, String path) => switch (edition) {
      EditionMode.warehouseOnly => isWarehouseOnlyPath(path),
      EditionMode.contractingOnly => isContractingOnlyPath(path),
      _ => true,
    };

/// The permanent navigation column.
