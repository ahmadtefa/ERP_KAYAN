import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uuid/uuid.dart';

import '../config/app_config.dart';
import '../error/failure.dart';
import '../logging/app_logger.dart';
import '../storage/token_store.dart';

/// Where a retry key lives between attempts.
///
/// A key has to outlive the process: if the app is closed while a save's answer
/// is missing, reopening it and pressing the button again must carry the same
/// key, or the server books a second document. It lives exactly as long as the
/// server honours it, which is 24 hours.
abstract class RetryKeyStore {
  Future<({String path, String key, DateTime at})?> read(String signature);
  Future<void> write(String signature, {required String path, required String key, required DateTime at});
  Future<void> remove(String signature);
  /// Forgets every pending key for a path: once a write to that path has
  /// succeeded, an older unanswered intent is stale, and replaying its stored
  /// answer would tell the user a save happened when it did not.
  Future<void> removePath(String path);
}

/// The real store: one JSON map in the app's preferences.
class PreferencesRetryKeyStore implements RetryKeyStore {
  static const _storeKey = 'retry-keys-v1';
  /// When the platform store is not reachable (a unit test, or a device where
  /// preferences failed to open), the keys live here instead: a lost retry key
  /// would duplicate a document, so the fallback is memory, never nothing.
  static Map<String, dynamic>? _fallback;

  Future<Map<String, dynamic>> _all() async {
    try {
      final preferences = await SharedPreferences.getInstance();
      final raw = preferences.getString(_storeKey);
      if (raw == null || raw.isEmpty) return <String, dynamic>{};
      final decoded = jsonDecode(raw);
      return decoded is Map<String, dynamic> ? decoded : <String, dynamic>{};
    } on Object {
      return Map<String, dynamic>.from(_fallback ?? const {});
    }
  }

  Future<void> _save(Map<String, dynamic> all) async {
    try {
      final preferences = await SharedPreferences.getInstance();
      await preferences.setString(_storeKey, jsonEncode(all));
    } on Object {
      _fallback = Map<String, dynamic>.from(all);
    }
  }

  @override
  Future<({String path, String key, DateTime at})?> read(String signature) async {
    final all = await _all();
    final entry = all[signature];
    if (entry is! Map) return null;
    final path = entry['path'];
    final key = entry['key'];
    final at = DateTime.tryParse('${entry['at'] ?? ''}');
    if (path is! String || key is! String || at == null) return null;
    return (path: path, key: key, at: at);
  }

  @override
  Future<void> write(String signature, {required String path, required String key, required DateTime at}) async {
    final all = await _all();
    all[signature] = {'path': path, 'key': key, 'at': at.toIso8601String()};
    await _save(all);
  }

  @override
  Future<void> remove(String signature) async {
    final all = await _all();
    if (all.remove(signature) == null) return;
    await _save(all);
  }

  @override
  Future<void> removePath(String path) async {
    final all = await _all();
    final before = all.length;
    all.removeWhere((_, entry) => entry is Map && entry['path'] == path);
    if (all.length != before) await _save(all);
  }
}

/// The test store, and the fallback when preferences are unavailable.
class MemoryRetryKeyStore implements RetryKeyStore {
  final Map<String, ({String path, String key, DateTime at})> _entries = {};

  @override
  Future<({String path, String key, DateTime at})?> read(String signature) async => _entries[signature];

  @override
  Future<void> write(String signature, {required String path, required String key, required DateTime at}) async {
    _entries[signature] = (path: path, key: key, at: at);
  }

  @override
  Future<void> remove(String signature) async => _entries.remove(signature);

  @override
  Future<void> removePath(String path) async =>
      _entries.removeWhere((_, entry) => entry.path == path);
}

