part of '../erp_shell.dart';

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
    this.addon,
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

  /// Set on an entry an installed add-on brought with it. Such an entry sits
  /// in a section of its own, named after the add-on, rather than inside a
  /// section the build knows about - see [_AddonNavGroup].
  final _AddonNavGroup? addon;

  SectionAccent get accent => accentOverride ?? addon?.accent ?? _accentForGroup(group);

  bool allows(bool Function(String) can) {
    final required = permissions;
    if (required == null || required.isEmpty) return true;
    return requireAll ? required.every(can) : required.any(can);
  }
}

/// A section of the menu that an installed add-on brings with it.
///
/// The rest of the menu is a fixed list the build knows. This part cannot be:
/// whether an add-on is installed and enabled is the owner's decision at
/// runtime, and the program learns it from the server. The section exists only
/// while the add-on is enabled for this company, is named after the add-on,
/// and disappears the moment it is switched off.
class _AddonNavGroup {
  const _AddonNavGroup({required this.pluginId, required this.label});

  final String pluginId;

  /// The add-on's own name from its manifest, e.g. «الصيانة».
  final String label;

  /// The collapse state is keyed by a string, so a section that only exists
  /// at runtime has a stable key of its own.
  String get key => 'addon:$pluginId';

  IconData get icon => _addonIcons[pluginId] ?? Icons.extension_rounded;

  /// Add-ons share the administration colour: they are not core modules, and
  /// a colour of their own would claim a place in the palette the program
  /// does not have. An add-on that becomes a daily destination can be given
  /// one here.
  SectionAccent get accent => SectionAccents.administration;

  @override
  bool operator ==(Object other) => other is _AddonNavGroup && other.pluginId == pluginId;

  @override
  int get hashCode => pluginId.hashCode;
}

/// The icon an add-on's section carries. A known add-on gets an icon that says
/// what it does; anything else falls back to the plug, which is honest about
/// being an add-on rather than pretending to be a module.
const _addonIcons = <String, IconData>{
  'maintenance': Icons.build_rounded,
  'manufacturing': Icons.precision_manufacturing_rounded,
  'agriculture': Icons.agriculture_rounded,
  'brick': Icons.layers_rounded,
  'feed-mill': Icons.grain_rounded,
};

/// The menu is grouped by the job it belongs to, not alphabetically. Groups
/// with no visible item disappear entirely, so a cashier never sees an empty
/// "Accounting" heading.
enum _NavGroup { overview, accounting, parties, inventory, sales, purchases, insights, addons, administration }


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
    required this.label,
    required this.icon,
    required this.accent,
    required this.group,
    required this.items,
  });

  /// The collapse state's key: the enum's name for a core section, `addon:<id>`
  /// for an add-on's.
  final String key;

  /// The add-on's own name, or null for a core section whose label comes from
  /// the enum in the person's language.
  final String? label;
  final IconData icon;
  final SectionAccent accent;

  /// The core group whose sub-headings apply. An add-on's section has none.
  final _NavGroup group;
  final List<_NavItem> items;

  String labelIn(bool arabic) => label ?? _Sidebar._groupLabel(group, arabic);
}

/// The sections in drawing order: the core ones in their own order, with each
/// enabled add-on's section just before administration, which stays last
/// because it is the back office.
List<_NavSection> _sectionsOf(List<_NavItem> items) {
  final core = <_NavGroup, List<_NavItem>>{};
  final addons = <_AddonNavGroup, List<_NavItem>>{};
  for (final item in items) {
    final addon = item.addon;
    if (addon == null) {
      core.putIfAbsent(item.group, () => []).add(item);
    } else {
      addons.putIfAbsent(addon, () => []).add(item);
    }
  }
  final sections = <_NavSection>[];
  for (final group in _NavGroup.values) {
    if (group == _NavGroup.administration) {
      for (final entry in addons.entries) {
        sections.add(
          _NavSection(
            key: entry.key.key,
            label: entry.key.label,
            icon: entry.key.icon,
            accent: entry.key.accent,
            group: _NavGroup.addons,
            items: entry.value,
          ),
        );
      }
    }
    final list = core[group];
    if (list == null || list.isEmpty) continue;
    sections.add(
      _NavSection(
        key: group.name,
        label: null,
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
bool _entrySelected(_NavItem item, String current) {
  if (current == item.path || current.startsWith('${item.path}/')) return true;
  final addon = item.addon;
  return addon != null && current.startsWith('/addons/${addon.pluginId}/');
}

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
