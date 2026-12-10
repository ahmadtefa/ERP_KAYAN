import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_kayan/core/storage/token_store.dart';
import 'package:erp_kayan/pos/app/pos_app.dart';
import 'package:erp_kayan/pos/app/pos_session.dart';
import 'package:erp_kayan/pos/app/pos_storage.dart';
import 'package:erp_kayan/pos/screens/pos_cashier_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _NoKeystore implements SecureTokenBackend {
  @override
  Future<void> write(String key, String value) async {}
  @override
  Future<String?> read(String key) async => null;
  @override
  Future<void> delete(String key) async {}
}

/// The office, as the till sees it: it answers /pos/bootstrap and /pos/changes
/// from whatever price the manager has set at the desk right now.
class _Office implements HttpClientAdapter {
  String price = '42';
  int rev = 1;
  int changesAsked = 0;

  ResponseBody _json(Object body) => ResponseBody.fromString(
        jsonEncode(body),
        200,
        headers: {
          Headers.contentTypeHeader: ['application/json'],
        },
      );

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    if (options.path.endsWith('/pos/bootstrap')) {
      return _json({
        'rev': '1',
        'items': [
          {'id': 'milk', 'code': 'M1', 'barcode': '6221034500011', 'nameAr': 'لبن', 'salePrice': '42', 'isActive': true},
        ],
        'stock': <dynamic>[],
        'customers': <dynamic>[],
      });
    }
    if (options.path.endsWith('/pos/changes')) {
      changesAsked += 1;
      if (rev == 1) return _json({'unchanged': true, 'rev': '1'});
      return _json({
        'rev': '$rev',
        'items': [
          {'id': 'milk', 'code': 'M1', 'barcode': '6221034500011', 'nameAr': 'لبن', 'salePrice': price, 'isActive': true},
        ],
      });
    }
    return _json(<String, dynamic>{});
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('a price changed at the office is on the till within ten seconds', (tester) async {
    SharedPreferences.setMockInitialValues({});
    tester.view.physicalSize = const Size(1440, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final dir = Directory.systemTemp.createTempSync('pos-ten');
    addTearDown(() => dir.deleteSync(recursive: true));
    final office = _Office();
    final dio = Dio(BaseOptions(baseUrl: 'http://office.test/api/v1', validateStatus: (s) => s != null && s < 400))
      ..httpClientAdapter = office;
    const settings = PosSettings(serverUrl: 'http://office.test/api/v1', deviceCode: 'POS-01', username: 'u');
    final storage = PosStorage(dir);

    String? shownPrice() {
      final screens = find.byType(PosCashierScreen).evaluate();
      if (screens.isEmpty) return null;
      return tester.widget<PosCashierScreen>(find.byType(PosCashierScreen)).catalog.exact('M1')?.price.toString();
    }

    // Real clock on purpose: the till's own ten second timer runs, the file
    // work is real, and the stopwatch below is wall time.
    await tester.runAsync(() async {
      await tester.pumpWidget(MaterialApp(
        home: PosSellingGate(
          settings: settings,
          storage: storage,
          onUnpair: () async {},
          openSession: () => PosSession.open(settings, storage, tokens: TokenStore(backend: _NoKeystore()), dio: dio),
        ),
      ));
      for (var i = 0; i < 100 && shownPrice() == null; i += 1) {
        await Future<void>.delayed(const Duration(milliseconds: 50));
        await tester.pump();
      }
      expect(shownPrice(), '42');

      // The till also syncs once when it opens. Let that finish, so the next ask is the timer's.
      for (var i = 0; i < 100 && office.changesAsked < 1; i += 1) {
        await Future<void>.delayed(const Duration(milliseconds: 50));
        await tester.pump();
      }
      await Future<void>.delayed(const Duration(milliseconds: 300));
      await tester.pump();
      final askedAtOpen = office.changesAsked;

      // The manager changes the price at the desk. The stopwatch starts here.
      office.price = '45';
      office.rev = 2;
      final watch = Stopwatch()..start();
      while (shownPrice() != '45' && watch.elapsed < const Duration(seconds: 14)) {
        await Future<void>.delayed(const Duration(milliseconds: 50));
        await tester.pump();
      }
      watch.stop();
      // ignore: avoid_print
      print('TEN_SECONDS_RESULT: price 42 -> 45 reached the till after ${(watch.elapsedMilliseconds / 1000).toStringAsFixed(2)} s (real clock, asks at open: $askedAtOpen, asks now: ${office.changesAsked})');
      expect(office.changesAsked, greaterThan(askedAtOpen));
      expect(shownPrice(), '45');
      expect(watch.elapsed, lessThanOrEqualTo(const Duration(seconds: 10, milliseconds: 500)));

      // Close the till so its timer stops.
      await tester.pumpWidget(const SizedBox());
    });
  });
}
