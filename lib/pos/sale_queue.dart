import 'dart:convert';
import 'dart:io';

import 'pos_models.dart';

/// The sales the till has rung and the server has not accepted yet.
///
/// It lives in a file, not in memory: a till is switched off at the end of the
/// day, and a sale that existed only in RAM would be a sale the shop cannot
/// prove. Every write replaces the file atomically, so a power cut leaves the
/// previous state rather than half of a new one.
///
/// Order matters: sales are sent oldest first, so the day's figures arrive in
/// the order they were rung even after a long disconnection.
class SaleQueue {
  SaleQueue._(this._file, this._entries);

  /// Opens the queue at [file], creating an empty one when the file is absent
  /// or unreadable. A corrupt file is kept beside the new one rather than
  /// deleted: it is the only copy of somebody's takings.
  static Future<SaleQueue> open(File file) async {
    var entries = <PosQueueEntry>[];
    if (await file.exists()) {
      try {
        final decoded = jsonDecode(await file.readAsString());
        final raw = (decoded as Map<String, dynamic>)['sales'] as List<dynamic>? ?? const <dynamic>[];
        entries = raw
            .map((entry) => PosQueueEntry.fromJson(entry as Map<String, dynamic>))
            .toList();
      } on Object {
        // The file is the only copy of somebody's takings. If it cannot be set
        // aside, the till refuses to start rather than write over it.
        final aside = File('${file.path}.unreadable-${DateTime.now().millisecondsSinceEpoch}');
        try {
          await file.copy(aside.path);
        } on Object catch (error) {
          throw StateError(
            'ملف طابور البيع تالف وتعذّر نسخه جانبًا، فلن يُكتب فوقه. / '
            'The sale queue file is unreadable and could not be copied aside, so it will not be overwritten: $error',
          );
        }
        entries = <PosQueueEntry>[];
      }
    }
    final queue = SaleQueue._(file, entries);
    await queue._save();
    return queue;
  }

  final File _file;
  final List<PosQueueEntry> _entries;

  /// One writer at a time. Two sales rung in the same instant - a scanner and a
  /// button - must not each read the list, add their own line and write it
  /// back, because the second write would erase the first sale.
  Future<void> _tail = Future<void>.value();
  int _writes = 0;

  Future<T> _serialized<T>(Future<T> Function() action) {
    final result = _tail.then((_) => action());
    _tail = result.then((_) {}, onError: (Object _) {});
    return result;
  }

  /// Sales the server has never answered for, oldest first.
  ///
  /// A sale the server held or refused is deliberately not here: it has an
  /// answer, and sending it again would only repeat it. It waits for a person
  /// instead, in [needingAttention].
  List<PosSale> get pending => _entries
      .where((entry) => entry.status == 'PENDING')
      .map((entry) => entry.sale)
      .toList(growable: false);

  /// Sales the server refused, or is holding for a person. They stay until
  /// someone deals with them: dropping them would hide money.
  List<PosQueueEntry> get needingAttention =>
      _entries.where((entry) => entry.needsPerson).toList(growable: false);

  /// How many sales the server has not answered for. This is the number the
  /// connection bar shows.
  int get unsentCount => pending.length;

  /// Every sale the file remembers, sent or not. The till numbers its next
  /// receipt from this, so numbers keep rising across restarts.
  int get totalCount => _entries.length;

  /// How many sales are waiting for a person to decide.
  int get attentionCount => needingAttention.length;

  /// Adds a rung sale. A key that is already queued is not queued twice.
  Future<void> add(PosSale sale) => _serialized(() async {
        if (_entries.any((entry) => entry.sale.clientKey == sale.clientKey)) return;
        _entries.add(PosQueueEntry(sale: sale));
        await _save();
      });

