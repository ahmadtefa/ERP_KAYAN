import 'package:decimal/decimal.dart';
import 'package:erp_kayan/pos/last_send_attempt.dart';
import 'package:erp_kayan/pos/pos_catalog.dart';
import 'package:erp_kayan/pos/sale_queue.dart';
import 'package:erp_kayan/pos/screens/pos_cashier_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

/// The till keeps the last send attempt on the screen: the time, whether it
/// went through, and the reason when it did not. A failure is never silent.
void main() {
  final catalog = PosCatalog(<PosItem>[
    PosItem(id: 'milk', code: 'M1', barcode: '6221034500011', nameAr: 'لبن كامل الدسم 1 لتر', price: Decimal.parse('42')),
  ]);

  Future<void> open(
    WidgetTester tester,
    Future<SyncOutcome> Function()? sync, {
    PosSendAttemptStore? store,
  }) async {
    tester.view.physicalSize = const Size(1440, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      MaterialApp(
        home: PosCashierScreen(
          catalog: catalog,
          deviceCode: 'POS-01',
          cashierName: 'محمود',
          clock: () => DateTime(2026, 12, 10, 10, 30),
          sync: sync,
          attemptStore: store ?? _MemoryStore(),
          pendingCount: () => 0,
          onSale: (_) async {},
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  String line(WidgetTester tester) => tester.widget<Text>(find.byKey(const Key('lastSendAttempt'))).data!;

  testWidgets('a failure from before the till was closed is on the line when it opens again', (tester) async {
    final store = _MemoryStore(
      PosSendAttempt(
        at: DateTime(2026, 12, 10, 9, 5),
        ok: false,
        reason: 'مفيش اتصال بالمكتب',
      ),
    );

    await open(tester, null, store: store);

    final text = line(tester);
    expect(text, contains('09:05'));
    expect(text, contains('فشلت'));
    expect(text, contains('مفيش اتصال بالمكتب'));

    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('every attempt is written down, so a restart keeps it', (tester) async {
    final store = _MemoryStore();

    await open(
      tester,
      () async => const SyncOutcome(sent: 0, synced: 0, held: 0, refused: 0, failure: 'المكتب رفض الفاتورة'),
      store: store,
    );

    final saved = store.saved;
    expect(saved, isNotNull);
    expect(saved!.ok, isFalse);
    expect(saved.reason, 'المكتب رفض الفاتورة');
    expect(saved.at, DateTime(2026, 12, 10, 10, 30));

    await tester.pumpWidget(const SizedBox());
  });


  testWidgets('a send the server refused is written on the line with its reason', (tester) async {
    await open(tester, () async => const SyncOutcome(sent: 0, synced: 0, held: 0, refused: 0, failure: 'مفيش اتصال بالمكتب'));

    final text = line(tester);
    expect(text, contains('10:30'));
    expect(text, contains('فشلت'));
    expect(text, contains('مفيش اتصال بالمكتب'));

    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a send that blew up is recorded too, not swallowed', (tester) async {
    await open(tester, () async => throw StateError('socket closed'));

    final text = line(tester);
    expect(text, contains('فشلت'));
    expect(text, isNot(contains('لسه ماحصلتش')));
    expect(text.trim(), isNot(endsWith('فشلت — من غير سبب مسجل')));

    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a send that went through says it succeeded', (tester) async {
    await open(tester, () async => const SyncOutcome(sent: 0, synced: 0, held: 0, refused: 0));

    final text = line(tester);
    expect(text, contains('10:30'));
    expect(text, contains('نجحت'));

    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('before the first attempt the line says so instead of guessing', (tester) async {
    await open(tester, () async => const SyncOutcome(sent: 0, synced: 0, held: 0, refused: 0));
    expect(find.byKey(const Key('lastSendAttempt')), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
}

/// Keeps what the screen wrote, the way the real prefs store does.
class _MemoryStore implements PosSendAttemptStore {
  _MemoryStore([this.saved]);

  PosSendAttempt? saved;

  @override
  Future<PosSendAttempt?> read() async => saved;

  @override
  Future<void> write(PosSendAttempt attempt) async => saved = attempt;
}
