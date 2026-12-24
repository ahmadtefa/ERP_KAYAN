import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/error/failure.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/core/storage/token_store.dart';
import 'package:flutter_test/flutter_test.dart';

/// A transport that answers the way the real server does: the access token
/// expires, `/auth/refresh` issues a new pair, and the original request is
/// replayed.
class _ScriptedAdapter implements HttpClientAdapter {
  _ScriptedAdapter();

  final List<String> paths = [];
  int protectedCalls = 0;
  final List<List<int>> requestBodies = [];

  /// How many protected requests the scripted server answers 401 to. Two when
  /// the test wants two requests to notice the expiry at the same moment.
  int expireFirst = 1;

  /// When true, the refresh endpoint answers 401 - a revoked token.
  bool refuseRefresh = false;
  bool unavailableRefresh = false;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    paths.add(options.path);
    if (options.path != '/auth/refresh' && requestStream != null) {
      requestBodies.add((await requestStream.toList()).expand((part) => part).toList());
    }
    if (options.path == '/auth/refresh') {
      if (unavailableRefresh) {
        return ResponseBody.fromString('{}', 503, headers: _json);
      }
      if (refuseRefresh) {
        return ResponseBody.fromString('{}', 401, headers: _json);
      }
      return ResponseBody.fromString(
        '{"accessToken":"access-2","refreshToken":"refresh-2"}',
        200,
        headers: _json,
      );
    }
    protectedCalls += 1;
    if (protectedCalls <= expireFirst) {
      return ResponseBody.fromString(
        '{"message":"expired"}',
        401,
        headers: _json,
      );
    }
    return ResponseBody.fromString('{"ok":true}', 200, headers: _json);
  }

  static const _json = {
    Headers.contentTypeHeader: [Headers.jsonContentType],
  };

  @override
  void close({bool force = false}) {}
}

/// A server whose lock-screen check refuses a wrong password and nothing else.
class _ReauthRefusedAdapter implements HttpClientAdapter {
  _ReauthRefusedAdapter();