/// Thin, testable wrapper around [Dio].
///
/// Responsibilities:
///  * attach the bearer token to outgoing requests
///  * renew an expired access token once, with a single refresh for every
///    request that noticed the expiry at the same moment
///  * translate transport errors into typed [Failure]s
///  * never log credentials, tokens or financial payloads
///
/// The refresh token rotates on the server: two refreshes racing each other
/// would make one of them look like a stolen token and end the session. That
/// is why [_refreshSession] shares one in-flight future between every caller.
class ApiClient {
  ApiClient(this._config, this._tokenStore, {Dio? dio, RetryKeyStore? retryKeys})
    : _retryKeys = retryKeys ?? PreferencesRetryKeyStore(),
      _dio =
          dio ??
          Dio(
            BaseOptions(
              baseUrl: _config.apiBaseUrl,
              connectTimeout: _config.connectTimeout,
              receiveTimeout: _config.receiveTimeout,
              contentType: Headers.jsonContentType,
              responseType: ResponseType.json,
              // Anything that is not a success is turned into a typed
              // failure below, so a 400 "not enough stock" can never be
              // mistaken for a successful response.
              validateStatus: (status) => status != null && status < 400,
            ),
          ) {
    _dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) async {
          final token = await _tokenStore.readAccessToken();
          // A request may carry a token of its own: approving a document is
          // done by another person, with their credentials, in one call.
          if (token != null && token.isNotEmpty && options.headers['Authorization'] == null) {
            options.headers['Authorization'] = 'Bearer $token';
          }
          handler.next(options);
        },
        onError: (e, handler) async {
          _log.warning('HTTP error: ${e.type} ${e.response?.statusCode}');

          // One renewal and one replay, never a retry loop. The refresh
          // endpoint itself is excluded, and a request that already played
          // this dance is not played again.
          final options = e.requestOptions;
          // Only the public credential endpoints must skip refresh. /auth/me,
          // logout and download-ticket are protected and need normal renewal;
          // otherwise a restart with an expired access token discards a still
          // valid refresh token and appears to end the session unnecessarily.
          final path = Uri.parse(options.path).path;
          final isPublicAuthRoute = path.endsWith('/auth/login') ||
              path.endsWith('/auth/refresh') ||
              path.endsWith('/auth/change-password');
          final alreadyRetried = options.extra[_retriedKey] == true;
          if (e.response?.statusCode == 401 &&
              !isPublicAuthRoute &&
              !alreadyRetried) {
            final outcome = await _refreshSession();
            final renewed = outcome.accessToken;
            if (renewed != null) {
              try {
                options.headers['Authorization'] = 'Bearer $renewed';
                // Dio finalizes multipart streams on the first attempt. A
                // byte-backed file needs a fresh FormData instance for the
                // authenticated retry; replaying the consumed object fails.
                if (options.data is FormData) {
                  options.data = (options.data as FormData).clone();
                }
                options.extra[_retriedKey] = true;
                handler.resolve(await _dio.fetch<dynamic>(options));
                return;
              } on DioException catch (retryError) {
                handler.next(retryError);
                return;
              }
            }
            // A temporary failure is not evidence that the session expired.
            // Preserve the tokens and report a connection failure, otherwise
            // restoreSession would clear them on the original 401.
            if (!outcome.invalid) {
              handler.next(DioException(
                requestOptions: options,
                type: DioExceptionType.connectionError,
                error: 'Session renewal temporarily unavailable',
              ));
              return;
            }
          }
          handler.next(e);
        },
      ),
    );
    if (_config.enableLogging) {
      _log.info('ApiClient initialised for ${_config.environment.name}');
    }
  }

  final Dio _dio;
  final TokenStore _tokenStore;
  final AppConfig _config;
  static final _log = AppLogger.of('ApiClient');

  static const _retriedKey = 'kayan.authRetried';

  /// One future shared by every request that hit an expired token at the
  /// same time, so the rotating refresh token is presented exactly once.
  Future<_RefreshOutcome>? _refreshInFlight;

  /// Called once when the server definitively ends the session. The app uses
  /// it to put the sign-in screen back instead of leaving a screen full of
  /// failures that look like a broken program.
  void Function()? onSessionExpired;

  Future<_RefreshOutcome> _refreshSession() {
    final pending = _refreshInFlight;
    if (pending != null) return pending;

    final future = _performRefresh();
    _refreshInFlight = future;
    return future.whenComplete(() {
      if (identical(_refreshInFlight, future)) _refreshInFlight = null;
    });
  }

  Future<_RefreshOutcome> _performRefresh() async {
    final refreshToken = await _tokenStore.readRefreshToken();
    if (refreshToken == null || refreshToken.isEmpty) {
      return const _RefreshOutcome.invalid();
    }
    try {
      final response = await _dio.post<dynamic>(
        '/auth/refresh',
        data: {'refreshToken': refreshToken},
        options: Options(extra: const {'kayan.skipAuthRefresh': true}),
      );
      final data = response.data;
      if (data is! Map) return const _RefreshOutcome.unavailable();
      final accessToken = data['accessToken'];
      final rotated = data['refreshToken'];
      if (accessToken is! String || accessToken.isEmpty) {
        return const _RefreshOutcome.unavailable();
      }
      // The server has already issued a fresh, valid session. If the
      // platform refuses to persist it - a browser on plain `http://` does -
      // the token store keeps it in memory, and that must not be reported as
      // a failed renewal, which would send an otherwise working session back
      // to the sign-in screen.
      try {
        await _tokenStore.saveTokens(
          accessToken: accessToken,
          refreshToken: rotated is String && rotated.isNotEmpty
              ? rotated
              : refreshToken,
        );
      } catch (error) {
        _log.warning(
          'The renewed token could not be stored (${error.runtimeType}); '
          'continuing with it in memory',
        );
      }
      _log.info('Access token renewed');
      return _RefreshOutcome.success(accessToken);
    } on DioException catch (e) {
      final status = e.response?.statusCode;
      if (status == 401 || status == 403) {
        // The refresh token itself was refused or revoked. That is final:
        // clear the dead session so the app does not keep replaying it, and
        // let the UI return to sign-in with an explanation.
        await _tokenStore.clear();
        onSessionExpired?.call();
        _log.info('Session ended: the refresh token was refused');
        return const _RefreshOutcome.invalid();
      }
      // Offline or a server error: the session may still be perfectly good.
      _log.warning('Could not renew the access token: ${e.type}');
      return const _RefreshOutcome.unavailable();
    } catch (error) {
      _log.warning('Could not renew the access token (${error.runtimeType})');
      return const _RefreshOutcome.unavailable();
    }
  }

  Dio get raw => _dio;

  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    return _send(() => _dio.get<dynamic>(path, queryParameters: query));
  }

  /// Posts as someone else: the approver of a document signs in with their own
  /// credentials, and this one call carries their token. The signed-in user's
  /// session is untouched.
  Future<Map<String, dynamic>> postAs(
    String path, {
    required String bearer,
    Object? body,
  }) async {
    return _write(
      () => _dio.post<dynamic>(
        path,
        data: body,
        options: Options(headers: {'Authorization': 'Bearer $bearer'}),
      ),
    );
  }

  Future<Map<String, dynamic>> patch(String path, {Object? body}) async {
    return _write(() => _dio.patch<dynamic>(path, data: body));
  }

  Future<Map<String, dynamic>> put(String path, {Object? body}) async {
    return _write(() => _dio.put<dynamic>(path, data: body));
  }

  /// Deletes a record. Used for the few things that really can be removed —
  /// a role that nobody holds, for instance.
  Future<Map<String, dynamic>> delete(String path) async {
    return _write(() => _dio.delete<dynamic>(path));
  }

  Future<Map<String, dynamic>> post(
    String path, {
    Object? body,
    String? idempotencyKey,
  }) async {
    // One key per intent. A save whose answer never arrived (timeout, dropped
    // connection, 5xx) may still have been applied by the server; pressing the
    // button again sends the SAME key, so the server returns the first answer
    // instead of posting a second time. The key is forgotten once the server
    // has answered with a success or a final refusal.
    final exempt = _noIdempotencyPaths.any(path.contains);
    final signature = '$path\n${_bodySignature(body)}';
    var key = idempotencyKey;
    if (key == null && !exempt) {
      final pending = await _retryKeys.read(signature);
      key = pending != null && DateTime.now().difference(pending.at) < _pendingKeyLife
          ? pending.key
          : const Uuid().v4();
      await _retryKeys.write(signature, path: path, key: key, at: DateTime.now());
    }
    try {
      final result = await _write(
        () => _dio.post<dynamic>(
          path,
          data: body,
          options: Options(
            headers: key == null ? null : {'Idempotency-Key': key},
          ),
        ),
      );
      // The answer arrived: this intent is finished, and any older unanswered
      // intent on the same path is stale too - replaying its stored answer
      // would report a save that never happened.
      await _retryKeys.remove(signature);
      await _retryKeys.removePath(path);
      return result;
    } on Failure catch (failure) {
      // Keep the key when the outcome is unknown or the first attempt is still
      // running: no answer (network), a server error, 409 or 429.
      final status = failure is ApiFailure ? failure.statusCode : null;
      final unknown = failure is NetworkFailure ||
          (status != null && (status >= 500 || status == 409 || status == 429));
      if (!unknown) await _retryKeys.remove(signature);
      rethrow;
    }
  }

  static const _noIdempotencyPaths = <String>['/auth/', '/setup', '/backup', '/licen'];
  /// The server honours a key for 24 hours; a key is kept exactly that long,
  /// so a restart between the attempt and the retry cannot lose it.
  static const _pendingKeyLife = Duration(hours: 24);
  final RetryKeyStore _retryKeys;

  static String _bodySignature(Object? body) {
    try {
      return jsonEncode(body);
    } on Object {
      return '${body.runtimeType}';
    }
  }

  // ---- short-lived cache of reference lists ----
  //
  // Only lists that hold names, codes and flags are kept: no money, no quantity, nothing
  // that changes by itself. Every write (including sign-in and sign-out, which are
  // POSTs) empties the whole cache before and after it runs, and an entry lives one
  // minute at most, so a change made by another user shows within a minute.
  static const _referenceListPaths = <String>{
    '/company/branches',
    '/inventory/warehouses',
    '/accounting/chart-of-accounts',
    '/accounting/cost-centers',
  };
  static const _referenceTtl = Duration(seconds: 60);
  final Map<String, ({DateTime at, List<Map<String, dynamic>> rows})> _referenceCache = {};

  /// Empties the reference-list cache. Called by every write; also callable directly.
  void clearReferenceCache() => _referenceCache.clear();

  Future<Map<String, dynamic>> _write(
    Future<Response<dynamic>> Function() request,
  ) async {
    clearReferenceCache();
    try {
      return await _send(request);
    } finally {
      clearReferenceCache();
    }
  }

  /// The row count the server reported with the latest list response of a path
  /// (null when it did not report one). Paged lists use it to know whether more
  /// pages exist.
  int? lastTotalFor(String path) => _lastTotals[path];

  /// Reads a list the screen shows whole. The server answers one default page; when it reports a larger
  /// total the remaining pages are read too (same page size, de-duplicated by id, stops when a page adds
  /// nothing), so nothing past the first page is silently missing.
  Future<List<Map<String, dynamic>>> getListAll(String path, {Map<String, dynamic>? query}) async {
    final first = await getList(path, query: query);
    final total = lastTotalFor(path);
    if (first.isEmpty || total == null || total <= first.length) return first;
    final rows = <Map<String, dynamic>>[...first];
    final known = {for (final r in first) '${r['id']}'};
    final size = first.length;
    for (var page = 2; rows.length < total && page <= 200; page++) {
      final next = await getList(path, query: {...?query, 'page': page, 'pageSize': size});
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
  final Map<String, int> _lastTotals = {};

  /// Reads an endpoint that returns a collection.
  ///
  /// The API answers either with `{ items: [...], total: n }` for paginated
  /// resources or with a bare array for reports, and callers should not have
  /// to care which.
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    final cacheKey = _referenceListPaths.contains(path) ? '$path?${query ?? const {}}' : null;
    if (cacheKey != null) {
      final hit = _referenceCache[cacheKey];
      if (hit != null && DateTime.now().difference(hit.at) < _referenceTtl) {
        return [for (final row in hit.rows) Map<String, dynamic>.from(row)];
      }
    }
    final Response<dynamic> response;
    try {
      response = await _dio.get<dynamic>(path, queryParameters: query);
    } on DioException catch (e) {
      throw _mapDioException(e);
    }
    final data = response.data;
    final raw = data is Map && data['items'] is List
        ? data['items'] as List
        : data is List
        ? data
        : const [];
    final rows = raw
        .whereType<Map>()
        .map((e) => Map<String, dynamic>.from(e))
        .toList(growable: false);
    if (data is Map && data['total'] is num) {
      _lastTotals[path] = (data['total'] as num).toInt();
    } else {
      _lastTotals.remove(path);
    }
    if (cacheKey != null) {
      _referenceCache[cacheKey] = (at: DateTime.now(), rows: rows);
    }
    return [for (final row in rows) Map<String, dynamic>.from(row)];
  }

  /// Reads an endpoint whose body is an object with several fields.
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    final Response<dynamic> response;
    try {
      response = await _dio.get<dynamic>(path, queryParameters: query);
    } on DioException catch (e) {
      throw _mapDioException(e);
    }
    final data = response.data;
    if (data is Map) return Map<String, dynamic>.from(data);
    return <String, dynamic>{};
  }

  Future<Map<String, dynamic>> _send(
    Future<Response<dynamic>> Function() request,
  ) async {
    try {
      final response = await request();
      final data = response.data;
      if (data is Map<String, dynamic>) return data;
      if (data == null) return <String, dynamic>{};
      return <String, dynamic>{'data': data};
    } on DioException catch (e) {
      throw _mapDioException(e);
    } on Failure {
      rethrow;
    } catch (e) {
      throw ServerFailure('خطأ غير متوقع في التطبيق. أعد المحاولة، وإن تكرر أرسل لنا صورة الشاشة.', e);
    }
  }

  Failure _mapDioException(DioException e) {
    switch (e.type) {
      case DioExceptionType.connectionTimeout:
        return const NetworkFailure('تعذّر الاتصال بالخادم.', null, NetworkKind.noAnswer);
      case DioExceptionType.sendTimeout:
      case DioExceptionType.receiveTimeout:
      case DioExceptionType.transformTimeout:
        return const NetworkFailure('تعذّر الاتصال بالخادم.', null, NetworkKind.slowAnswer);
      case DioExceptionType.connectionError:
        final detail = '${e.error ?? e.message ?? ''}'.toLowerCase();
        final kind = detail.contains('refused') || detail.contains('10061') || detail.contains('errno = 111')
            ? NetworkKind.serverOff
            : detail.contains('no route') ||
                  detail.contains('unreachable') ||
                  detail.contains('host lookup') ||
                  detail.contains('nodename') ||
                  detail.contains('10051') ||
                  detail.contains('10065')
            ? NetworkKind.wrongAddress
            : NetworkKind.unknown;
        return NetworkFailure('تعذّر الاتصال بالخادم.', null, kind);
      case DioExceptionType.badCertificate:
        return const NetworkFailure('تعذّر التحقق من شهادة الخادم. تأكد من عنوان البرنامج، أو اطلب من مسؤول النظام ضبط الشهادة.');
      case DioExceptionType.cancel:
        return const NetworkFailure('تم إلغاء الطلب.');
      case DioExceptionType.badResponse:
        final status = e.response?.statusCode ?? 0;
        final message =
            _extractMessage(e.response?.data) ??
            'Request failed with status $status';
        if (status == 401) {
          // Sign-in and refresh themselves answer 401 for a wrong password
          // or a dead refresh token; that is not an expired session.
          final path = e.requestOptions.path;
          // The lock screen proves the password again on a session it already
          // has. A wrong password there is a wrong password, not the end of the
          // session: reading it as an expiry signed the person out and threw
          // away the work the lock had promised to keep. The server names that
          // answer REAUTH_FAILED, which is what separates it from a genuinely
          // expired token.
          if (path.endsWith('/auth/verify-password')) {
            final body = e.response?.data;
            final rawCode = body is Map ? (body['errorCode'] ?? body['code']) : null;
            if (rawCode == 'REAUTH_FAILED') {
              return AuthFailure(message, null, 'REAUTH_FAILED');
            }
          }
          if (path.endsWith('/auth/login') ||
              path.endsWith('/auth/refresh') ||
              path.endsWith('/auth/change-password')) {
            // Password change is intentionally public so it works before
            // sign-in. A wrong username/company/current password therefore
            // means invalid credentials, never an expired session.
            final body = e.response?.data;
            final rawAuthCode = body is Map ? (body['errorCode'] ?? body['code']) : null;
            return AuthFailure(
              message,
              null,
              rawAuthCode is String && RegExp(r'^[A-Z0-9_]{3,64}$').hasMatch(rawAuthCode) ? rawAuthCode : null,
            );
          }
          return SessionExpiredFailure(message);
        }
        final data = e.response?.data;
        final rawCode = data is Map
            ? (data['errorCode'] ?? data['code'])
            : null;
        final code =
            rawCode is String && RegExp(r'^[A-Z0-9_]{3,64}$').hasMatch(rawCode)
            ? rawCode
            : null;
        final rawFields = data is Map
            ? (data['fieldErrors'] ?? data['errors'])
            : null;
        final fieldErrors = <String, String>{};
        if (rawFields is Map) {
          rawFields.forEach((key, value) {
            if (key is String &&
                key.length <= 100 &&
                value is String &&
                value.length <= 300) {
              fieldErrors[key] = value;
            }
          });
        } else if (rawFields is List) {
          for (final item in rawFields) {
            if (item is Map &&
                item['field'] is String &&
                item['message'] is String) {
              final key = item['field'] as String;
              final value = item['message'] as String;
              if (key.length <= 100 && value.length <= 300) {
                fieldErrors[key] = value;
              }
            }
          }
        }
        final params = <String, String>{};
        final rawParams = data is Map ? data['params'] : null;
        if (rawParams is Map) {
          rawParams.forEach((key, value) {
            if (params.length < 8 &&
                key is String &&
                RegExp(r'^[a-z][A-Za-z0-9]{0,19}$').hasMatch(key) &&
                (value is String || value is num)) {
              final text = value.toString().trim();
              if (text.isNotEmpty && text.length <= 80) params[key] = text;
            }
          });
        }
        if (status == 403 && code != 'LICENSE_STATE_ID_MISMATCH') {
          return PermissionFailure(message, null, code, params);
        }
        return ApiFailure(
          message,
          statusCode: status,
          code: status == 429 ? 'RATE_LIMITED' : code,
          fieldErrors: fieldErrors,
          params: params,
          creditSummary: CreditSummary.fromProblem(data is Map ? data['creditSummary'] : null, code),
          userAction: data is Map && data['userAction'] is String
              ? data['userAction'] as String
              : null,
          errorField: data is Map && data['errorField'] is String && RegExp(r'^[A-Za-z][A-Za-z0-9.]{0,39}$').hasMatch(data['errorField'] as String)
              ? data['errorField'] as String
              : null,
          requestId: data is Map && data['requestId'] is String
              ? data['requestId'] as String
              : null,
        );
      case DioExceptionType.unknown:
        return const NetworkFailure();
    }
  }

  String? _extractMessage(Object? data) {
    if (data is Map) {
      for (final key in const ['message', 'detail', 'error']) {
        final value = data[key];
        if (value is String && value.trim().isNotEmpty) return value;
      }
    }
    return null;
  }
}

/// What one attempt to renew the access token produced.
///
/// `invalid` is the only outcome that ends the session: the server rejected
/// the refresh token itself. `unavailable` means the server could not be
/// reached, and signing the person out for a dropped connection would be
/// both wrong and infuriating.
class _RefreshOutcome {
  const _RefreshOutcome.success(this.accessToken) : invalid = false;
  const _RefreshOutcome.invalid() : accessToken = null, invalid = true;
  const _RefreshOutcome.unavailable() : accessToken = null, invalid = false;

  final String? accessToken;
  final bool invalid;
}
