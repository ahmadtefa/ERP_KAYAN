import 'dart:convert';

import '../core/network/api_client.dart';
import 'pos_models.dart';
import 'sale_queue.dart';

/// The till talking to the server.
///
/// It does one thing: hand the queued sales over and record the answer for
/// each one. Everything about *when* to call it - on a timer, after a sale,
/// when the connection comes back - belongs to the screen, not here.
///
/// A request that fails is not a refused sale. The sales stay queued, the
/// failure is reported, and the next attempt sends them again with the same
/// keys, which is what makes a lost answer harmless.
class PosClient {
  PosClient({required this.api, required this.deviceCode, this.batchSize = 50});

  /// The connection the till sends its sales through.
  final ApiClient api;

  /// The till's own code, part of every batch key so two machines can never
  /// produce the same one.
  final String deviceCode;

  /// How many sales one request carries. The server accepts 200; fifty keeps
  /// a slow link from holding a whole day's takings in one doomed request.
  final int batchSize;

  /// Sends the queued sales, oldest first, and returns what happened.
  ///
  /// [queue] is updated in place: a synced sale stops being pending, a held or
  /// refused one keeps its reason.
  Future<SyncOutcome> sendPending(SaleQueue queue) async {
    final pending = queue.pending;
    if (pending.isEmpty) return const SyncOutcome(sent: 0, synced: 0, held: 0, refused: 0);

    final batch = pending.take(batchSize).toList(growable: false);
    final batchKey = _batchKey(batch);

    Map<String, dynamic> answer;
    try {
      answer = await api.post('/pos/sales', body: {
        'batchKey': batchKey,
        'sales': batch.map((sale) => sale.toRequest()).toList(growable: false),
      });
    } on Object catch (error) {
      // Nothing was refused: the sales are still ours to send.
      return SyncOutcome(sent: 0, synced: 0, held: 0, refused: 0, failure: _describe(error));
    }

    var synced = 0;
    var held = 0;
    var refused = 0;
    final results = (answer['sales'] as List<dynamic>?) ?? const <dynamic>[];
    for (final raw in results) {
      final result = PosSaleResult.fromJson(raw as Map<String, dynamic>);
      await queue.applyResult(result);
      if (result.status == 'SYNCED') {
        synced++;
      } else if (result.status == 'HELD') {
        held++;
      } else if (result.status == 'REFUSED') {
        refused++;
      }
    }
    return SyncOutcome(sent: batch.length, synced: synced, held: held, refused: refused);
  }

  /// What the till needs to sell with no network: the catalogue, its shelf,
  /// its cash box and the rules. [since] asks only for what changed.
  Future<Map<String, dynamic>> bootstrap({DateTime? since}) async {
    final query = <String, dynamic>{
      if (since != null) 'since': since.toUtc().toIso8601String(),
    };
    return api.get('/pos/bootstrap', query: query.isEmpty ? null : query);
  }

  /// What changed at the office since [sinceRev], the revision this machine
  /// holds. No revision (a till that has never pulled) asks for everything.
  Future<Map<String, dynamic>> changes({String? sinceRev}) async {
    final query = <String, dynamic>{
      if (sinceRev != null && sinceRev.isNotEmpty) 'since': sinceRev,
    };
    return api.get('/pos/changes', query: query.isEmpty ? null : query);
  }

  /// Asks the server what became of sales the till is unsure about.
  Future<List<PosSaleResult>> status(List<String> clientKeys) async {
    if (clientKeys.isEmpty) return const <PosSaleResult>[];
    final answer = await api.get('/pos/sales/status', query: {'keys': clientKeys.join(',')});
    final results = (answer['sales'] as List<dynamic>?) ?? const <dynamic>[];
    return results
        .map((raw) => PosSaleResult.fromJson(raw as Map<String, dynamic>))
        .toList(growable: false);
  }

  /// A key that is the same for the same set of sales, so a request replayed
  /// after a timeout is recognised instead of counted as a new batch.
  String _batchKey(List<PosSale> batch) =>
      'POS-$deviceCode-${batch.first.clientKey}-${batch.length}-${_fingerprint(batch)}';

  String _fingerprint(List<PosSale> batch) {
    final joined = batch.map((sale) => '${sale.clientKey}:${sale.total}').join('|');
    var hash = 0;
    for (final unit in utf8.encode(joined)) {
      hash = (hash * 31 + unit) & 0x7fffffff;
    }
    return hash.toRadixString(16);
  }

  String _describe(Object error) {
    final text = error.toString();
    return text.length > 300 ? text.substring(0, 300) : text;
  }
}