  final List<String> paths = [];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    paths.add(options.path);
    return ResponseBody.fromString(
      '{"code":"REAUTH_FAILED","message":"كلمة المرور غير صحيحة."}',
      401,
      headers: const {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

class _RefusingBackend implements SecureTokenBackend {
  @override
  Future<void> write(String key, String value) async =>
      throw UnsupportedError('FlutterSecureStorageWeb only works in secure contexts');

  @override
  Future<String?> read(String key) async => null;

  @override
  Future<void> delete(String key) async {}
}

ApiClient _buildClient(HttpClientAdapter adapter, TokenStore store) {
  final dio = Dio(
    BaseOptions(
      baseUrl: 'http://127.0.0.1:3000/api/v1',
      validateStatus: (status) => status != null && status < 400,
    ),
  )..httpClientAdapter = adapter;
  return ApiClient(
    const AppConfig(
      environment: AppEnvironment.development,
      apiBaseUrl: 'http://127.0.0.1:3000/api/v1',
      connectTimeout: Duration(seconds: 5),
      receiveTimeout: Duration(seconds: 5),
    ),
    store,
    dio: dio,
  );
}

void main() {
  test('a pre-login password change rejection is not reported as session expiry', () async {
    final adapter = _ScriptedAdapter()..expireFirst = 1;
    final store = TokenStore(backend: _RefusingBackend());
    final client = _buildClient(adapter, store);

    await expectLater(
      client.post('/auth/change-password', body: const {'username': 'demo'}),
      throwsA(isA<AuthFailure>()),
    );
    expect(adapter.paths, ['/auth/change-password']);
    expect(adapter.paths, isNot(contains('/auth/refresh')));
  });

  test('session restoration renews an expired access token before reading auth me', () async {
    final adapter = _ScriptedAdapter();
    final store = TokenStore(backend: _RefusingBackend());
    await store.saveTokens(accessToken: 'access-1', refreshToken: 'refresh-1');
    final client = _buildClient(adapter, store);
    var expired = 0;
    client.onSessionExpired = () => expired += 1;

    expect((await client.get('/auth/me'))['ok'], isTrue);
    expect(adapter.paths, ['/auth/me', '/auth/refresh', '/auth/me']);
    expect(await store.readRefreshToken(), 'refresh-2');
    expect(expired, 0);
  });

  test('an expired token is renewed and the request is replayed', () async {
    final adapter = _ScriptedAdapter();
    final store = TokenStore(backend: _RefusingBackend());
    await store.saveTokens(accessToken: 'access-1', refreshToken: 'refresh-1');
    final client = _buildClient(adapter, store);

    final body = await client.get('/anything');

    expect(body['ok'], isTrue);
    expect(adapter.paths, ['/anything', '/auth/refresh', '/anything']);
    // The renewed token is in memory even though the keystore refused it.
    expect(await store.readAccessToken(), 'access-2');
    expect(await store.readRefreshToken(), 'refresh-2');
    expect(store.isSessionVolatile, isTrue);
  });

  test('a multipart upload can be replayed after token renewal', () async {
    final adapter = _ScriptedAdapter();
    final store = TokenStore(backend: _RefusingBackend());
    await store.saveTokens(accessToken:'access-1',refreshToken:'refresh-1');
    final client = _buildClient(adapter,store);
    final form = FormData.fromMap({
      'expectedUserId':'synthetic-user',
      'file':MultipartFile.fromBytes(utf8.encode('synthetic-photo-bytes'),filename:'photo.png'),
    });
    final result = await client.post('/profile/photo',body:form);
    expect(result['ok'],isTrue);
    expect(adapter.paths,['/profile/photo','/auth/refresh','/profile/photo']);
    expect(adapter.requestBodies.length,2);
    expect(adapter.requestBodies[0],adapter.requestBodies[1]);
    expect(utf8.decode(adapter.requestBodies[1]),contains('synthetic-photo-bytes'));
  });

  test('temporary refresh failure preserves tokens and reports a network failure', () async {
    final adapter = _ScriptedAdapter()..unavailableRefresh = true;
    final store = TokenStore(backend: _RefusingBackend());
    await store.saveTokens(accessToken: 'access-1', refreshToken: 'refresh-1');
    final client = _buildClient(adapter, store);
    var expired = 0;
    client.onSessionExpired = () => expired += 1;
    await expectLater(client.get('/auth/me'), throwsA(isA<NetworkFailure>()));
    expect(await store.readRefreshToken(), 'refresh-1');
    expect(await store.readAccessToken(), 'access-1');
    expect(expired, 0);
  });

  test('a refused refresh ends the session once, and only once', () async {
    final adapter = _ScriptedAdapter()..refuseRefresh = true;
    final store = TokenStore(backend: _RefusingBackend());
    await store.saveTokens(accessToken: 'access-1', refreshToken: 'refresh-1');
    final client = _buildClient(adapter, store);
    var expired = 0;
    client.onSessionExpired = () => expired += 1;

    // The request was refused because the session really did end, so the
    // typed failure is SessionExpiredFailure, not a network error.
    await expectLater(
      client.get('/anything'),
      throwsA(isA<SessionExpiredFailure>()),
    );

    expect(expired, 1);
    expect(await store.readAccessToken(), isNull);
    expect(adapter.paths.where((p) => p == '/auth/refresh').length, 1);
  });

  test('two requests that expire together share one refresh', () async {
    final adapter = _ScriptedAdapter()..expireFirst = 2;
    final store = TokenStore(backend: _RefusingBackend());
    await store.saveTokens(accessToken: 'access-1', refreshToken: 'refresh-1');
    final client = _buildClient(adapter, store);

    final bodies = await Future.wait([client.get('/a'), client.get('/b')]);

    expect(bodies.every((body) => body['ok'] == true), isTrue);
    // The rotating refresh token is presented exactly once; a second
    // presentation would look like a stolen token and end the session.
    expect(adapter.paths.where((p) => p == '/auth/refresh').length, 1);
  });

  test('a wrong password on the lock screen is a refusal, not the end of the session', () async {
    // The lock screen checks the password again on a session it already has.
    // A 401 there used to be read as an expired session, which signed the
    // person out and lost the work the lock had promised to keep.
    final adapter = _ReauthRefusedAdapter();
    var expired = 0;
    final client = _buildClient(adapter, TokenStore(backend: _RefusingBackend()));
    client.onSessionExpired = () => expired += 1;

    await expectLater(
      client.post('/auth/verify-password', body: {'password': 'not-the-password'}),
      throwsA(isA<AuthFailure>()),
    );
    expect(expired, 0, reason: 'a wrong password must not end the session');
    expect(adapter.paths, isNot(contains('/auth/refresh')),
        reason: 'the token was never the problem, so there is nothing to renew');
  });
}
