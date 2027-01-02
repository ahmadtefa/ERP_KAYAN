import 'package:flutter/gestures.dart' show PointerScrollEvent, PointerSignalEvent;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show ScrollCacheExtent;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../features/session/presentation/providers/session_lock_provider.dart';
import '../../features/session/presentation/widgets/session_lock_layer.dart';
import 'package:go_router/go_router.dart';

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

Color _sidebarText(BuildContext context) => Theme.of(context).brightness==Brightness.dark ? AppColors.onSidebar : Theme.of(context).colorScheme.onSurface;
Color _sidebarMuted(BuildContext context) => Theme.of(context).brightness==Brightness.dark ? AppColors.onSidebarMuted : Theme.of(context).colorScheme.onSurfaceVariant;

/// One entry in the navigation.
///
/// [permissions] is the set of server permissions that open the module. A
/// module is shown when the account holds **any** of them, because a screen is
/// often usable by more than one job: the cash screen, for instance, is opened
/// by a cashier who only holds `cash.vouchers.read`, not by the accountant who
/// also holds `cash.accounts.read`. Keying the menu to a single permission
/// hid whole modules from people the server would have let in.
///
/// `null` means "no permission needed" (the settings screen, which every
/// signed-in person can use). The server remains the authority: this is a
/// courtesy, not the access rule.
class _NavItem {
  const _NavItem(
    this.path,
    this.icon,
    this.label, {
    this.permissions,
    this.group = _NavGroup.administration,
    this.accentOverride,
    this.requireAll = false,
  });

  final String path;
  final IconData icon;
  final String label;
  final List<String>? permissions;

  /// True when every listed permission is needed (the screen's server call
  /// needs all of them), so the entry is hidden rather than always refused.
  final bool requireAll;
  final _NavGroup group;

  /// A section colour of its own when the entry is a daily destination in
  /// its own right (banks & cashboxes, inside the accounting group).
  final SectionAccent? accentOverride;

  SectionAccent get accent => accentOverride ?? _accentForGroup(group);

  bool allows(bool Function(String) can) {
    final required = permissions;
    if (required == null || required.isEmpty) return true;
    return requireAll ? required.every(can) : required.any(can);
  }
}

/// Where the screens of a company's activity belong in the program's own menu.
///
/// An activity's screens are not a section of their own. A crop cycle is stock
/// work and sits beside the stock screens; a maintenance order sits beside the
/// sales orders it raises; a crop report sits beside the other reports. The
/// person reading the menu cannot tell which screens came with the package and
/// which were always there, which is the point.
///
/// A package cannot answer this itself: its manifest names a screen's route and
/// its permission, not the menu it belongs in. So the map is here, one line per
/// screen, and a screen a newer package adds that this map does not know falls
/// into its activity's own default section rather than disappearing.
/// Where a screen that came with an add-on belongs in the menu.
///
/// The shop's own words, not the package's: an asset is used, not sold; a crop
/// cycle is work, not stock; a harvest *receipt* is stock, the harvest itself
/// is work. Anything that moves goods lives in inventory, anything the person
/// runs lives in operations, anything that is consumed over years lives in
/// assets, and every report lives in insights.
const _activityScreenSections = <String, _NavGroup>{
  // ── assets: used, not sold, and sold one at a time rather than by weight ─
  // The herd is here because a cow is an animal, not a quantity: it is bought
  // once, kept for years and sold as one head. Odoo files livestock the same
  // way, and filing it under stock made Ahmed ask why a cow was in the store.
  'agriculture.lands': _NavGroup.assets,
  'dairy.animals': _NavGroup.assets,
  'maintenance.devices': _NavGroup.assets,
  'maintenance.device-history': _NavGroup.assets,
  'manufacturing-pro.work-centers': _NavGroup.assets,
  // ── operations: what happens, and has a beginning and an end ────────────
  'agriculture.cycles': _NavGroup.operations,
  'agriculture.harvests': _NavGroup.operations,
  'agriculture.harvest-alerts': _NavGroup.operations,
  'dairy.milkings': _NavGroup.operations,
  'dairy.health': _NavGroup.operations,
  'dairy.breedings': _NavGroup.operations,
  'dairy.withdrawal': _NavGroup.operations,
  'dairy.productions': _NavGroup.operations,
  'dairy.production-inputs': _NavGroup.operations,
  'feed-mill.orders': _NavGroup.operations,
  'brick.orders': _NavGroup.operations,
  'maintenance.orders': _NavGroup.operations,
  'manufacturing.productions': _NavGroup.operations,
  'manufacturing-pro.orders': _NavGroup.operations,
  'manufacturing-pro.order-components': _NavGroup.operations,
  'manufacturing-pro.time-log': _NavGroup.operations,
  'manufacturing-pro.quality': _NavGroup.operations,
  // The recipe is the work's own sheet, not a setting: the production order
  // reads it, and a shop changes it when the product changes. Odoo and ERPNext
  // keep bills of materials in manufacturing for the same reason.
  'dairy.rations': _NavGroup.operations,
  'dairy.ration-lines': _NavGroup.operations,
  'manufacturing.recipes': _NavGroup.operations,
  'manufacturing.recipe-lines': _NavGroup.operations,
  'manufacturing-pro.boms': _NavGroup.operations,
  'manufacturing-pro.bom-lines': _NavGroup.operations,
  'manufacturing-pro.bom-levels': _NavGroup.operations,
  'manufacturing-pro.by-products': _NavGroup.operations,
  'manufacturing-pro.routings': _NavGroup.operations,
  'feed-mill.formulas': _NavGroup.operations,
  'brick.recipes': _NavGroup.operations,
  // ── inventory: counted in a store and moved by the kilo or the piece ────
  'agriculture.cycle-supplies': _NavGroup.inventory,
  'dairy.receptions': _NavGroup.inventory,
  'dairy.feed-issues': _NavGroup.inventory,
  'dairy.outlet-transfers': _NavGroup.inventory,
  // ── sales: what leaves for money ───────────────────────────────────────
  'dairy.outlets': _NavGroup.sales,
  'dairy.outlet-sales': _NavGroup.sales,
  // ── accounting: the money those screens move ───────────────────────────
  'agriculture.expenses': _NavGroup.accounting,
  'agriculture.land-rents': _NavGroup.accounting,
  'dairy.overheads': _NavGroup.accounting,
  'manufacturing-pro.standards': _NavGroup.accounting,
  // ── settings: what the shop switches on once ───────────────────────────
  // Only the screens that set the activity up. A recipe is not one of them:
  // Odoo and ERPNext both keep the bill of materials inside manufacturing,
  // because the order reads it and it changes when the product changes.
  'agriculture.labor-kinds': _NavGroup.settings,
  // ── insights: every report ─────────────────────────────────────────────
  'agriculture.report-cycles': _NavGroup.insights,
  'agriculture.report-labor': _NavGroup.insights,
  'agriculture.report-seasons': _NavGroup.insights,
  'dairy.report-animal': _NavGroup.insights,
  'dairy.report-calvings': _NavGroup.insights,
  'dairy.report-cost': _NavGroup.insights,
  'dairy.report-feed': _NavGroup.insights,
  'dairy.report-herd': _NavGroup.insights,
  'dairy.report-milk': _NavGroup.insights,
  'dairy.report-outlets': _NavGroup.insights,
  'maintenance.report-faults': _NavGroup.insights,
  'maintenance.report-open': _NavGroup.insights,
  'maintenance.report-orders': _NavGroup.insights,
  'maintenance.report-period': _NavGroup.insights,
  'maintenance.report-technicians': _NavGroup.insights,
  'manufacturing-pro.report-consumption': _NavGroup.insights,
  'manufacturing-pro.report-item-cost': _NavGroup.insights,
  'manufacturing-pro.report-mrp': _NavGroup.insights,
  'manufacturing-pro.report-period': _NavGroup.insights,
  'manufacturing-pro.report-scrap': _NavGroup.insights,
  'manufacturing-pro.report-variance': _NavGroup.insights,
};

