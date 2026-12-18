part of '../erp_shell.dart';

// The role names live in the auth layer so a test can read them too.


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
      _NavGroup.accounting => arabic ? 'المحاسبة' : 'Accounting',
      _NavGroup.parties => arabic ? 'العملاء والموردون' : 'Parties',
      _NavGroup.inventory => arabic ? 'المخزون' : 'Inventory',
      _NavGroup.sales => arabic ? 'المبيعات' : 'Sales',
      _NavGroup.purchases => arabic ? 'المشتريات' : 'Purchasing',
      _NavGroup.insights => arabic ? 'التحليل' : 'Insights',
      _NavGroup.addons => arabic ? 'الإضافات' : 'Add-ons',
      _NavGroup.administration => arabic ? 'الإدارة والبيانات' : 'Administration',
    };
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
    final initials = _initials(user.fullName, user.username);
    final photo = ref.watch(userPhotoProvider((companyId:user.companyId,userId:user.id))).asData?.value;
    // The role in words, never its code: a Latin code under the person's name
    // reads as an account handle, and it is the one place the sidebar showed
    // English to someone reading the program in Arabic. A role with no name
    // here is left out rather than shown as a code.
    final role = user.roles.isEmpty
        ? ''
        : roleNameFor(user.roles.first, arabic: Localizations.localeOf(context).languageCode == 'ar');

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
          message: role.isEmpty ? user.fullName : '${user.fullName}\n$role',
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
                Text(
                  user.fullName,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.bodyMedium?.copyWith(
                    color: _sidebarText(context),
                    fontWeight: FontWeight.w700,
                    fontSize: 13,
                  ),
                ),
                if (role.isNotEmpty)
                  Text(
                    role,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: theme.textTheme.labelSmall?.copyWith(
                      color: _sidebarMuted(context),
                      fontSize: 10.5,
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
                  user.fullName,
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
