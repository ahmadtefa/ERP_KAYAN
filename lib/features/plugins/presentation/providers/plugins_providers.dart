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

/// The add-ons installed on this program, for the administration screen.
final pluginAdminListProvider = FutureProvider<List<Map<String, dynamic>>>((ref) {
  final user = ref.watch(currentUserProvider);
  if (user == null) return Future.value(const []);
  return ref.watch(pluginsDataSourceProvider).fetchInstalled();
});

/// Bumped after a save or an install so every open add-on list re-reads.
class PluginRowsRevision extends Notifier<int> {
  @override
  int build() => 0;

  void bump() => state = state + 1;
}

final pluginRowsRevisionProvider =
    NotifierProvider<PluginRowsRevision, int>(PluginRowsRevision.new);

/// Re-reads the add-on screens after the administrator installs, enables or
/// removes one. Called from the add-ons screen.
void refreshPluginScreens(WidgetRef ref) {
  ref.invalidate(pluginScreensProvider);
  ref.invalidate(pluginAdminListProvider);
  ref.read(pluginRowsRevisionProvider.notifier).bump();
}