/// Where an activity's screen lands when this map does not name it.
///
/// Settings screens are settings wherever they came from; everything else an
/// unknown package adds is treated as work, which is the safe side of the line:
/// a screen under «العمليات» is found, a screen filed under stock is not.
const _activityFallbackSection = _NavGroup.operations;

/// The icon an activity's screens carry: what the work is, so the entries read
/// like the ones beside them rather than like a plug someone bolted on.
const _activityIcons = <String, IconData>{
  'maintenance': Icons.build_rounded,
  'manufacturing': Icons.precision_manufacturing_rounded,
  'manufacturing-pro': Icons.precision_manufacturing_rounded,
  'agriculture': Icons.agriculture_rounded,
  'dairy': Icons.water_drop_rounded,
  'brick': Icons.layers_rounded,
  'feed-mill': Icons.grain_rounded,
};

/// The core section a screen of the company's activity belongs in.
///
/// The map above answers for the screens the program knows. A screen a newer
/// package adds lands in its activity's default section rather than nowhere: an
/// entry in the wrong section is a small annoyance, an entry that exists but
/// cannot be seen is a screen the company paid for and cannot open.
_NavGroup _sectionForActivityScreen(PluginScreen screen) {
  final named = _activityScreenSections['${screen.pluginId}.${screen.id}'];
  if (named != null) return named;
  // An add-on's own settings belong with the settings, whatever the package
  // named them, because that is where a person looks for them.
  if (screen.id == 'settings' || screen.id.startsWith('settings') || screen.titleAr.contains('إعدادات')) {
    return _NavGroup.settings;
  }
  return _activityFallbackSection;
}

/// The menu is grouped by the job it belongs to, not alphabetically. Groups
/// with no visible item disappear entirely, so a cashier never sees an empty
/// "Accounting" heading.
enum _NavGroup {
  overview,
  operations,
  assets,
  parties,
  inventory,
  sales,
  purchases,
  accounting,
  insights,
  settings,
  administration,
}

/// The order the column is drawn in. Assets sit above stock because a shop
/// looks after them before it counts them, and settings sit above
/// administration because that is the back office too, but the near one.
const _navGroupOrder = <_NavGroup>[
  _NavGroup.overview,
  _NavGroup.operations,
  _NavGroup.assets,
  _NavGroup.accounting,
  _NavGroup.parties,
  _NavGroup.inventory,
  _NavGroup.sales,
  _NavGroup.purchases,
  _NavGroup.insights,
  _NavGroup.settings,
  _NavGroup.administration,
];


/// Sub-headings inside an open section. Inventory has fourteen entries and
/// accounting ten, which is too long to scan as one flat list, so entries are
/// gathered under short headings. Pure rename and regroup: every route stays,
/// and an entry with no sub-group simply sits first without a heading.
const _subHeadings = <_NavGroup, List<(String, String)>>{
  _NavGroup.inventory: [
    ('الأصناف والأرصدة', 'Items and balances'),
    ('المخازن والمواقع', 'Warehouses and locations'),
    ('حركة المخزون', 'Stock movements'),
    ('الصلاحية والتنبيهات والتقارير', 'Expiry, alerts and reports'),
  ],
  _NavGroup.accounting: [
    ('النقدية والشيكات', 'Cash and cheques'),
    ('القيود والفترات', 'Entries and periods'),
    ('الأصول والتكاليف والموازنات', 'Assets, costs and budgets'),
    ('دليل الحسابات والضرائب', 'Accounts and tax'),
  ],
};

int? _subIndexOf(String path) {
  if (path == AppRoutes.items || path == AppRoutes.stock || path == AppRoutes.serials || path == AppRoutes.batches) return 0;
  if (path == AppRoutes.warehouses || path == AppRoutes.storageLocations || path == AppRoutes.warehouseAccess) return 1;
  if (path == AppRoutes.stockDocuments || path == AppRoutes.stockTransfers || path == AppRoutes.stockTakes || path == AppRoutes.writeOffs) return 2;
  if (path == AppRoutes.expiryAlerts || path == AppRoutes.itemThresholds || path == AppRoutes.inventoryReports) return 3;
  if (path == AppRoutes.cash || path == AppRoutes.cheques) return 0;
  if (path == AppRoutes.journalEntries || path == AppRoutes.fiscalPeriods || path == AppRoutes.openingBalances) return 1;
  if (path == AppRoutes.fixedAssets || path == AppRoutes.costCenters || path == AppRoutes.budgets) return 2;
  if (path == AppRoutes.chartOfAccounts || path == AppRoutes.withholding || path == AppRoutes.currencies) return 3;
  return null;
}

/// One section of the menu as it is drawn: a core module family, or a section
/// an installed add-on brought with it.
///
/// The two are drawn the same way - a heading with its own icon and colour, and
/// the entries under it - which is the whole point: an add-on's screens are
/// part of the program's menu, not a card bolted onto a settings screen.
class _NavSection {
  const _NavSection({
    required this.key,
    required this.icon,
    required this.accent,
    required this.group,
    required this.items,
  });

  /// The collapse state's key: the section's own name.
  final String key;

  final IconData icon;
  final SectionAccent accent;

  /// The group whose sub-headings apply.
  final _NavGroup group;
  final List<_NavItem> items;

  String labelIn(bool arabic) => _Sidebar._groupLabel(group, arabic);
}

/// The sections in drawing order: the core ones in their own order, with each
/// enabled add-on's section just before administration, which stays last
/// because it is the back office.
List<_NavSection> _sectionsOf(List<_NavItem> items) {
  final core = <_NavGroup, List<_NavItem>>{};
  for (final item in items) {
    core.putIfAbsent(item.group, () => []).add(item);
  }
  final sections = <_NavSection>[];
  for (final group in _navGroupOrder) {
    final list = core[group];
    if (list == null || list.isEmpty) continue;
    sections.add(
      _NavSection(
        key: group.name,
        icon: _iconForGroup(group),
        accent: _accentForGroup(group),
        group: group,
        items: list,
      ),
    );
  }
  return sections;
}

/// Whether [current] is inside [item]'s section.
///
/// An add-on's form screen is not a menu entry, so the section it belongs to
/// stays lit while the person is filling it in.
bool _entrySelected(_NavItem item, String current) =>
    current == item.path || current.startsWith('${item.path}/');

/// The items of [group] in sub-group order (stable inside each sub-group),
/// each paired with the heading to print before it, or null.
List<(_NavItem, String?)> _itemsWithHeadings(_NavGroup group, List<_NavItem> items, bool arabic) {
  final headings = _subHeadings[group];
  if (headings == null) return [for (final i in items) (i, null)];
  final indexed = [for (var n = 0; n < items.length; n++) (items[n], _subIndexOf(items[n].path) ?? -1, n)];
  indexed.sort((a, b) => a.$2 != b.$2 ? a.$2.compareTo(b.$2) : a.$3.compareTo(b.$3));
  int? last;
  final out = <(_NavItem, String?)>[];
  for (final e in indexed) {
    String? heading;
    if (e.$2 != last && e.$2 >= 0 && e.$2 < headings.length) {
      heading = arabic ? headings[e.$2].$1 : headings[e.$2].$2;
    }
    last = e.$2;
    out.add((e.$1, heading));
  }
  return out;
}

