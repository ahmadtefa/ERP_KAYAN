import 'package:erp_kayan/core/logging/redact.dart';
import 'package:flutter_test/flutter_test.dart';

/// A token or a password must never reach the log, however it arrived: a map
/// body, a JSON-looking string, a bearer header, or an exception whose text
/// carries the request that failed.
void main() {
  test('a request body loses its tokens and passwords', () {
    final line = redactForLog(<String, dynamic>{
      'refreshToken': 'rt-8f1c9d2e7a6b5c4d',
      'accessToken': 'at-1111222233334444',
      'password': 'hunter2',
      'username': 'operator',
    });

    expect(line, isNot(contains('rt-8f1c9d2e7a6b5c4d')));
    expect(line, isNot(contains('at-1111222233334444')));
    expect(line, isNot(contains('hunter2')));
    expect(line, contains('operator'));
    expect(line, contains('***'));
  });

  test('a JSON-looking string loses its credentials', () {
    final line = redactForLog(
      'DioException: {"accessToken":"at-999","password":"s3cr3t","item":"SCN-1"}',
    );

    expect(line, isNot(contains('at-999')));
    expect(line, isNot(contains('s3cr3t')));
    expect(line, contains('SCN-1'));
  });

  test('a bearer header is masked', () {
    final line = redactForLog('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig');
    expect(line, isNot(contains('eyJhbGciOiJIUzI1NiJ9')));
    expect(line, contains('Bearer ***'));
  });

  test('a long body is cut short', () {
    final line = redactForLog({'detail': 'x' * 2000}, maxLength: 100);
    expect(line.length, lessThanOrEqualTo(101));
  });

  test('a plain sentence is kept as it is', () {
    expect(redactForLog('the server refused the write'), 'the server refused the write');
  });

  test('a list of errors is redacted item by item', () {
    final line = redactForLog(<Object?>[
      {'token': 't-1'},
      'password=hunter2',
    ]);
    expect(line, isNot(contains('t-1')));
    expect(line, isNot(contains('hunter2')));
  });
}
