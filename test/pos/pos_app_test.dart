import 'dart:io';

import 'package:erp_kayan/pos/app/pos_app.dart';
import 'package:erp_kayan/pos/app/pos_storage.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('server address', () {
    test('adds http and the API path when only a host is typed', () {
      expect(normalizeServerUrl('192.168.1.20:3000'), 'http://192.168.1.20:3000/api/v1');
      expect(normalizeServerUrl(' kayan.local/ '), 'http://kayan.local/api/v1');
    });

    test('keeps an address that already has a path', () {
      expect(normalizeServerUrl('https://erp.example.com/api/v1/'), 'https://erp.example.com/api/v1');
    });

    test('an empty or unreadable address is refused', () {
      expect(normalizeServerUrl('   '), '');
      expect(normalizeServerUrl('http://'), '');
    });
  });

  group('till storage', () {
    late Directory dir;
    setUp(() => dir = Directory.systemTemp.createTempSync('pos-storage'));
    tearDown(() => dir.deleteSync(recursive: true));

    test('settings survive a restart and unpairing keeps the sale queue', () async {
      final storage = PosStorage(dir);
      expect(await storage.readSettings(), isNull);
      await storage.writeSettings(const PosSettings(
        serverUrl: 'http://x/api/v1',
        deviceCode: 'POS-01',
        username: 'pos-pos-01',
      ));
      await storage.queueFile.writeAsString('{"sales":[]}');

      final again = await PosStorage(dir).readSettings();
      expect(again?.deviceCode, 'POS-01');
      expect(again?.username, 'pos-pos-01');

      await storage.clearSettings();
      expect(await storage.readSettings(), isNull);
      expect(await storage.queueFile.exists(), isTrue);
    });

    test('the catalogue copy is kept for a start with no network', () async {
      final storage = PosStorage(dir);
      expect(await storage.readCatalogue(), isNull);
      await storage.writeCatalogue({'items': <dynamic>[]});
      expect((await storage.readCatalogue())?['items'], isEmpty);
    });
  });

  group('screens', () {
    Future<void> show(WidgetTester tester, Widget home) async {
      await tester.pumpWidget(MaterialApp(home: home));
      await tester.pump();
    }

    testWidgets('the setup screen asks for all three values before it calls anything', (tester) async {
      var paired = false;
      await show(tester, PosSetupScreen(storage: PosStorage(Directory.systemTemp), onPaired: () => paired = true));
      await tester.tap(find.byKey(const Key('setupPair')));
      await tester.pump();
      expect(find.byKey(const Key('setupError')), findsOneWidget);
      expect(paired, isFalse);
    });

    testWidgets('a till that cannot start says why and offers to pair again', (tester) async {
      var unpaired = false;
      await show(
        tester,
        PosSellingGate(
          settings: const PosSettings(serverUrl: 'http://x/api/v1', deviceCode: 'POS-01', username: 'u'),
          storage: PosStorage(Directory.systemTemp),
          onUnpair: () async => unpaired = true,
          openSession: () async => throw const FormatException('boom'),
        ),
      );
      await tester.pump();
      expect(find.byKey(const Key('gateError')), findsOneWidget);
      await tester.tap(find.byKey(const Key('gateUnpair')));
      await tester.pump();
      expect(unpaired, isTrue);
    });
  });
}
