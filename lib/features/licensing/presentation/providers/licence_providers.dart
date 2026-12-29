import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../auth/presentation/providers/auth_providers.dart';
import '../../data/licence_data_source.dart';

final licenceDataSourceProvider = Provider<LicenceDataSource>(
  (ref) => LicenceDataSource(ref.watch(apiClientProvider)),
);

/// The licence state, read from the server.
///
/// A failure here is **not** treated as "unlicensed": the server's own guard
/// fails closed for protected business requests when the licence cannot be
/// verified. The client still leaves repair and backup routes reachable.
/// The gate therefore only blocks on a positive `blocked: true`.
final licenceStatusProvider = FutureProvider<LicenceStatus>((ref) async {
  final data = await ref.read(licenceDataSourceProvider).status();
  return LicenceStatus.fromJson(data);
});

/// Applies one key, or confirms the clock, and refreshes the status.
///
/// Returns the error message to show, or `null` on success, which is the same
/// shape the other controllers in the program use.
class LicenceActions {
  LicenceActions(this._ref);

  final Ref _ref;

  Future<Object?> apply(String operation, String key) async {
    final trimmed = key.trim();
    if (trimmed.isEmpty) {
      return 'EMPTY';
    }
    try {
      await _ref.read(licenceDataSourceProvider).apply(operation, trimmed);
      _ref.invalidate(licenceStatusProvider);
      return null;
    } catch (error) {
      return error;
    }
  }

  /// Applies a maintenance key to the repair it names. Returns the server's
  /// answer - which says what changed - or the error to show.
  Future<Map<String, dynamic>?> maintain(String action, String key) async {
    final trimmed = key.trim();
    if (trimmed.isEmpty) return null;
    try {
      final result = await _ref.read(licenceDataSourceProvider).maintain(action, trimmed);
      _ref.invalidate(licenceStatusProvider);
      return result;
    } catch (error) {
      _lastMaintenanceError = error;
      return null;
    }
  }

  /// The refusal from the last repair attempt, so the screen can show why.
  Object? _lastMaintenanceError;
  Object? get lastMaintenanceError => _lastMaintenanceError;

  Future<Object?> confirmClock() async {
    try {
      await _ref.read(licenceDataSourceProvider).confirmClock();
      _ref.invalidate(licenceStatusProvider);
      return null;
    } catch (error) {
      return error;
    }
  }

  Future<List<Map<String, dynamic>>> events() async {
    final data = await _ref.read(licenceDataSourceProvider).events();
    final items = data['items'];
    if (items is! List) return const [];
    return items
        .whereType<Map>()
        .map((row) => Map<String, dynamic>.from(row))
        .toList(growable: false);
  }
}

final licenceActionsProvider = Provider<LicenceActions>(LicenceActions.new);