class _SubHeading extends StatelessWidget {
  const _SubHeading(this.label);
  final String label;
  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsetsDirectional.fromSTEB(14, 10, 14, 2),
      child: Text(
        label,
        key: ValueKey('nav-sub-$label'),
        style: theme.textTheme.labelSmall?.copyWith(
          color: _sidebarMuted(context),
          fontWeight: FontWeight.w700,
          letterSpacing: 0.2,
        ),
      ),
    );
  }
}

/// Which section is open. Exactly one, or none - the menu is an accordion, not
/// a tree that happens to have headings. Opening a section closes the previous
/// one, and nothing is open on first paint, so the operator sees the eight
/// groups and nothing else until they choose one.
@immutable
class _NavOpenSection {
  const _NavOpenSection(this.open);
  final String? open;

  // Riverpod compares with ==, and a fresh instance holding the same section
  // must not rebuild the whole menu (or fail to rebuild when it changes).
  @override
  bool operator ==(Object other) =>
      other is _NavOpenSection && other.open == open;

  @override
  int get hashCode => open.hashCode;

  /// Asked by the sidebar and the drawer, which receive this value rather than
  /// the notifier. It lived on the notifier first, where nothing could call it:
  /// the widgets hold the state, not the controller.
  ///
  /// Keyed by a string rather than the enum, because an add-on's section is not
  /// a value of it: core sections use the enum's name, add-ons use
  /// `addon:<id>`.
  bool isOpen(String key) => open == key;
}

class _CollapsedNav extends Notifier<_NavOpenSection> {
  @override
  _NavOpenSection build() => const _NavOpenSection(null);

  void toggle(String key) {
    // Tapping the open section closes it; tapping another moves the open
    // section rather than adding to it.
    state = _NavOpenSection(state.open == key ? null : key);
  }

  void close() => state = const _NavOpenSection(null);

}
class _SidebarCollapseNotifier extends Notifier<bool> {
  @override
  bool build() => false;

  void toggle() => state = !state;
}

final _collapsedNavProvider = NotifierProvider<_CollapsedNav, _NavOpenSection>(_CollapsedNav.new);

/// Where the side menu was left.
///
/// The menu is long - one add-on adds forty entries - and it is drawn again
/// whenever the route changes. A scroll offset kept in the shell's own state
/// dies with the shell, so choosing an entry at the bottom of the list sent the
/// reader back to the top and made them scroll down again to pick the next one.
/// The offset lives here instead, beside the open sections, so the menu stays
/// where the person put it until they move it themselves.
///
/// A plain object rather than a provider state: scrolling must not rebuild the
/// shell on every frame, and nothing on screen depends on the number.
class _NavScrollMemory {
  double offset = 0;
}

final _navScrollProvider = Provider<_NavScrollMemory>((ref) => _NavScrollMemory());
final _sidebarManuallyCollapsedProvider = NotifierProvider<_SidebarCollapseNotifier, bool>(_SidebarCollapseNotifier.new);

/// Each section owns one colour (see [SectionAccents]): the selected entry
/// is recognisable by its text, icon tile, background and edge indicator
/// all switching to it, and the top bar repeats it — so where you are is
/// visible before you read a word.
IconData _iconForGroup(_NavGroup group) => switch (group) {
  _NavGroup.overview => Icons.dashboard_rounded,
  _NavGroup.accounting => Icons.account_balance_rounded,
  _NavGroup.parties => Icons.groups_rounded,
  _NavGroup.operations => Icons.play_circle_outline_rounded,
  _NavGroup.assets => Icons.domain_rounded,
  _NavGroup.settings => Icons.tune_rounded,
  _NavGroup.inventory => Icons.warehouse_rounded,
  _NavGroup.sales => Icons.point_of_sale_rounded,
  _NavGroup.purchases => Icons.shopping_cart_rounded,
  _NavGroup.insights => Icons.insights_rounded,
  _NavGroup.administration => Icons.settings_rounded,
};

SectionAccent _accentForGroup(_NavGroup group) => switch (group) {
  _NavGroup.overview => SectionAccents.overview,
  _NavGroup.accounting => SectionAccents.accounting,
  _NavGroup.parties => SectionAccents.parties,
  _NavGroup.operations => SectionAccents.operations,
  _NavGroup.assets => SectionAccents.assets,
  _NavGroup.settings => SectionAccents.settings,
  _NavGroup.inventory => SectionAccents.inventory,
  _NavGroup.sales => SectionAccents.sales,
  _NavGroup.purchases => SectionAccents.purchases,
  _NavGroup.insights => SectionAccents.insights,
  _NavGroup.administration => SectionAccents.administration,
};

/// Adaptive chrome around every authenticated screen.
///
/// Breakpoints:
///  * < 900 px   — a drawer, because a bottom bar cannot hold a full ERP
///  * >= 900 px  — a permanent icon rail
///  * >= 1280 px — the rail widens and shows labels, grouped by module family
///
/// The navigation model itself changes with the available width; this is not
/// a phone layout stretched across a monitor.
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
    // Keeps the menu where the person left it, across the route changes that
    // redraw the shell.
    _navScrollController.addListener(_rememberNavOffset);
    WidgetsBinding.instance.addPostFrameCallback((_) => _restoreNavOffset());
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

  void _rememberNavOffset() {
    if (!_navScrollController.hasClients) return;
    ref.read(_navScrollProvider).offset = _navScrollController.offset;
  }

  /// Puts the menu back where it was once it has been laid out: the offset
  /// cannot be applied before the list knows how tall it is, and a shorter list
  /// (a section closed on another screen) clamps to its own end rather than
  /// jumping past it.
  void _restoreNavOffset() {
    if (!mounted || !_navScrollController.hasClients) return;
    final remembered = ref.read(_navScrollProvider).offset;
    if (remembered <= 0) return;
    final limit = _navScrollController.position.maxScrollExtent;
    _navScrollController.jumpTo(remembered > limit ? limit : remembered);
  }

  @override
  void dispose() {
    _navScrollController.removeListener(_rememberNavOffset);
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
        // Every tap is activity: the idle clock is the shell's, not one
        // screen's, so it is reset here where all of them meet.
        child: Listener(
          behavior: HitTestBehavior.translucent,
          onPointerDown: (_) => ref.read(sessionLockProvider.notifier).noteActivity(),
          child: Stack(
            children: [
              Row(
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
                    // The shop's mark, faintly, behind the work area. It is the
                    // first child of the stack, so the screens sit on top of it
                    // and nothing a person reads is ever drawn under it; it is
                    // inside this column, so it never reaches the header or the
                    // sidebar. The logo is the vendor's own file, untouched.
                    child: Stack(
                      children: [
                        const Positioned.fill(child: _BrandWatermark()),
                        LicenceGate(
                          currentPath: widget.currentPath,
                          child: widget.child,
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ],
              ),
              // Above the program, not instead of it: the screen underneath
              // keeps its state, so a locked session costs nobody their work.
              const SessionLockLayer(),
            ],
          ),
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
    return [...visible, ..._activityItems(can: user.can, isOwner: user.isSuperAdmin)];
  }

  /// The menu entries a company's activity brings with it.
  ///
  /// They are not a section of their own: each screen is drawn inside the core
  /// section its work belongs to - see [_activityScreenSections] - so a crop
  /// cycle sits with the stock screens and a maintenance order with the sales
  /// orders. The person reading the menu cannot tell which entries came with the
  /// activity and which were always there, and the activity's name appears
  /// nowhere in it.
  ///
  /// The server answers `/plugins/screens` with the screens of the activity
  /// **enabled for this company** and nothing else, so an activity whose key has
  /// not been pasted has no entry here at all - there is nothing to hide,
  /// because it was never offered.
  ///
  /// A form screen is an action, not a destination: it belongs on the screen
  /// that starts it (a button there), so it is not a menu entry.
  List<_NavItem> _activityItems({required bool Function(String) can, required bool isOwner}) {
    final screens = ref.watch(pluginScreensProvider).asData?.value ?? const <PluginScreen>[];
    if (screens.isEmpty) return const [];
    final work = <_NavItem>[];
    final settings = <_NavItem>[];
    for (final screen in screens) {
      // A form is an action, not a destination - except the add-on's own
      // settings. The settings of every add-on that ships one are declared as
      // a form, so skipping every form left the screen with no way in at all:
      // an add-on whose accounts could only be chosen on a screen nobody could
      // open. The settings keep their place at the end of the add-on's list.
      if (screen.type != PluginScreenType.list && !_isActivitySettings(screen)) {
        continue;
      }
      // A screen that declares no permission is a package mistake, and it used
      // to be shown to everybody: one tick on the add-on's module in the roles
      // screen then appeared to open the whole section. A screen nobody may be
      // refused is a screen nobody may be granted either, so it is not offered.
      final permission = screen.permission;
      final allowed = permission != null && (isOwner || can(permission));
      if (!allowed) continue;
      final item = _NavItem(
        screen.route,
        _activityIcons[screen.pluginId] ?? Icons.extension_rounded,
        screen.titleAr,
        group: _sectionForActivityScreen(screen),
      );
      // The activity's settings are the last entry of its own list, wherever the
      // package declared them. A person looks for the settings after the work,
      // not in the middle of it, and the packages declare them in the order
      // they were written rather than the order they are read in.
      if (_isActivitySettings(screen)) {
        settings.add(item);
      } else {
        work.add(item);
      }
    }
    return [...work, ...settings];
  }

  /// Whether a screen is the activity's settings, wherever the package put it.
  ///
  /// Packages name it `settings`, `settings-accounts` or by its Arabic title;
  /// the entry is drawn last in the activity's list either way.
  static bool _isActivitySettings(PluginScreen screen) =>
      screen.id == 'settings' ||
      screen.id.startsWith('settings') ||
      screen.titleAr.contains('إعدادات');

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
      _activityIcons[pluginId] ?? Icons.extension_rounded,
      screen.titleAr,
      group: _sectionForActivityScreen(screen),
    );
  }

  /// The section an entry is shown under, in the person's language.
  String _sectionLabel(_NavItem item, bool arabic) =>
      _Sidebar._groupLabel(item.group, arabic);
}

