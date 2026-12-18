part of '../erp_shell.dart';

/// Each section owns one colour (see [SectionAccents]): the selected entry
/// is recognisable by its text, icon tile, background and edge indicator
/// all switching to it, and the top bar repeats it — so where you are is
/// visible before you read a word.
IconData _iconForGroup(_NavGroup group) => switch (group) {
  _NavGroup.overview => Icons.dashboard_rounded,
  _NavGroup.accounting => Icons.account_balance_rounded,
  _NavGroup.parties => Icons.groups_rounded,
  _NavGroup.inventory => Icons.warehouse_rounded,
  _NavGroup.sales => Icons.point_of_sale_rounded,
  _NavGroup.purchases => Icons.shopping_cart_rounded,
  _NavGroup.insights => Icons.insights_rounded,
  _NavGroup.addons => Icons.extension_rounded,
  _NavGroup.administration => Icons.settings_rounded,
};

SectionAccent _accentForGroup(_NavGroup group) => switch (group) {
  _NavGroup.overview => SectionAccents.overview,
  _NavGroup.accounting => SectionAccents.accounting,
  _NavGroup.parties => SectionAccents.parties,
  _NavGroup.inventory => SectionAccents.inventory,
  _NavGroup.sales => SectionAccents.sales,
  _NavGroup.purchases => SectionAccents.purchases,
  _NavGroup.insights => SectionAccents.insights,
  _NavGroup.addons => SectionAccents.administration,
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
