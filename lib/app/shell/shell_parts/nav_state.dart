part of '../erp_shell.dart';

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
final _sidebarManuallyCollapsedProvider = NotifierProvider<_SidebarCollapseNotifier, bool>(_SidebarCollapseNotifier.new);
