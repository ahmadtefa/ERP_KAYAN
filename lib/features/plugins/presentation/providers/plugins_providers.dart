import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../auth/presentation/providers/auth_providers.dart';
import '../../data/plugins_data_source.dart';
import '../../domain/plugin_screen.dart';

final pluginsDataSourceProvider = Provider<PluginsDataSource>(
  (ref) => PluginsDataSource(ref.watch(apiClientProvider)),
);

/// The add-on screens for the signed-in company.
///
/// Signed out it is empty rather than an error: the menu is not shown then,
/// and an add-on list is not something a signed-out visitor may read.
final pluginScreensProvider = FutureProvider<List<PluginScreen>>((ref) async {
  final user = ref.watch(currentUserProvider);
  if (user == null) return const [];
  return ref.watch(pluginsDataSourceProvider).fetchScreens();
});

/// The rows of one list screen, re-read when [pluginRowsRevisionProvider]
/// changes so a save on a sibling screen shows up without a restart.
final pluginRowsProvider =
    FutureProvider.family<List<Map<String, dynamic>>, PluginScreen>((
      ref,
      screen,
    ) {
      ref.watch(pluginRowsRevisionProvider);
      return ref.watch(pluginsDataSourceProvider).fetchRows(screen);
    });

/// One record of a detail screen, and the tables the add-on returns beside it.
///
/// Keyed by the screen and the values the row carried into its path, so two
/// orders opened one after the other are two answers, not one stale one.
final pluginDetailProvider =
    FutureProvider.family<
      Map<String, dynamic>,
      ({PluginScreen screen, Map<String, String> values})
    >((ref, request) {
      ref.watch(pluginRowsRevisionProvider);
      return ref
          .watch(pluginsDataSourceProvider)
          .fetchDetail(request.screen, request.values);
    });

/// The packages the add-on inbox refused, with the reason and whether the owner may accept one.
///
/// A package built before signing existed carries no vendor signature; the program refuses it
/// until the owner says, on this screen, that the file came from him.
final pluginRefusedInboxProvider = FutureProvider<List<Map<String, dynamic>>>((
  ref,
) async {
  final user = ref.watch(currentUserProvider);
  if (user == null) return const [];
  return ref.watch(pluginsDataSourceProvider).refusedInbox();
});

/// The add-ons installed on this program, for the administration screen.
final pluginAdminListProvider = FutureProvider<List<Map<String, dynamic>>>((
  ref,
) async {
  final user = ref.watch(currentUserProvider);
  if (user == null) return const [];
  final source = ref.watch(pluginsDataSourceProvider);
  // An add-on's own Setup cannot register itself; it leaves its package for the
  // program to install. This is the moment the person who just ran that Setup
  // is looking, so the package is installed here rather than on the next start.
  // A refusal is not swallowed into a broken list: the list below reports what
  // the server says, and a package that could not be installed is written to
  // the program's log and set aside with its reason.
  try {
    await source.reconcile();
  } catch (_) {
    // The list still has to load, and it reports the real state either way.
  }
  return source.fetchInstalled();
});

/// Bumped after a save or an install so every open add-on list re-reads.
class PluginRowsRevision extends Notifier<int> {
  @override
  int build() => 0;

  void bump() => state = state + 1;
}

final pluginRowsRevisionProvider = NotifierProvider<PluginRowsRevision, int>(
  PluginRowsRevision.new,
);

/// Re-reads the add-on screens after the administrator installs, enables or
/// removes one. Called from the add-ons screen.
void refreshPluginScreens(WidgetRef ref) {
  ref.invalidate(pluginScreensProvider);
  ref.invalidate(pluginAdminListProvider);
  ref.read(pluginRowsRevisionProvider.notifier).bump();
}