/// Whether the menu offers a screen under the edition this company runs.
bool _editionAllows(EditionMode? edition, String path) => switch (edition) {
      EditionMode.warehouseOnly => isWarehouseOnlyPath(path),
      EditionMode.contractingOnly => isContractingOnlyPath(path),
      _ => true,
    };

/// The permanent navigation column.
class _Sidebar extends StatelessWidget {
  const _Sidebar({
    required this.items,
    required this.selectedPath,
    required this.extended,
    required this.scrollController,
    required this.collapsed,
    required this.onToggle,
    this.onToggleCollapse,
  });

  final _NavOpenSection collapsed;
  final ValueChanged<String> onToggle;
  final List<_NavItem> items;
  final String selectedPath;
  final bool extended;
  final ScrollController scrollController;
  final VoidCallback? onToggleCollapse;

  @override
  Widget build(BuildContext context) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final sections = _sectionsOf(items);

    // The rail is a fixed icon column; the open sidebar gives a larger label
    // a wider column too, so "المحاسبة" is not squeezed into two narrow lines
    // at the largest text size. It grows by a little over half of the text
    // increase, which keeps the working area for the tables.
    final scale = MediaQuery.textScalerOf(context).scale(1);
    final width = extended
        ? AppSizes.sidebarWidth * (1 + (scale - 1) * 0.55)
        : AppSizes.sidebarRailWidth;

    return Container(
      width: width,
      // The program's frame: a navy column in both themes, deepening from
      // its lit top to its base. The sections' own colours ride on it as
      // lit tiles and edge marks — structure from the navy, identity from
      // the accent — while the work surfaces beside it stay white.
      decoration: BoxDecoration(gradient: Theme.of(context).brightness==Brightness.dark ? AppGradients.sidebar : null,color:Theme.of(context).brightness==Brightness.light ? Theme.of(context).colorScheme.surface : null),
      child: Column(
        children: [
          _SidebarBrand(extended: extended, onToggleCollapse: onToggleCollapse),
          Container(height: 1, color: AppColors.sidebarHairline),
          Expanded(
            child: Scrollbar(
              controller: scrollController,
              thumbVisibility: true,
              thickness: 6,
              child: ListView(
                key: const Key('erp-shell-nav-list'),
                controller: scrollController,
                primary: false,
                // All items stay built: permission tests and keyboard users
                // must be able to reach a module without scrolling first.
                scrollCacheExtent: const ScrollCacheExtent.pixels(4000),
                padding: EdgeInsets.fromLTRB(
                  extended ? 10 : 8,
                  10,
                  extended ? 10 : 8,
                  16,
                ),
                children: [
                  for (final (index, section) in sections.indexed) ...[
                    _GroupLabel(
                      key: ValueKey('nav-group-${section.key}'),
                      extended: extended,
                      first: index == 0,
                      label: section.labelIn(arabic),
                      icon: section.icon,
                      accent: section.accent,
                      active: section.items.any((item) => _entrySelected(item, selectedPath)),
                      expanded: collapsed.isOpen(section.key),
                      onToggle: () => onToggle(section.key),
                    ),
                    if (collapsed.isOpen(section.key))
                      for (final e in _itemsWithHeadings(section.group, section.items, arabic)) ...[
                        if (e.$2 != null && extended) _SubHeading(e.$2!),
                        _NavEntry(
                          item: e.$1,
                          selected: e.$1.path == selectedPath,
                          extended: extended,
                        ),
                      ],
                  ],
                ],
              ),
            ),
          ),
          _SidebarFooter(extended: extended),
        ],
      ),
    );
  }

  static String _groupLabel(_NavGroup group, bool arabic) {
    return switch (group) {
      _NavGroup.overview => arabic ? 'نظرة عامة' : 'Overview',
      _NavGroup.operations => arabic ? 'العمليات' : 'Operations',
      _NavGroup.assets => arabic ? 'الأصول' : 'Assets',
      _NavGroup.settings => arabic ? 'الإعدادات' : 'Settings',
      _NavGroup.accounting => arabic ? 'المحاسبة' : 'Accounting',
      _NavGroup.parties => arabic ? 'العملاء والموردون' : 'Parties',
      _NavGroup.inventory => arabic ? 'المخزون' : 'Inventory',
      _NavGroup.sales => arabic ? 'المبيعات' : 'Sales',
      _NavGroup.purchases => arabic ? 'المشتريات' : 'Purchasing',
      _NavGroup.insights => arabic ? 'التحليل' : 'Insights',
      _NavGroup.administration => arabic ? 'الإدارة والبيانات' : 'Administration',
    };
  }
}

/// The shop's emblem, faintly, as the background of the work area.
///
/// Ahmed asked for the logo as a light watermark behind the screens: the logo
/// itself untouched, one mark in the middle of the work area, at five percent.
/// It is drawn under the content and inside the content column, so it never
/// covers the header, the sidebar or a number, and it never takes a tap.
class _BrandWatermark extends StatelessWidget {
  const _BrandWatermark();

  static const _emblem = 'assets/branding/almarwa-emblem.png';

