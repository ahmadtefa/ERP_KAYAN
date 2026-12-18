import 'package:erp_kayan/core/backend/local_backend_stub.dart' as stub;
import 'package:flutter_test/flutter_test.dart';

/// The browser build's answer to "start the server for me".
///
/// A page cannot start a process and does not need to: the server that
/// delivered it is already running. What matters is that every entry point the
/// rest of the program calls keeps answering "nothing to do here" instead of
/// pretending a server was started - a page that believed otherwise would open
/// the program against an address that does not exist.
void main() {
  test('asking the page to start a server reports unsupported', () async {
    final status = await stub.LocalBackend.ensureRunning(
      appDisplayName: 'المروه',
    );

    expect(status.isReady, isFalse);
    expect(status.baseUrl, isNull);
    expect(status.problem, isNull);
    expect(status.needsFirstAdministrator, isFalse);
    expect(status.databaseProblem, isFalse);
  });

  test('creating the first administrator on the page reports unsupported',
      () async {
    final status = await stub.LocalBackend.createFirstAdministrator(
      username: 'admin',
      password: 'Admin@12345',
      appDisplayName: 'المروه',
    );

    expect(status.isReady, isFalse);
    expect(status.baseUrl, isNull);
  });

  test('the page has no address of its own to give', () {
    expect(stub.LocalBackend.baseUrl, isEmpty);
    expect(stub.LocalBackend.instance, isNull);
  });

  test('the page does not store a client server address', () async {
    expect(stub.LocalBackend.normalizeServerAddress('127.0.0.1:3000'), isNull);
    expect(await stub.LocalBackend.savedClientServer(), isNull);
    expect(await stub.LocalBackend.saveClientServer('127.0.0.1:3000'), isNull);
    await stub.LocalBackend.clearClientServer();
  });

  test('the page never claims a version is older', () {
    expect(stub.LocalBackend.isOlderVersion('1.0.0', '2.0.0'), isFalse);
    expect(stub.LocalBackend.isOlderVersion('2.0.0', '1.0.0'), isFalse);
  });

  test('a status is ready only when it carries an address', () {
    expect(const stub.LocalBackendStatus.ready('http://127.0.0.1:3000').isReady,
        isTrue);
    expect(const stub.LocalBackendStatus.unsupported().isReady, isFalse);
    expect(const stub.LocalBackendStatus.failed('no server').isReady, isFalse);
    expect(const stub.LocalBackendStatus.needsFirstAdministrator().isReady,
        isFalse);
  });

  test('a failed status carries the sentence and the log it wrote', () {
    const status = stub.LocalBackendStatus.failed(
      'تعذر تشغيل الخادم',
      logPath: '/tmp/server.log',
      databaseProblem: true,
    );

    expect(status.problem, 'تعذر تشغيل الخادم');
    expect(status.logPath, '/tmp/server.log');
    expect(status.databaseProblem, isTrue);
    expect(status.needsFirstAdministrator, isFalse);
  });
}
