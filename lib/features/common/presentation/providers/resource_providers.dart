import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/json/json_utils.dart';
import '../../../auth/presentation/providers/auth_providers.dart';

/// Loads a collection endpoint and exposes the standard async states.
///
/// Every list in the application is one of these, so refresh, retry and error
/// handling behave identically everywhere. Subclasses only say where the data
/// lives.
abstract class JsonListController extends AsyncNotifier<List<Json>> {
  int _loadGeneration = 0;
  Future<AsyncValue<List<Json>>>? _latestLoad;
  String get resourcePath;

  Map<String, dynamic> get resourceQuery => const {};

  /// A list the server pages (invoices, journal entries): the first page is
  /// loaded, then [loadMore] appends the next ones. Everything else loads whole.
  bool get paged => false;

  int get pageSize => 50;

  int _page = 1;
  int? _total;
  bool _loadingMore = false;
  bool _lastPageFull = false;
  Map<String, dynamic> _filters = const {};

  /// More rows exist on the server than are on the screen.
  bool get hasMore {
    final shown = state.asData?.value.length ?? 0;
    if (!paged) return false;
    // A server that sends no total is asked again while the last page came back full.
    if (_total == null) return _lastPageFull;
    return shown < _total!;
  }

  bool get loadingMore => _loadingMore;

  /// How many rows the server holds for the current filters (null until known).
  int? get total => _total;

  /// Sets server-side filters (for example a status) and reads the list again
  /// from the first page, so a filter never applies to loaded pages only.
  Future<void> applyFilters(Map<String, dynamic> filters) async {
    _filters = filters;
    await reload();
  }

  Future<void> loadMore() async {
    if (!hasMore || _loadingMore) return;
    final generation = _loadGeneration;
    _loadingMore = true;
    try {
      final next = _page + 1;
      final api = ref.read(apiClientProvider);
      final rows = await api.getList(
        resourcePath,
        query: {...resourceQuery, ..._filters, 'page': next, 'pageSize': pageSize},
      );
      if (generation != _loadGeneration) return;
      final current = state.asData?.value ?? const <Json>[];
      final known = {for (final r in current) '${r['id']}'};
      _page = next;
      _lastPageFull = rows.length >= pageSize;
      _total = api.lastTotalFor(resourcePath) ?? _total;
      state = AsyncValue.data([
        ...current,
        for (final r in rows)
          if (!known.contains('${r['id']}')) r,
      ]);
    } finally {
      _loadingMore = false;
    }
  }

  @override
  Future<List<Json>> build() async {
    // Riverpod publishes the value returned by build independently of state
    // assigned by reload. If a refresh starts while this first request is in
    // flight, build must follow the newest request instead of returning its
    // obsolete result (or error) later.
    ref.onDispose(() {
      _loadGeneration++;
      _latestLoad = null;
    });
    var request = _startLoad();
    while (true) {
      final generation = _loadGeneration;
      final result = await request;
      if (generation == _loadGeneration || _latestLoad == null) {
        return result.requireValue;
      }
      request = _latestLoad!;
    }
  }

  Future<List<Json>> _load() async {
    if (paged) {
      final api = ref.read(apiClientProvider);
      final rows = await api.getList(
        resourcePath,
        query: {...resourceQuery, ..._filters, 'page': 1, 'pageSize': pageSize},
      );
      _page = 1;
      _lastPageFull = rows.length >= pageSize;
      _total = api.lastTotalFor(resourcePath);
      return rows;
    }
    final api = ref.read(apiClientProvider);
    final first = await api.getList(resourcePath, query: resourceQuery.isEmpty ? null : resourceQuery);
    // The server answers one default page (50 rows). A list that is not paged on screen must still hold every
    // record, otherwise a customer, item or voucher past the 50th would be missing from lists and pickers
    // without any sign. When the server reports a larger total, read the remaining pages.
    final total = api.lastTotalFor(resourcePath);
    if (first.isEmpty || total == null || total <= first.length) return first;
    final rows = <Json>[...first];
    final known = {for (final r in first) '${r['id']}'};
    final size = first.length;
    for (var page = 2; rows.length < total && page <= 200; page++) {
      final next = await api.getList(
        resourcePath,
        query: {...resourceQuery, 'page': page, 'pageSize': size},
      );
      var added = 0;
      for (final r in next) {
        if (known.add('${r['id']}')) {
          rows.add(r);
          added++;
        }
      }
      if (added == 0 || next.length < size) break;
    }
    return rows;
  }

  Future<AsyncValue<List<Json>>> _startLoad() {
    _loadGeneration++;
    return _latestLoad = AsyncValue.guard(_load);
  }

  /// Re-reads the collection, showing the loading state again.
  Future<void> reload() async {
    // An explicit refresh always reads from the server, never from the short-lived cache.
    ref.read(apiClientProvider).clearReferenceCache();
    final request = _startLoad();
    final generation = _loadGeneration;
    state = const AsyncValue.loading();
    final result = await request;
    if (generation == _loadGeneration) state = result;
  }

  /// Re-reads quietly, keeping the current rows on screen meanwhile.
  Future<void> refreshQuietly() async {
    final request = _startLoad();
    final generation = _loadGeneration;
    final result = await request;
    if (generation == _loadGeneration) state = result;
  }

}

/// A collection that is refetched from scratch each time it is asked for.
///
/// Used by pickers, where a stale list would offer a customer that has just
/// been deactivated.
final customersProvider = FutureProvider<List<Json>>((ref) async {
  return ref
      .read(apiClientProvider)
      .getList('/parties/customers', query: const {'includeInactive': 'true'});
});

final suppliersProvider = FutureProvider<List<Json>>((ref) async {
  return ref
      .read(apiClientProvider)
      .getList('/parties/suppliers', query: const {'includeInactive': 'true'});
});

final itemsProvider = FutureProvider<List<Json>>((ref) async {
  return ref
      .read(apiClientProvider)
      .getList('/inventory/items', query: const {'includeInactive': 'true'});
});

final activeItemsProvider = FutureProvider<List<Json>>((ref) async {
  final items = await ref.watch(itemsProvider.future);
  return items
      .where((item) => flag(item, 'isActive', fallback: true))
      .toList(growable: false);
});

final activeCustomersProvider = FutureProvider<List<Json>>((ref) async {
  final rows = await ref.watch(customersProvider.future);
  return rows
      .where((row) => flag(row, 'isActive', fallback: true))
      .toList(growable: false);
});

final activeSuppliersProvider = FutureProvider<List<Json>>((ref) async {
  final rows = await ref.watch(suppliersProvider.future);
  return rows
      .where((row) => flag(row, 'isActive', fallback: true))
      .toList(growable: false);
});