  /// Records what the server answered for one sale.
  ///
  /// A synced sale keeps its place in the file with its invoice number, so the
  /// till can answer "where is receipt 41?" a week later; it is simply no
  /// longer pending.
  Future<void> applyResult(PosSaleResult result) => _serialized(() async {
        final index = _entries.indexWhere((entry) => entry.sale.clientKey == result.clientKey);
        if (index < 0) return;
        _entries[index] = _entries[index].withResult(result);
        await _save();
      });

  /// Forgets settled sales older than [before]. Called once a day, never in
  /// the middle of a shift.
  Future<void> prune({required DateTime before}) => _serialized(() async {
        _entries.removeWhere((entry) => entry.settled && entry.settledAt != null && entry.settledAt!.isBefore(before));
        await _save();
      });

  Future<void> _save() async {
    final parent = _file.parent;
    if (!await parent.exists()) await parent.create(recursive: true);
    final body = jsonEncode({
      'version': 1,
      'sales': _entries.map((entry) => entry.toJson()).toList(growable: false),
    });
    // A name nobody else can pick: two writers, or two instances of the till,
    // must never share a temporary file and rename half of each other's work.
    _writes++;
    final temporary = File('${_file.path}.tmp-$pid-$_writes-${DateTime.now().microsecondsSinceEpoch}');
    await temporary.writeAsString(body, flush: true);
    await temporary.rename(_file.path);
  }
}

/// One queued sale and what became of it.
class PosQueueEntry {
  PosQueueEntry({
    required this.sale,
    this.status = 'PENDING',
    this.invoiceId,
    this.invoiceNumber,
    this.reason,
    this.message,
    this.settledAt,
  });

  factory PosQueueEntry.fromJson(Map<String, dynamic> json) => PosQueueEntry(
        sale: PosSale.fromJson(json['sale'] as Map<String, dynamic>),
        status: '${json['status'] ?? 'PENDING'}',
        invoiceId: json['invoiceId'] as String?,
        invoiceNumber: json['invoiceNumber'] as String?,
        reason: json['reason'] as String?,
        message: json['message'] as String?,
        settledAt: DateTime.tryParse('${json['settledAt'] ?? ''}'),
      );

  final PosSale sale;
  final String status;
  final String? invoiceId;
  final String? invoiceNumber;
  final String? reason;
  final String? message;
  final DateTime? settledAt;

  bool get settled => status == 'SYNCED';
  bool get needsPerson => status == 'HELD' || status == 'REFUSED';

  /// SETTLING means the invoice is booked but its receipts are not posted yet:
  /// the sale stays pending and is sent again, with the reason kept for the
  /// screen. Every other answer is final.
  PosQueueEntry withResult(PosSaleResult result) => PosQueueEntry(
        sale: sale,
        status: result.status == 'SETTLING' ? 'PENDING' : result.status,
        invoiceId: result.invoiceId,
        invoiceNumber: result.invoiceNumber,
        reason: result.reason,
        message: result.message,
        settledAt: result.isSettled ? DateTime.now() : null,
      );

  Map<String, dynamic> toJson() => {
        'sale': sale.toJson(),
        'status': status,
        if (invoiceId != null) 'invoiceId': invoiceId,
        if (invoiceNumber != null) 'invoiceNumber': invoiceNumber,
        if (reason != null) 'reason': reason,
        if (message != null) 'message': message,
        if (settledAt != null) 'settledAt': settledAt!.toIso8601String(),
      };
}

/// What one sync attempt did.
class SyncOutcome {
  const SyncOutcome({
    required this.sent,
    required this.synced,
    required this.held,
    required this.refused,
    this.failure,
  });

  const SyncOutcome.offline()
      : sent = 0,
        synced = 0,
        held = 0,
        refused = 0,
        failure = null;

  final int sent;
  final int synced;
  final int held;
  final int refused;

  /// Set when the request itself failed: the sales are still queued and will
  /// be sent again. A failed request is not a refused sale.
  final String? failure;

  bool get anything => synced + held + refused > 0;
}