  @override
  Widget build(BuildContext context) {
    return IgnorePointer(
      child: ExcludeSemantics(
        child: Align(
          alignment: Alignment.center,
          child: FractionallySizedBox(
            widthFactor: 0.42,
            child: Opacity(
              opacity: 0.05,
              child: Image.asset(_emblem, fit: BoxFit.contain, filterQuality: FilterQuality.medium),
            ),
          ),
        ),
      ),
    );
  }
}

class _SidebarBrand extends ConsumerWidget {
  const _SidebarBrand({required this.extended, this.onToggleCollapse});

  final bool extended;
  final VoidCallback? onToggleCollapse;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    // The company's own mark when one is saved; the emblem until then.
    // The tile follows the shape of the mark it holds. A company logo is
    // usually wider than it is tall (three to one is common), so a square
    // tile drew it as a thin sliver in the middle of a white box - which
    // reads as a cropped logo rather than a small one. The tile is a little
    // wider in the open sidebar and stays inside the icon rail when the menu
    // is collapsed, and the mark is always drawn whole inside it.
    final logoWidth = extended ? 56.0 : 30.0;
    final logo = Container(
      width: logoWidth,
      height: 34,
      padding: const EdgeInsets.all(3),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(AppRadii.md),
        border: Border.all(color: Colors.white.withValues(alpha: 0.35)),
        boxShadow: const [
          BoxShadow(color: Color(0x40000000), blurRadius: 10, offset: Offset(0, 3)),
        ],
      ),
      child: CompanyBrandMark(
        height: 28,
        width: logoWidth - 6,
        fallback: const BrandEmblem(forceLight: true),
      ),
    );
    final companyName = companyBrandName(ref, fallback: arabic ? 'المروه' : 'Al-Marwa', arabic: arabic);
    if (!extended) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 12),
        child: InkWell(
          borderRadius: BorderRadius.circular(AppRadii.md),
          onTap: onToggleCollapse,
          child: Tooltip(message: onToggleCollapse != null ? 'توسيع القائمة الجانبية' : 'المروه', child: logo),
        ),
      );
    }
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 14, 12, 14),
      child: Row(
        children: [
          logo,
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                // The company's name is shown in full, never shortened. It is
                // drawn on its own line at a smaller size, and scaled down
                // only as far as it must be to fit the narrowest screen the
                // program supports (1280 with the menu open). A name that ends
                // in an ellipsis is a name a person cannot read.
                SizedBox(
                  width: double.infinity,
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    alignment: AlignmentDirectional.centerStart,
                    child: Text(
                      companyName,
                      maxLines: 1,
                      softWrap: false,
                      style: theme.textTheme.titleMedium?.copyWith(
                        color: _sidebarText(context),
                        fontWeight: FontWeight.w800,
                        fontSize: 15,
                      ),
                    ),
                  ),
                ),
                Text(
                  'نظام إدارة الأعمال',
                  style: theme.textTheme.labelSmall?.copyWith(
                    color: _sidebarMuted(context),
                    fontSize: 11,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ],
            ),
          ),
          if (onToggleCollapse != null)
            IconButton(
              icon: Icon(Icons.menu_open_rounded, size: 19, color: _sidebarMuted(context)),
              tooltip: 'تصغير القائمة الجانبية',
              onPressed: onToggleCollapse,
            ),
        ],
      ),
    );
  }
}

class _GroupLabel extends StatelessWidget {
  const _GroupLabel({
    super.key,
    required this.extended,
    required this.first,
    required this.label,
    required this.icon,
    required this.accent,
    required this.expanded,
    required this.active,
    required this.onToggle,
  });

  final bool expanded;
  final bool active;
  final VoidCallback onToggle;
  final bool extended;
  final bool first;
  final String label;
  final IconData icon;
  final SectionAccent accent;

  @override
  Widget build(BuildContext context) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final action = expanded ? (arabic ? 'طي' : 'Collapse') : (arabic ? 'فتح' : 'Expand');
    if (!extended) {
      return Semantics(button:true,expanded:expanded,label:'$action $label',child:Tooltip(
        message:'$action $label',child:InkWell(onTap:onToggle,child:Padding(
          padding: EdgeInsets.fromLTRB(10, first ? 8 : 12, 10, 8),
          child: Icon(
            icon,
            size: 20,
            color: accent.of(Theme.of(context).brightness),
          ),
        ))));
    }
    return Semantics(button:true,expanded:expanded,label:'$action $label',child:Tooltip(
      message:'$action $label',child:InkWell(
      onTap:onToggle,
      borderRadius: BorderRadius.circular(AppRadii.md),
      child: Container(
      margin: EdgeInsets.only(top: first ? 4 : 8, bottom: 4),
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 9),
      decoration: BoxDecoration(
        color: active
            ? accent.of(Theme.of(context).brightness).withValues(alpha: 0.18)
            : expanded
                ? Colors.white.withValues(alpha: 0.08)
                : Colors.white.withValues(alpha: 0.035),
        borderRadius: BorderRadius.circular(AppRadii.md),
        border: BorderDirectional(
          start: BorderSide(
            color: active || expanded ? accent.of(Theme.of(context).brightness) : Colors.transparent,
            width: 3,
          ),
        ),
      ),
      child: Row(
        children: [
          Container(
            width: 30,
            height: 30,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: accent.of(Theme.of(context).brightness).withValues(alpha: active || expanded ? 0.23 : 0.12),
              borderRadius: BorderRadius.circular(AppRadii.md),
            ),
            child: Icon(icon, size: 19, color: accent.of(Theme.of(context).brightness)),
          ),
          const SizedBox(width: 9),
          Expanded(
            child: Text(
              label.toUpperCase(),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                color: active ? accent.of(Theme.of(context).brightness) : _sidebarMuted(context),
                fontSize: 10.5,
                fontWeight: FontWeight.w700,
                letterSpacing: 0.8,
              ),
            ),
          ),
          Icon(expanded ? Icons.expand_less_rounded : Icons.chevron_right_rounded, size: 18, color: accent.of(Theme.of(context).brightness)),
        ],
      ),
    ))));
  }
}

class _NavEntry extends StatelessWidget {
  const _NavEntry({
    required this.item,
    required this.selected,
    required this.extended,
  });

  final _NavItem item;
  final bool selected;
  final bool extended;

