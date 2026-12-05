import 'dart:io';

import 'package:decimal/decimal.dart';

import 'package:erp_kayan/pos/pos_models.dart';
import 'package:erp_kayan/pos/sale_queue.dart';
import 'package:flutter_test/flutter_test.dart';

/// The queue is where a shop's takings wait when the network is gone, so the
/// things proven here are the ones that lose money: a sale queued twice, a
/// sale that disappears when the program is closed, and a sale the server
/// answered that the till keeps sending.
void main() {
  late Directory temporary;
  late File file;

  setUp(() async {
    temporary = await Directory.systemTemp.createTemp('kayan-pos-queue');
    file = File('${temporary.path}/pos-queue.json');
  });

  tearDown(() async {
    if (await temporary.exists()) await temporary.delete(recursive: true);
  });

  PosSale sale(String key, {String quantity = '2', String price = '100.00'}) => PosSale(
        clientKey: key,
        receiptNumber: 'R-$key',
        invoiceDate: '2026-12-05',
        soldAt: '2026-12-05T10:00:00.000Z',
        lines: [
          PosLine(itemId: 'item-1', code: 'IT-1', nameAr: 'شاي', quantity: quantity, unitPrice: price),
        ],
      );

  test('a rung sale is pending, and the same key is never queued twice', () async {
    final queue = await SaleQueue.open(file);
    await queue.add(sale('POS-01-000001'));
    await queue.add(sale('POS-01-000001'));
    await queue.add(sale('POS-01-000002'));

    expect(queue.unsentCount, 2);
    expect(queue.pending.map((entry) => entry.clientKey), ['POS-01-000001', 'POS-01-000002']);
  });

  test('the queue survives the program being closed', () async {
    final first = await SaleQueue.open(file);
    await first.add(sale('POS-01-000001'));
    await first.add(sale('POS-01-000002'));

    final second = await SaleQueue.open(file);
    expect(second.unsentCount, 2);
    expect(second.pending.first.clientKey, 'POS-01-000001');
    // Oldest first: the day's figures arrive in the order they were rung.
    expect(second.pending.last.clientKey, 'POS-01-000002');
  });

  test('a synced sale leaves the queue but keeps its invoice number', () async {
    final queue = await SaleQueue.open(file);
    await queue.add(sale('POS-01-000001'));
    await queue.applyResult(const PosSaleResult(
      clientKey: 'POS-01-000001',
      status: 'SYNCED',
      invoiceId: 'inv-1',
      invoiceNumber: 'SI-000041',
    ));

    expect(queue.unsentCount, 0);
    expect(queue.needingAttention, isEmpty);

    // Still on disk, with the number the customer's receipt carries.
    final reopened = await SaleQueue.open(file);
    expect(reopened.unsentCount, 0);
    expect(await file.readAsString(), contains('SI-000041'));
  });

  test('a held sale stops being sent and waits for a person', () async {
    final queue = await SaleQueue.open(file);
    await queue.add(sale('POS-01-000001'));
    await queue.add(sale('POS-01-000002'));
    await queue.applyResult(const PosSaleResult(
      clientKey: 'POS-01-000001',
      status: 'HELD',
      reason: 'PERIOD_CLOSED',
      message: 'الفاتورة محفوظة كمسودة ولم تُرحّل.',
    ));

    // Not resent: it has an answer. It is still the shop's money.
    expect(queue.pending.map((entry) => entry.clientKey), ['POS-01-000002']);
    expect(queue.attentionCount, 1);
    expect(queue.needingAttention.single.reason, 'PERIOD_CLOSED');
    expect(queue.needingAttention.single.message, contains('مسودة'));
  });

  test('a refused sale keeps the reason the till must show', () async {
    final queue = await SaleQueue.open(file);
    await queue.add(sale('POS-01-000003'));
    await queue.applyResult(const PosSaleResult(
      clientKey: 'POS-01-000003',
      status: 'REFUSED',
      reason: 'POS_CLIENT_KEY_REUSED',
      message: 'وصلت بمحتوى مختلف عن المرة السابقة، فلم تُسجَّل.',
    ));

    expect(queue.unsentCount, 0);
    expect(queue.needingAttention.single.reason, 'POS_CLIENT_KEY_REUSED');
  });

  test('an unreadable file is kept aside instead of losing the takings', () async {
    await file.parent.create(recursive: true);
    await file.writeAsString('{ this is not json');

    final queue = await SaleQueue.open(file);
    expect(queue.unsentCount, 0);

    final aside = temporary.listSync().whereType<File>().where((entry) => entry.path.contains('.unreadable-'));
    expect(aside, isNotEmpty);
  });

  test('a total is exact, not a floating point sum', () async {
    final line = PosLine(itemId: 'item-1', code: 'IT-1', nameAr: 'صنف', quantity: '3', unitPrice: '0.10');
    final ticket = PosSale(
      clientKey: 'POS-01-000009',
      receiptNumber: 'R-9',
      invoiceDate: '2026-12-05',
      soldAt: '2026-12-05T10:00:00.000Z',
      lines: [line, line, line],
    );
    // 0.10 * 3 three times is 0.9000000000000001 in binary floating point.
    expect(ticket.total.compareTo(Decimal.parse('0.9')), 0);
  });

  test('a sale whose receipts are not posted yet stays pending and is sent again', () async {
    final queue = await SaleQueue.open(file);
    await queue.add(sale('POS-01-000001'));
    await queue.applyResult(const PosSaleResult(
      clientKey: 'POS-01-000001',
      status: 'SETTLING',
      invoiceId: 'inv-1',
      invoiceNumber: 'SI-000001',
      reason: 'POS_BANK_ACCOUNT_MISSING',
    ));
    expect(queue.unsentCount, 1);
    expect(queue.attentionCount, 0);

    await queue.applyResult(const PosSaleResult(clientKey: 'POS-01-000001', status: 'SYNCED', invoiceId: 'inv-1'));
    expect(queue.unsentCount, 0);
  });

  test('the payment split travels to the server with the sale', () {
    final ticket = PosSale(
      clientKey: 'POS-01-000010',
      receiptNumber: 'R-10',
      invoiceDate: '2026-12-05',
      soldAt: '2026-12-05T10:00:00.000Z',
      cashAmount: '100',
      cardAmount: '187.5',
      lines: [PosLine(itemId: 'item-1', code: 'IT-1', nameAr: 'صنف', quantity: '1', unitPrice: '287.50')],
    );
    final request = ticket.toRequest();
    expect(request['cashAmount'], '100');
    expect(request['cardAmount'], '187.5');
    expect(PosSale.fromJson(ticket.toJson()).cardAmount, '187.5');
  });

  test('a sale made offline keeps the customer phone in the queue and sends it when it syncs', () async {
    final queue = await SaleQueue.open(file);
    await queue.add(PosSale(
      clientKey: 'POS-01-000020',
      receiptNumber: 'R-20',
      invoiceDate: '2026-12-05',
      soldAt: '2026-12-05T08:00:00.000Z',
      customerPhone: '01001234567',
      lines: [PosLine(itemId: 'item-1', code: 'IT-1', nameAr: 'شاي', quantity: '1', unitPrice: '10')],
    ));
    await queue.add(sale('POS-01-000021'));

    // The program is closed and opened again with no network in between.
    final reopened = await SaleQueue.open(file);
    expect(reopened.unsentCount, 2);
    expect(reopened.pending.first.customerPhone, '01001234567');
    expect(reopened.pending.first.toRequest()['customerPhone'], '01001234567');
    expect(reopened.pending.last.customerPhone, isNull);
    expect(reopened.pending.last.toRequest().containsKey('customerPhone'), isFalse);
  });
}
