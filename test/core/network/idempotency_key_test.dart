import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/error/failure.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../widget/test_harness.dart';

/// Answers each POST with the next scripted outcome and records the key it carried.
class _ScriptedAdapter implements HttpClientAdapter {
  _ScriptedAdapter(this.outcomes);
  final List<int?> outcomes; // null = connection dropped, else status code
  final List<String?> keys = [];
  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    keys.add(options.headers['Idempotency-Key'] as String?);
    final next = outcomes.removeAt(0);
    if (next == null) {
      throw DioException(requestOptions: options, type: DioExceptionType.receiveTimeout);
    }
    return ResponseBody.fromString(
      next < 400 ? '{"id":"x"}' : '{"code":"SOME_REFUSAL","message":"no"}',
      next,
      headers: {Headers.contentTypeHeader: [Headers.jsonContentType]},
    );
  }

  @override
  void close({bool force = false}) {}
}

ApiClient _client(_ScriptedAdapter adapter, {RetryKeyStore? retryKeys}) {
  final dio = Dio(BaseOptions(
    baseUrl: 'http://127.0.0.1:3210/api/v1',
    validateStatus: (s) => s != null && s < 400,
  ))..httpClientAdapter = adapter;
  return ApiClient(
    AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
    FakeTokenStore(),
    dio: dio,
    retryKeys: retryKeys ?? MemoryRetryKeyStore(),
  );
}

void main() {
  test('a retry after a lost answer carries the same key, and a later new save gets a new one', () async {
    final adapter = _ScriptedAdapter([null, 201, 201]);
    final api = _client(adapter);
    await expectLater(api.post('/sales/invoices', body: {'total': '10.00'}), throwsA(isA<NetworkFailure>()));
    await api.post('/sales/invoices', body: {'total': '10.00'});
    await api.post('/sales/invoices', body: {'total': '10.00'});
    expect(adapter.keys[0], isNotNull);
    expect(adapter.keys[1], adapter.keys[0]);
    expect(adapter.keys[2], isNot(adapter.keys[0]));
  });

  test('a retry key survives a restart: the reopened app carries the same key', () async {
    final store = MemoryRetryKeyStore();
    final first = _ScriptedAdapter([null, 201]);
    await expectLater(
      _client(first, retryKeys: store).post('/inventory/stock-documents', body: {'kind': 'ADJUSTMENT'}),
      throwsA(isA<NetworkFailure>()),
    );
    // A new client is a restarted app: it must find the key the first attempt
    // left behind, or the server books a second draft.
    final second = _ScriptedAdapter([201]);
    await _client(second, retryKeys: store).post('/inventory/stock-documents', body: {'kind': 'ADJUSTMENT'});
    expect(second.keys.single, first.keys.single);
  });

  test('a success on the same path makes an older unanswered intent stale: same body, new key', () async {
    final store = MemoryRetryKeyStore();
    final adapter = _ScriptedAdapter([null, 201, 201]);
    final api = _client(adapter, retryKeys: store);
    // Save 5: the answer is lost.
    await expectLater(api.post('/inventory/stock-takes/t1/count', body: {'q': '5'}), throwsA(isA<NetworkFailure>()));
    // Edit to 6: a different body, its own key, and it succeeds.
    await api.post('/inventory/stock-takes/t1/count', body: {'q': '6'});
    // Back to 5: a new request, not a replay of the first answer.
    await api.post('/inventory/stock-takes/t1/count', body: {'q': '5'});
    expect(adapter.keys[1], isNot(adapter.keys[0]));
    expect(adapter.keys[2], isNot(adapter.keys[0]));
    expect(adapter.keys[2], isNot(adapter.keys[1]));
  });

  test('a final refusal forgets the key, a different body never shares one, sign-in has none', () async {
    final adapter = _ScriptedAdapter([422, 201, 201, 200]);
    final api = _client(adapter);
    await expectLater(api.post('/sales/invoices', body: {'total': '1'}), throwsA(isA<ApiFailure>()));
    await api.post('/sales/invoices', body: {'total': '1'});
    await api.post('/sales/invoices', body: {'total': '2'});
    await api.post('/auth/login', body: {'username': 'a'});
    expect(adapter.keys[1], isNot(adapter.keys[0]));
    expect(adapter.keys[2], isNot(adapter.keys[1]));
    expect(adapter.keys[3], isNull);
  });
}