  @override
  Widget build(BuildContext context) {
    final accent = item.accent;
    // The sidebar is navy in both themes, so every accent is read in its
    // brighter, dark-surface step here.
    final accentColor = accent.of(Theme.of(context).brightness);

    // Every entry wears its section colour in a small icon tile, selected
    // or not; selecting it fills the tile, washes the row, colours the
    // label, and draws the edge indicator — four signals, one hue.
    Widget iconTile(double size, double iconSize) => Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: selected
            ? accentColor
            : Colors.white.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(AppRadii.md),
        boxShadow: selected
            ? [
                BoxShadow(
                  color: accentColor.withValues(alpha: 0.45),
                  blurRadius: 10,
                  offset: const Offset(0, 3),
                ),
              ]
            : null,
      ),
      child: Icon(
        item.icon,
        size: iconSize,
        // The selected tile uses the light accent step. A white glyph on
        // those pastel fills has insufficient contrast; navy remains legible
        // for every section while retaining the section's colour on the tile.
        color: selected ? (Theme.of(context).brightness==Brightness.dark ? AppColors.navyDeep : Colors.white) : accentColor,
      ),
    );

    if (!extended) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 2),
        child: Tooltip(
          message: item.label,
          child: Material(
            color: selected
                ? Colors.white.withValues(alpha: 0.10)
                : Colors.transparent,
            borderRadius: BorderRadius.circular(AppRadii.md),
            clipBehavior: Clip.antiAlias,
            child: Container(
              decoration: BoxDecoration(
                border: BorderDirectional(
                  start: BorderSide(
                    color: selected ? accentColor : Colors.transparent,
                    width: 3,
                  ),
                ),
              ),
              child: InkWell(
                borderRadius: BorderRadius.circular(AppRadii.md),
                hoverColor: Colors.white.withValues(alpha: 0.06),
                onTap: () => context.go(item.path),
                child: SizedBox(
                  height: 44,
                  child: Center(child: iconTile(32, 18)),
                ),
              ),
            ),
          ),
        ),
      );
    }

    // The selected background lives on a Material, not on a coloured box:
    // ListTile paints its ink on the nearest Material ancestor, and a box
    // colour in between would hide the splash. The accent is drawn as a
    // start-side border, which is direction-aware and keeps the full height.
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 1),
      child: Material(
        color: selected
            ? Colors.white.withValues(alpha: 0.10)
            : Colors.transparent,
        borderRadius: BorderRadius.circular(AppRadii.md),
        clipBehavior: Clip.antiAlias,
        child: Container(
          decoration: BoxDecoration(
            border: BorderDirectional(
              start: BorderSide(
                color: selected ? accentColor : Colors.transparent,
                width: 3,
              ),
            ),
          ),
          child: ListTile(
            dense: true,
            visualDensity: const VisualDensity(vertical: -1, horizontal: -1),
            selected: selected,
            selectedTileColor: Colors.transparent,
            hoverColor: Colors.white.withValues(alpha: 0.06),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(AppRadii.md),
            ),
            contentPadding: const EdgeInsets.symmetric(
              horizontal: 8,
              vertical: 2,
            ),
            minLeadingWidth: 30,
            horizontalTitleGap: 10,
            leading: iconTile(30, 17),
            title: Text(
              item.label,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                color: selected ? accentColor : _sidebarText(context),
                fontSize: 13,
                fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
              ),
            ),
            onTap: () => context.go(item.path),
          ),
        ),
      ),
    );
  }
}

class _SidebarFooter extends ConsumerWidget {
  const _SidebarFooter({this.extended = true});

  final bool extended;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(currentUserProvider);
    if (user == null) return const SizedBox.shrink();
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final shownName = user.displayName(arabic: arabic);
    final initials = _initials(shownName, user.username);
    final photo = ref.watch(userPhotoProvider((companyId:user.companyId,userId:user.id))).asData?.value;

