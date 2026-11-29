import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/error/app_error_text.dart';
import 'package:erp_kayan/core/error/failure.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../widget/test_harness.dart';

class _Failing implements HttpClientAdapter {
  _Failing(this.type, this.error);
  final DioExceptionType type;
  final Object? error;
  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    throw DioException(requestOptions: options, type: type, error: error);
  }

  @override
  void close({bool force = false}) {}
}

Future<NetworkFailure> _fail(DioExceptionType type, [Object? error]) async {
  final dio = Dio(BaseOptions(baseUrl: 'http://127.0.0.1:3210/api/v1'))..httpClientAdapter = _Failing(type, error);
  final api = ApiClient(AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'), FakeTokenStore(), dio: dio);
  try {
    await api.getObject('/x');
  } on NetworkFailure catch (f) {
    return f;
  }
  throw StateError('no failure');
}

void main() {
  test('the failure says why the server could not be reached', () async {
    expect((await _fail(DioExceptionType.connectionError, 'Connection refused, errno = 111')).kind, NetworkKind.serverOff);
    expect((await _fail(DioExceptionType.connectionError, 'Network is unreachable')).kind, NetworkKind.wrongAddress);
    expect((await _fail(DioExceptionType.connectionError, 'something else')).kind, NetworkKind.unknown);
    expect((await _fail(DioExceptionType.connectionTimeout)).kind, NetworkKind.noAnswer);
    expect((await _fail(DioExceptionType.receiveTimeout)).kind, NetworkKind.slowAnswer);
  });

  test('each kind gets its own Arabic and English instruction', () {
    for (final arabic in [true, false]) {
      final resolver = AppErrorMessageResolver(isArabic: arabic);
      final texts = {
        for (final kind in [NetworkKind.serverOff, NetworkKind.wrongAddress, NetworkKind.noAnswer, NetworkKind.slowAnswer])
          resolver.resolve(NetworkFailure('x', null, kind)).businessMessage,
      };
      expect(texts.length, 4);
      expect(texts.every((t) => t != null && t.isNotEmpty), isTrue);
    }
    expect(const AppErrorMessageResolver(isArabic: true).resolve(const NetworkFailure()).hasBusinessMessage, isFalse);
  });
}
