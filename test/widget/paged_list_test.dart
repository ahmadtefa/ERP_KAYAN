import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/invoicing/presentation/providers/invoice_providers.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// Serves [total] synthetic invoices page by page, like the server does, and
/// remembers every query it was asked.
class _PagedApi extends ApiClient {
  _PagedApi(this.total)
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  final int total;
  final List<Map<String, dynamic>> queries = [];

  @override
  int? lastTotalFor(String path) => total;

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    queries.add(Map<String, dynamic>.from(query ?? const {}));
    final page = (query?['page'] as int?) ?? 1;
    final size = (query?['pageSize'] as int?) ?? 50;
    final from = (page - 1) * size;
    final to = (from + size) > total ? total : from + size;
    return [for (var i = from; i < to; i++) {'id': 'inv-$i'}];
  }
}

void main() {
  test('pages are appended until the server total is reached', () async {
    final api = _PagedApi(120);
    final container = ProviderContainer(overrides: [apiClientProvider.overrideWithValue(api)]);
    addTearDown(container.dispose);
    final notifier = container.read(salesInvoicesProvider.notifier);

    expect((await container.read(salesInvoicesProvider.future)).length, 50);
    expect(notifier.hasMore, isTrue);
    expect(notifier.total, 120);

    await notifier.loadMore();
    expect(container.read(salesInvoicesProvider).value!.length, 100);
    expect(notifier.hasMore, isTrue);

    // The last page is short (20 rows): the boundary ends the list.
    await notifier.loadMore();
    final rows = container.read(salesInvoicesProvider).value!;
    expect(rows.length, 120);
    expect(rows.last['id'], 'inv-119');
    expect(notifier.hasMore, isFalse);

    // Asking again changes nothing and sends no request.
    final sent = api.queries.length;
    await notifier.loadMore();
    expect(api.queries.length, sent);
  });

  test('an exact multiple of the page size has no extra page', () async {
    final api = _PagedApi(100);
    final container = ProviderContainer(overrides: [apiClientProvider.overrideWithValue(api)]);
    addTearDown(container.dispose);
    final notifier = container.read(salesInvoicesProvider.notifier);
    await container.read(salesInvoicesProvider.future);
    await notifier.loadMore();
    expect(container.read(salesInvoicesProvider).value!.length, 100);
    expect(notifier.hasMore, isFalse);
  });

  test('a filter restarts at page 1 and rides along with every later page', () async {
    final api = _PagedApi(120);
    final container = ProviderContainer(overrides: [apiClientProvider.overrideWithValue(api)]);
    addTearDown(container.dispose);
    final notifier = container.read(salesInvoicesProvider.notifier);
    await container.read(salesInvoicesProvider.future);
    await notifier.loadMore();

    await notifier.applyFilters({'status': 'draft'});
    expect(container.read(salesInvoicesProvider).value!.length, 50);
    expect(api.queries.last, {'status': 'draft', 'page': 1, 'pageSize': 50});

    await notifier.loadMore();
    expect(api.queries.last, {'status': 'draft', 'page': 2, 'pageSize': 50});
    expect(container.read(salesInvoicesProvider).value!.length, 100);
  });
}