    final avatarSize = extended ? 64.0 : 52.0;
    final avatar = Container(
      key: ValueKey('sidebar-photo-${user.id}'),
      width: avatarSize,
      height: avatarSize,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.12),
        shape: BoxShape.circle,
        border: Border.all(
          color: const Color(0xFFF59E0B).withValues(alpha: 0.7),
          width: 2.0,
        ),
        boxShadow: const [
          BoxShadow(
            color: Color(0x33000000),
            blurRadius: 8,
            offset: Offset(0, 2),
          ),
        ],
      ),
      child: photo == null
          ? Text(
              initials,
              style: TextStyle(
                color: _sidebarText(context),
                fontSize: 20,
                fontWeight: FontWeight.w800,
                letterSpacing: 0.5,
              ),
            )
          : ClipOval(
              child: Image.memory(
                photo,
                width: avatarSize,
                height: avatarSize,
                fit: BoxFit.cover,
                errorBuilder: (_, _, _) => Text(
                  initials,
                  style: TextStyle(
                    color: _sidebarText(context),
                    fontSize: 20,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
            ),
    );

    if (!extended) {
      return Container(
        decoration: const BoxDecoration(
          border: Border(top: BorderSide(color: AppColors.sidebarHairline)),
        ),
        padding: const EdgeInsets.symmetric(vertical: 12),
        alignment: Alignment.center,
        child: Tooltip(
          message: shownName,
          child: avatar,
        ),
      );
    }

    return Container(
      decoration: const BoxDecoration(
        border: Border(top: BorderSide(color: AppColors.sidebarHairline)),
      ),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      child: Row(
        children: [
          avatar,
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                // One line: the person's name in the language of the screen.
                // The login name used to sit underneath it, in Latin letters,
                // and told the person nothing the top bar does not.
                Text(
                  shownName,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.bodyMedium?.copyWith(
                    color: _sidebarText(context),
                    fontWeight: FontWeight.w700,
                    fontSize: 13,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  static String _initials(String fullName, String username) {
    final source = fullName.trim().isEmpty ? username.trim() : fullName.trim();
    if (source.isEmpty) return '?';
    final parts =
        source.split(RegExp(r'\s+')).where((p) => p.isNotEmpty).toList();
    String head(String value) =>
        value.isEmpty ? '' : value.substring(0, 1).toUpperCase();
    if (parts.length >= 2) return head(parts.first) + head(parts[1]);
    final text = parts.first;
    return text.substring(0, text.length >= 2 ? 2 : 1).toUpperCase();
  }
}

class _TopBar extends ConsumerWidget {
  const _TopBar({
    required this.item,
    required this.sectionLabel,
    required this.isWide,
    required this.isExtended,
    required this.guardKey,
    required this.onOpenMenu,
  });

  final _NavItem item;
  final String sectionLabel;
  final bool isWide;
  final bool isExtended;
  final ValueKey<String>? guardKey;
  final VoidCallback onOpenMenu;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final accentColor = item.accent.of(scheme.brightness);
    final compact = MediaQuery.sizeOf(context).width < 800;
    return Container(
      height: Theme.of(context).appBarTheme.toolbarHeight ??
          AppSizes.topBarHeight,
      decoration: BoxDecoration(
        color: scheme.surface,
        border: Border(bottom: BorderSide(color: scheme.outlineVariant)),
        boxShadow: const [
          BoxShadow(
            color: Color(0x0A000000),
            blurRadius: 6,
            offset: Offset(0, 1),
          ),
        ],
      ),
      padding: EdgeInsets.symmetric(horizontal: compact ? 2 : AppSpacing.lg),
      child: Row(
        children: [
          if (!isWide) ...[
            Builder(
              builder: (context) => IconButton(
                tooltip: MaterialLocalizations.of(context).openAppDrawerTooltip,
                onPressed: () {
                  onOpenMenu();
                  Scaffold.of(context).openDrawer();
                },
                icon: const Icon(Icons.menu_rounded),
              ),
            ),
            if (!compact) const SizedBox(width: AppSpacing.sm),
          ],
          // The current section, in its own colour: icon tile + section
          // name over the page title, so the bar answers «أين أنا؟»
          // before the title is read.
          if (!compact) Container(
            width: 34,
            height: 34,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: item.accent.softOf(scheme.brightness),
              borderRadius: BorderRadius.circular(AppRadii.md),
            ),
            child: Icon(item.icon, size: 19, color: accentColor),
          ),
          if (!compact) const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Row(
              children: [
                Flexible(
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        sectionLabel,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.labelSmall?.copyWith(
                          color: accentColor,
                          fontSize: 10.5,
                          fontWeight: FontWeight.w700,
                          letterSpacing: 0.6,
                        ),
                      ),
                      Text(
                        item.label,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.titleMedium?.copyWith(
                          color: scheme.onSurface,
                          fontWeight: FontWeight.w700,
                          height: 1.15,
                        ),
                      ),
                    ],
                  ),
                ),
                if (isExtended) ...[
                  const SizedBox(width: AppSpacing.md),
                  Container(width: 1, height: 14, color: scheme.outlineVariant),
                  const SizedBox(width: AppSpacing.md),
                  Flexible(
                    child: Text(
                      'المروه',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.labelSmall?.copyWith(
                        color: scheme.onSurfaceVariant,
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
          // The two operations centres sit between the brand and Home: two
          // clicks from anywhere to any real entry form or report.
          if (ref.watch(editionModeProvider).value != EditionMode.warehouseOnly) ...[
          _OpsCenterButton(
            key: const ValueKey('topbar-operations-inputs'),
            icon: Icons.input_rounded,
            label: Localizations.localeOf(context).languageCode == 'ar'
                ? 'المدخلات'
                : 'Inputs',
            color: const Color(0xFF218653),
            path: AppRoutes.operationsInputs,
            showLabel: !compact,
          ),
          SizedBox(width: compact ? 0 : AppSpacing.xs),
          _OpsCenterButton(
            key: const ValueKey('topbar-operations-outputs'),
            icon: Icons.description_rounded,
            label: Localizations.localeOf(context).languageCode == 'ar'
                ? 'المخرجات'
                : 'Outputs',
            color: const Color(0xFF2259CF),
            path: AppRoutes.operationsOutputs,
            showLabel: !compact,
          ),
          ],
          IconButton(
            key: const ValueKey('erp-home-shortcut'),
            tooltip: Localizations.localeOf(context).languageCode == 'ar' ? 'الرئيسية' : 'Home',
            icon: const Icon(Icons.home_outlined, size: 20),
            onPressed: () => context.go(
              ref.read(editionModeProvider).value == EditionMode.warehouseOnly
                  ? warehouseOnlyHome
                  : AppRoutes.dashboard,
            ),
          ),
          // The badge that makes the centre reachable from anywhere: without
          // it an alert only existed for somebody who went looking for one.
          // Shown only to a person the server would let read it.
          if (ref.watch(currentUserProvider)?.can('notifications.read') ?? false)
            const NotificationBell(key: ValueKey('topbar-notification-bell')),
          if (!compact && ref.watch(editionModeProvider).value != EditionMode.warehouseOnly) ...[
            _SearchTrigger(expanded: isExtended),
            SizedBox(width: AppSpacing.xs),
          ],
          if (!compact) const _LanguageMenu(),
          SizedBox(width: compact ? 0 : AppSpacing.xs),
          Builder(builder: (context) {
            final user = ref.watch(currentUserProvider);
            if (user == null) return const SizedBox.shrink();
            final bytes = ref.watch(userPhotoProvider((companyId: user.companyId, userId: user.id))).asData?.value;
            final avatarRadius = compact ? 21.0 : 26.0;
            return Row(key: const ValueKey('topbar-current-user'), mainAxisSize: MainAxisSize.min, children: [
              Container(
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  border: Border.all(
                    color: const Color(0xFFF59E0B).withValues(alpha: 0.6),
                    width: 1.5,
                  ),
                ),
                child: CircleAvatar(
                  key: ValueKey('topbar-photo-${user.id}'),
                  radius: avatarRadius,
                  foregroundImage: bytes == null ? null : MemoryImage(bytes),
                  onForegroundImageError: bytes == null ? null : (_, _) {},
                  child: Icon(Icons.person_outline, size: compact ? 24 : 30),
                ),
              ),
              // At compact widths the name would push the bar past the
              // screen edge; the avatar alone identifies the account
              // there (the full name stays in the drawer/profile).
              if (!compact) SizedBox(width: compact ? 0 : AppSpacing.xs),
              if (!compact) ConstrainedBox(
                constraints: BoxConstraints(maxWidth: isExtended ? 130 : 72),
                child: Text(
                  user.displayName(
                    arabic: Localizations.localeOf(context).languageCode == 'ar',
                  ),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.bodySmall?.copyWith(fontWeight: FontWeight.w600),
                ),
              ),
            ]);
          }),
          const SizedBox(width: AppSpacing.xxs),
          _SignOutButton(guardKey: guardKey),
        ],
      ),
    );
  }
}

/// Opens the one search box that reaches every module.
/// A fixed top-bar button for one operations centre: filled when the centre
/// is the current screen, tinted otherwise. Compact windows keep the icon.
class _OpsCenterButton extends StatelessWidget {
  const _OpsCenterButton({
    super.key,
    required this.icon,
    required this.label,
    required this.color,
    required this.path,
    required this.showLabel,
  });

  final IconData icon;
  final String label;
  final Color color;
  final String path;
  final bool showLabel;

  @override
  Widget build(BuildContext context) {
    bool current = false;
    try {
      current = GoRouterState.of(context).uri.path == path;
    } catch (_) {
      // Shell used outside a GoRoute match: no current-route highlight.
    }
    final onColor =
        ThemeData.estimateBrightnessForColor(color) == Brightness.dark
            ? Colors.white
            : Colors.black87;
    final foreground = current ? onColor : color;
    final child = showLabel
        ? Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: 16),
              const SizedBox(width: 6),
              Text(label),
            ],
          )
        : Icon(icon, size: 18);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 2),
      child: Tooltip(
        message: label,
        child: Material(
          color: current ? color : color.withValues(alpha: 0.14),
          borderRadius: BorderRadius.circular(10),
          child: InkWell(
            borderRadius: BorderRadius.circular(10),
            onTap: () => context.go(path),
            child: Padding(
              padding: EdgeInsets.symmetric(
                horizontal: showLabel ? 10 : 8,
                vertical: 7,
              ),
              child: DefaultTextStyle(
                // Preserve the application's bundled Arabic/Latin family;
                // a bare TextStyle loses it and can render Arabic as boxes.
                style: Theme.of(context).textTheme.labelMedium!.copyWith(
                  color: foreground,
                  fontWeight: FontWeight.w700,
                  fontSize: 12.5,
                ),
                child: IconTheme(
                  data: IconThemeData(color: foreground),
                  child: child,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _SearchTrigger extends StatelessWidget {
  const _SearchTrigger({required this.expanded});

  final bool expanded;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final label = context.l10n.search;

    return Tooltip(
      message: label,
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          borderRadius: BorderRadius.circular(AppRadii.md),
          onTap: () => showGlobalSearchDialog(context),
          child: Container(
            height: 32,
            padding: EdgeInsets.symmetric(horizontal: expanded ? 10 : 7),
            decoration: BoxDecoration(
              color: scheme.surfaceContainerLow,
              borderRadius: BorderRadius.circular(AppRadii.md),
              border: Border.all(color: scheme.outlineVariant),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  Icons.search_rounded,
                  size: 16,
                  color: scheme.onSurfaceVariant,
                ),
                if (expanded) ...[
                  const SizedBox(width: 6),
                  Text(
                    label,
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: scheme.onSurfaceVariant,
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _LanguageMenu extends ConsumerWidget {
  const _LanguageMenu();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final current = ref.watch(localeControllerProvider).value;
    return PopupMenuButton<Locale?>(
      icon: const Icon(Icons.translate_rounded, size: 19),
      tooltip: l10n.language,
      initialValue: current,
      onSelected: (locale) =>
          ref.read(localeControllerProvider.notifier).setLocale(locale),
      itemBuilder: (context) => [
        PopupMenuItem<Locale?>(value: null, child: Text(l10n.systemDefault)),
        PopupMenuItem(value: const Locale('en'), child: Text(l10n.english)),
        PopupMenuItem(value: const Locale('ar'), child: Text(l10n.arabic)),
      ],
    );
  }
}

class _SignOutButton extends ConsumerStatefulWidget {
  const _SignOutButton({required this.guardKey});
  final ValueKey<String>? guardKey;

  @override
  ConsumerState<_SignOutButton> createState() => _SignOutButtonState();
}

class _SignOutButtonState extends ConsumerState<_SignOutButton> {
  bool _busy = false;

  Future<void> _signOut() async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      final key = widget.guardKey;
      if (key != null && !await ref.read(draftExitGuardProvider).canLeave(key)) return;
      if (!mounted) return;
      await ref.read(authControllerProvider.notifier).signOut();
    } catch (error) {
      if (mounted) await showAppError(context, error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => IconButton(
    icon: const Icon(Icons.logout_rounded, size: 19),
    tooltip: context.l10n.signOut,
    onPressed: _busy ? null : _signOut,
  );
}

/// The navigation for narrow windows: the same items, the same permissions,
/// the same order — inside the standard drawer.
class _ModuleDrawer extends StatelessWidget {
  const _ModuleDrawer({required this.items, required this.current, required this.collapsed, required this.onToggle});

  final _NavOpenSection collapsed;
  final ValueChanged<String> onToggle;
  final List<_NavItem> items;
  final String current;

  @override
  Widget build(BuildContext context) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final sections = _sectionsOf(items);
    return Drawer(
      child: SafeArea(
        child: Column(
          children: [
            const Padding(
              padding: EdgeInsets.only(top: 6, bottom: 6),
              child: _SidebarBrand(extended: true),
            ),
            Container(height: 1, color: AppColors.sidebarHairline),
            Expanded(
              child: ListView(
                padding: const EdgeInsets.fromLTRB(10, 10, 10, 20),
                children: [
                  // Below 800 px the top bar has no search field, so the drawer carries it.
                  const Padding(
                    padding: EdgeInsets.only(bottom: 10),
                    child: Align(alignment: AlignmentDirectional.centerStart, child: _SearchTrigger(expanded: true)),
                  ),
                  for (final (index, section) in sections.indexed) ...[
                    _GroupLabel(
                      key: ValueKey('nav-group-${section.key}'),
                      extended: true,
                      first: index == 0,
                      label: section.labelIn(arabic),
                      icon: section.icon,
                      accent: section.accent,
                      active: section.items.any((item) => _entrySelected(item, current)),
                      expanded: collapsed.isOpen(section.key),
                      onToggle: () => onToggle(section.key),
                    ),
                    if (collapsed.isOpen(section.key))
                      for (final e in _itemsWithHeadings(section.group, section.items, arabic)) ...[
                        if (e.$2 != null) _SubHeading(e.$2!),
                        _NavEntry(
                          item: e.$1,
                          selected: _entrySelected(e.$1, current),
                          extended: true,
                        ),
                      ],
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Same permission-filtered routes as the sidebar, no second menu inventory.
///
/// Every section stays reachable however many of them there are. With all
/// domains on, the sections are wider than the window: in Arabic the last one
/// (administration) fell off the left edge, and a plain mouse wheel does not
/// move a horizontal strip - the framework only follows `scrollDelta.dx` for a
/// horizontal axis, and a wheel sends `dy` - so the back office simply could
/// not be opened. Three things keep it reachable: the wheel is mapped to the
/// strip, a scrollbar is always visible, and once the sections do not fit a
/// pinned "more" button lists every one of them.
class _TopDropdownNavigation extends StatefulWidget {
  const _TopDropdownNavigation({required this.items,required this.current});
  final List<_NavItem> items; final String current;
  @override
  State<_TopDropdownNavigation> createState()=>_TopDropdownNavigationState();
}

class _TopDropdownNavigationState extends State<_TopDropdownNavigation> {
  static const double _moreWidth = 96;
  final ScrollController _controller = ScrollController();
  final GlobalKey _rowKey = GlobalKey();
  bool _overflowing = false;

  @override
  void dispose(){_controller.dispose();super.dispose();}

  /// Measures the strip against the space it was given, after it is laid out.
  void _measureOverflow(double viewport){
    WidgetsBinding.instance.addPostFrameCallback((_){
      if(!mounted)return;
      final box=_rowKey.currentContext?.findRenderObject() as RenderBox?;
      if(box==null||!box.hasSize)return;
      final overflowing=box.size.width>viewport+0.5;
      if(overflowing!=_overflowing)setState(()=>_overflowing=overflowing);
    });
  }

  /// A wheel over the strip moves it sideways, so a person with a mouse can
  /// reach the sections that start off-screen without knowing a shortcut.
  void _onPointerSignal(PointerSignalEvent event){
    if(event is! PointerScrollEvent||!_controller.hasClients)return;
    final delta=event.scrollDelta.dy!=0?event.scrollDelta.dy:event.scrollDelta.dx;
    if(delta==0)return;
    final position=_controller.position;
    final target=(position.pixels+delta).clamp(position.minScrollExtent,position.maxScrollExtent);
    if(target!=position.pixels)_controller.jumpTo(target);
  }

  Widget _sectionButton(_NavSection section,bool ar){
    return Padding(padding:const EdgeInsets.symmetric(horizontal:4,vertical:6),child:PopupMenuButton<String>(key:ValueKey('top-nav-${section.key}'),tooltip:section.labelIn(ar),onSelected:(path)=>context.go(path),itemBuilder:(context)=>[
      for(final item in section.items) PopupMenuItem(value:item.path,child:Row(children:[Icon(item.icon,color:item.accent.of(Theme.of(context).brightness),size:20),const SizedBox(width:10),Flexible(child:Text(item.label))])),
    ],child:Padding(padding:const EdgeInsets.all(10),child:Row(children:[Icon(section.icon,size:18,color:section.accent.of(Theme.of(context).brightness)),const SizedBox(width:6),Text(section.labelIn(ar),style:TextStyle(fontWeight:section.items.any((item)=>_entrySelected(item,widget.current))?FontWeight.w700:FontWeight.w500)),const Icon(Icons.arrow_drop_down,size:18)]))));
  }

  /// The back office and anything else past the edge, in one menu.
  Widget _moreButton(List<_NavSection> sections,bool ar){
    return PopupMenuButton<String>(
      key:const ValueKey('top-nav-more'),
      tooltip:ar?'كل الأقسام':'All sections',
      onSelected:(path)=>context.go(path),
      itemBuilder:(context)=>[
        for(final section in sections)...[
          PopupMenuItem<String>(enabled:false,height:32,child:Text(section.labelIn(ar),style:TextStyle(fontSize:12,fontWeight:FontWeight.w700,color:Theme.of(context).colorScheme.onSurfaceVariant))),
          for(final item in section.items) PopupMenuItem(value:item.path,child:Row(children:[Icon(item.icon,color:item.accent.of(Theme.of(context).brightness),size:20),const SizedBox(width:10),Flexible(child:Text(item.label))])),
        ],
      ],
      child:Padding(padding:const EdgeInsets.symmetric(horizontal:10,vertical:6),child:Row(mainAxisSize:MainAxisSize.min,children:[const Icon(Icons.more_horiz,size:18),const SizedBox(width:6),Text(ar?'المزيد':'More',style:const TextStyle(fontWeight:FontWeight.w500)),const Icon(Icons.arrow_drop_down,size:18)])),
    );
  }

  @override
  Widget build(BuildContext context) {
    final ar=Localizations.localeOf(context).languageCode=='ar';
    final sections = _sectionsOf(widget.items);
    return Material(color:Theme.of(context).colorScheme.surface,child:LayoutBuilder(builder:(context,constraints){
      final viewport=constraints.maxWidth-(_overflowing?_moreWidth:0);
      _measureOverflow(viewport);
      return Row(children:[
        Expanded(child:Listener(onPointerSignal:_onPointerSignal,child:Scrollbar(controller:_controller,thumbVisibility:true,thickness:4,child:SingleChildScrollView(controller:_controller,scrollDirection:Axis.horizontal,child:Container(key:_rowKey,alignment:AlignmentDirectional.centerStart,child:Row(key:const Key('top-dropdown-navigation'),children:[
          for(final section in sections) _sectionButton(section,ar),
        ])))))),
        if(_overflowing) _moreButton(sections,ar),
      ]);
    }));
  }
}
