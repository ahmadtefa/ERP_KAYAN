import 'package:flutter_test/flutter_test.dart';
import 'package:erp_kayan/core/backend/local_backend.dart';

void main() {
  versionTests();
  group('client mode server address', () {
    test('adds http and the default port', () {
      expect(LocalBackend.normalizeServerAddress('192.168.1.20'), 'http://192.168.1.20:3000');
    });
    test('keeps a typed port and scheme', () {
      expect(LocalBackend.normalizeServerAddress(' 192.168.1.20:3100 '), 'http://192.168.1.20:3100');
      expect(LocalBackend.normalizeServerAddress('https://erp.example.com:8443'), 'https://erp.example.com:8443');
    });
    test('an https address without a port stays on the ordinary HTTPS port', () {
      // A relay or a reverse proxy answers on 443; appending 3000 sent the
      // client to a closed port and blamed the network.
      expect(LocalBackend.normalizeServerAddress('https://erp.example.com'), 'https://erp.example.com');
      expect(LocalBackend.normalizeServerAddress(' https://acme.relay.example.com '), 'https://acme.relay.example.com');
      expect(LocalBackend.normalizeServerAddress('https://erp.example.com:443'), 'https://erp.example.com:443');
    });
    test('refuses what cannot be an address', () {
      expect(LocalBackend.normalizeServerAddress(''), isNull);
      expect(LocalBackend.normalizeServerAddress('two words'), isNull);
      expect(LocalBackend.normalizeServerAddress('ftp://host'), isNull);
      expect(LocalBackend.normalizeServerAddress('host:99999'), isNull);
      expect(LocalBackend.normalizeServerAddress('http://host/api/v1'), isNull);
    });
  });
}

void versionTests() {
  test('older client version is detected', () {
    expect(LocalBackend.isOlderVersion('0.2.0', '0.3.0'), isTrue);
    expect(LocalBackend.isOlderVersion('0.2.0+1', '0.2.0'), isFalse);
    expect(LocalBackend.isOlderVersion('1.0', '0.9.9'), isFalse);
    expect(LocalBackend.isOlderVersion('0.2', '0.2.1'), isTrue);
  });
}
