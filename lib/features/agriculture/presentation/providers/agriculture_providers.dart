import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/json/json_utils.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../plugins/presentation/providers/plugins_providers.dart';

/// Whether this company has the farm switched on.
///
/// The server answers `/plugins/screens` with the add-ons enabled for the
/// company and nothing else, so an empty answer means the activity key has not
/// been entered yet - which is the one thing the farm home has to say instead
/// of drawing a dashboard of numbers it cannot read.
final farmEnabledProvider = Provider<bool>((ref) {
  final screens = ref.watch(pluginScreensProvider).asData?.value;
  if (screens == null) return false;
  return screens.any((screen) => screen.pluginId == 'agriculture');
});

/// The farm's own numbers, read from the add-on's own routes.
///
/// The add-on keeps owning the data - its tables, its costing, its posting to
/// the books - and the farm program only draws it. A second copy of the rules
/// in the shell is how a screen and the books start disagreeing.
final farmCyclesProvider = FutureProvider<List<Json>>((ref) async {
  ref.watch(pluginRowsRevisionProvider);
  final user = ref.watch(currentUserProvider);
  if (user == null) return const [];
  return ref.read(apiClientProvider).getList('/plugins/agriculture/cycles');
});

/// One cycle, by its number, from the list the add-on already returns.
final farmCycleProvider = FutureProvider.family<Json?, String>((ref, number) async {
  final cycles = await ref.watch(farmCyclesProvider.future);
  for (final cycle in cycles) {
    if (text(cycle, 'number') == number) return cycle;
  }
  return null;
});

/// The expenses recorded on one cycle.
final farmCycleExpensesProvider =
    FutureProvider.family<List<Json>, String>((ref, number) async {
  ref.watch(pluginRowsRevisionProvider);
  final user = ref.watch(currentUserProvider);
  if (user == null) return const [];
  final rows = await ref.read(apiClientProvider).getList('/plugins/agriculture/cycles/expenses');
  return [
    for (final row in rows)
      if (text(row, 'cycleNumber') == number) row,
  ];
});

/// The supplies issued to one cycle.
final farmCycleSuppliesProvider =
    FutureProvider.family<List<Json>, String>((ref, number) async {
  ref.watch(pluginRowsRevisionProvider);
  final user = ref.watch(currentUserProvider);
  if (user == null) return const [];
  final rows = await ref.read(apiClientProvider).getList('/plugins/agriculture/cycles/supplies');
  return [
    for (final row in rows)
      if (text(row, 'cycleNumber') == number) row,
  ];
});

/// The harvests taken off one cycle.
final farmCycleHarvestsProvider =
    FutureProvider.family<List<Json>, String>((ref, number) async {
  ref.watch(pluginRowsRevisionProvider);
  final user = ref.watch(currentUserProvider);
  if (user == null) return const [];
  final rows = await ref.read(apiClientProvider).getList('/plugins/agriculture/cycles/harvests');
  return [
    for (final row in rows)
      if (text(row, 'cycleNumber') == number) row,
  ];
});

/// The cycles whose harvest is due soon: the farm's morning list.
final farmHarvestAlertsProvider = FutureProvider<List<Json>>((ref) async {
  ref.watch(pluginRowsRevisionProvider);
  final user = ref.watch(currentUserProvider);
  if (user == null) return const [];
  return ref.read(apiClientProvider).getList('/plugins/agriculture/alerts/harvest');
});
