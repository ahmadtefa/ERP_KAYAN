import 'dart:async';

import 'package:decimal/decimal.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../app/theme/design_tokens.dart';
import '../../shared/widgets/table_stripes.dart';
import '../pos_cart.dart';
import '../pos_catalog.dart';
import '../company_stores.dart';
import '../last_send_attempt.dart';
import '../pos_format.dart';
import '../app/pos_app.dart' show describePosError;
import '../pos_models.dart';
import '../sale_queue.dart';
import 'pos_pay_dialog.dart';

/// The colours of the Almarwa Lite till, which this screen follows.
class PosColors {
  const PosColors._();

  static const Color navy = Color(0xFF203B60);
  static const Color navyDeep = Color(0xFF182D4B);
  static const Color primary = Color(0xFF1D5CD6);
  static const Color soft = Color(0xFFE9F0FD);
  static const Color background = Color(0xFFF4F4F5);
  static const Color money = Color(0xFF1B7F3B);
  static const Color mute = Color(0xFF6B7280);
}

/// The till's palette: Lite's blue and green in the day, the program's dark
/// pair at night. The striped rows, the selected row and the dark colours are
/// the same tokens every other screen uses, so the till cannot drift.
ColorScheme posScheme({bool dark = false}) {
  if (!dark) {
    return ColorScheme.fromSeed(seedColor: PosColors.primary).copyWith(
      primary: PosColors.primary,
      onPrimary: Colors.white,
      primaryContainer: PosColors.soft,
      onPrimaryContainer: PosColors.navy,
      surface: Colors.white,
      surfaceContainerLowest: PosColors.background,
    );
  }
  return ColorScheme.fromSeed(
    seedColor: PosColors.primary,
    brightness: Brightness.dark,
  ).copyWith(
    primary: PosColors.primary,
    onPrimary: Colors.white,
    primaryContainer: AppColors.darkSurfaceAlt,
    onPrimaryContainer: AppColors.darkText,
    surface: AppColors.darkSurface,
    surfaceContainerLowest: AppColors.darkBackground,
  );
}

/// The theme the till uses: Lite's blue and green, the bundled Arabic font.
ThemeData posTheme({bool dark = false}) => ThemeData(
  useMaterial3: true,
  colorScheme: posScheme(dark: dark),
  fontFamily: 'IBMPlexSansArabic',
  scaffoldBackgroundColor: dark ? AppColors.darkBackground : PosColors.background,
);

/// The sales screen of the cashier till.
///
/// It follows the Almarwa Lite sales screen: scan field on top, item table,
/// a column with the big total and the green pay button, a payment window
/// with a typed cash field. It takes everything it needs as arguments, so it
/// runs the same against the real server and in a test.
class PosCashierScreen extends StatefulWidget {
  const PosCashierScreen({
    super.key,
    required this.catalog,
    required this.deviceCode,
    required this.cashierName,
    required this.onSale,
    required this.pendingCount,
    this.sync,
    this.syncEvery = const Duration(seconds: 30),
    this.startSequence = 1,
    this.clock,
    this.attemptStore = const PrefsPosSendAttemptStore(),
    this.companyStores = const <CompanyStore>[],
  });

  final PosCatalog catalog;

  /// The till's own code, part of every sale key and receipt number.
  final String deviceCode;
  final String cashierName;

  /// Keeps a finished sale (the queue file). If it throws, the sale stays on
  /// the screen and nothing is lost.
  final Future<void> Function(PosSale sale) onSale;

  /// How many sales wait to be sent.
  final int Function() pendingCount;

  /// Sends the waiting sales. Null runs the till with no synchronisation.
  final Future<SyncOutcome> Function()? sync;
  final Duration syncEvery;

  /// The number the first receipt of this run gets.
  final int startSequence;
  /// The time source; tests give a fixed one. Null means the real clock.
  final DateTime Function()? clock;

  /// Where the last send attempt is kept, so the line still tells the truth
  /// after the till is closed and opened again.
  final PosSendAttemptStore attemptStore;

  /// The office's own stores, read only, for a user the office allowed to look.
  /// Empty means the panel is not on the screen at all, not an empty panel.
  final List<CompanyStore> companyStores;

  @override
  State<PosCashierScreen> createState() => _PosCashierScreenState();
}

class _PosCashierScreenState extends State<PosCashierScreen> {
  PosCart _cart = PosCart();
  final List<PosCart> _held = <PosCart>[];
  final TextEditingController _scan = TextEditingController();
  final FocusNode _focus = FocusNode();
  List<PosItem> _results = const <PosItem>[];
  Timer? _timer;
  bool? _online;
  DateTime? _lastSync;
  bool _syncing = false;
  late int _sequence = widget.startSequence;

  /// The line the cashier is working on. It keeps the selected colour, and it
  /// is the only one that does.
  int? _selected;

  /// The till opens light; the switch in the rail flips it, and everything on
  /// the screen follows.
  bool _dark = false;

  /// آخر محاولة إرسال: وقتها، نجحت ولا لأ، وسبب الفشل لو فشلت. السطر بيفضل
  /// ظاهر على الشاشة بعد المحاولة، عشان الفشل ما يعديش في صمت.
  DateTime? _lastAttemptAt;
  bool? _lastAttemptOk;
  String? _lastAttemptReason;

  /// Whether the office's stores panel is open. It opens in place, so a
  /// cashier reads it without leaving the invoice.
  bool _showCompanyStores = false;

  /// The scheme of the theme this screen renders. Widgets built from this
  /// state sit above the [Theme] widget in the tree, so [Theme.of] would
  /// give them the app's theme instead of the till's.
  ColorScheme _scheme = posScheme();

  @override
  void initState() {
    super.initState();
    unawaited(_restoreLastAttempt());
    if (widget.sync != null) {
      _timer = Timer.periodic(widget.syncEvery, (_) => unawaited(_runSync()));
      WidgetsBinding.instance.addPostFrameCallback((_) => unawaited(_runSync()));
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    _scan.dispose();
    _focus.dispose();
    super.dispose();
  }

  /// The line a previous run left: a failure that happened before the till was
  /// closed is the one the cashier needs to see when it opens again.
  Future<void> _restoreLastAttempt() async {
    final saved = await widget.attemptStore.read();
    if (!mounted || saved == null) return;
    final current = _lastAttemptAt;
    if (current != null && !saved.at.isAfter(current)) return;
    setState(() {
      _lastAttemptAt = saved.at;
      _lastAttemptOk = saved.ok;
      _lastAttemptReason = saved.reason;
    });
  }

  /// Writes the attempt down as well as on the screen. The screen keeps the
  /// truth even if this fails, so the failure is logged, not swallowed.
  Future<void> _rememberLastAttempt(DateTime at, bool ok, String? reason) =>
      widget.attemptStore.write(PosSendAttempt(at: at, ok: ok, reason: reason));

  Future<void> _runSync() async {
    final sync = widget.sync;
    if (sync == null || _syncing) return;
    _syncing = true;
    try {
      final outcome = await sync();
      if (!mounted) return;
      final at = _now();
      setState(() {
        _online = outcome.failure == null;
        _lastAttemptAt = at;
        _lastAttemptOk = outcome.failure == null;
        _lastAttemptReason = outcome.failure;
        if (_online ?? false) _lastSync = at;
      });
      unawaited(_rememberLastAttempt(at, outcome.failure == null, outcome.failure));
    } on Object catch (error) {
      // A send that blew up is still a send we tried: the reason goes on the
      // line instead of vanishing into a bare catch.
      final at = _now();
      final reason = describePosError(error);
      if (mounted) {
        setState(() {
          _online = false;
          _lastAttemptAt = at;
          _lastAttemptOk = false;
          _lastAttemptReason = reason;
        });
      }
      unawaited(_rememberLastAttempt(at, false, reason));
    } finally {
      _syncing = false;
    }
  }

  DateTime _now() => (widget.clock ?? DateTime.now)();

  void _refocus() => _focus.requestFocus();

  void _addItem(PosItem item) {
    setState(() {
      _cart.add(item);
      _scan.clear();
      _results = const <PosItem>[];
      _selected = null;
    });
    _refocus();
  }

  void _submit(String text) {
    // An empty Enter (or a press of the button with an empty box) adds
    // nothing and says nothing; the cursor simply stays in the box.
    if (text.trim().isEmpty) {
      _refocus();
      return;
    }
    final exact = widget.catalog.exact(text);
    if (exact != null) {
      _addItem(exact);
      return;
    }
    final found = widget.catalog.search(text);
    if (found.length == 1) {
      _addItem(found.first);
      return;
    }
    setState(() => _results = found);
    _refocus();
  }

  void _typing(String text) {
    setState(() => _results = widget.catalog.search(text));
  }

  Future<void> _pay() async {
    if (_cart.isEmpty) return;
    final payment = await showDialog<PosPayment>(
      context: context,
      builder: (_) => PosPayDialog(total: _cart.total),
    );
    if (payment == null || !mounted) {
      _refocus();
      return;
    }
    final now = _now();
    final sequence = _sequence;
    final sale = PosSale(
      clientKey: '${widget.deviceCode}-${now.microsecondsSinceEpoch}-$sequence',
      receiptNumber: '${widget.deviceCode}-${sequence.toString().padLeft(6, '0')}',
      invoiceDate: _dateOf(now),
      soldAt: now.toUtc().toIso8601String(),
      lines: _cart.toSaleLines(),
      cashAmount: payment.cash.toString(),
      cardAmount: payment.card.toString(),
      creditAmount: payment.credit == Decimal.zero ? null : payment.credit.toString(),
      customerPhone: payment.phone.isEmpty ? null : payment.phone,
    );
    try {
      await widget.onSale(sale);
    } on Object {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          key: Key('saveFailed'),
          content: Text('تعذر حفظ البيعة على الجهاز. الفاتورة لسه على الشاشة، جرّب الدفع تاني.'),
        ),
      );
      _refocus();
      return;
    }
    _sequence = sequence + 1;
    if (!mounted) return;
    await _showDone(sale, payment);
    if (!mounted) return;
    setState(() {
      _cart = PosCart();
      _results = const <PosItem>[];
      _selected = null;
    });
    _refocus();
    unawaited(_runSync());
  }

  String _dateOf(DateTime when) {
    final local = when.toLocal();
    String two(int value) => value.toString().padLeft(2, '0');
    return '${local.year}-${two(local.month)}-${two(local.day)}';
  }

  Future<void> _showDone(PosSale sale, PosPayment payment) {
    return showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text('تمت البيعة ${sale.receiptNumber}', key: const Key('doneTitle')),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('الإجمالي: ${posMoney(sale.total)}', style: const TextStyle(fontSize: 18)),
            Text(
              payment.credit == Decimal.zero
                  ? 'كاش: ${posMoney(payment.cash)}   كارت: ${posMoney(payment.card)}'
                  : 'كاش: ${posMoney(payment.cash)}   كارت: ${posMoney(payment.card)}   آجل: ${posMoney(payment.credit)}',
            ),
            const SizedBox(height: 12),
            const Text('الباقي للعميل'),
            Text(
              posMoney(payment.change),
              key: const Key('doneChange'),
              style: const TextStyle(fontSize: 40, fontWeight: FontWeight.bold, color: PosColors.money),
            ),
          ],
        ),
        actions: [
          FilledButton(
            key: const Key('saleDone'),
            onPressed: () => Navigator.pop(context),
            child: const Text('تمام'),
          ),
        ],
      ),
    );
  }

  void _hold() {
    if (_cart.isEmpty) return;
    setState(() {
      _held.add(_cart);
      _cart = PosCart();
      _selected = null;
    });
    _refocus();
  }

  void _resume() {
    if (!_cart.isEmpty || _held.isEmpty) return;
    setState(() => _cart = _held.removeLast());
    _refocus();
  }

  Future<void> _clearAll() async {
    if (_cart.isEmpty) return;
    final sure = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('تمسح الفاتورة كلها؟'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('لا')),
          FilledButton(
            key: const Key('clearConfirm'),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('امسح'),
          ),
        ],
      ),
    );
    if (sure ?? false) {
      setState(() {
        _cart.clear();
        _selected = null;
      });
    }
    _refocus();
  }

  @override
  Widget build(BuildContext context) {
    _scheme = posScheme(dark: _dark);
    return Directionality(
      textDirection: TextDirection.rtl,
      child: Theme(
        data: posTheme(dark: _dark),
        child: CallbackShortcuts(
          bindings: {
            const SingleActivator(LogicalKeyboardKey.f2): () => unawaited(_pay()),
            const SingleActivator(LogicalKeyboardKey.f8): () => unawaited(_pay()),
            const SingleActivator(LogicalKeyboardKey.f6): _hold,
            const SingleActivator(LogicalKeyboardKey.f7): _resume,
          },
          child: Scaffold(
            body: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _rail(),
                Expanded(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              if (_online == false) _offlineBar(),
                              Expanded(
                                child: Card(
                                  margin: EdgeInsets.zero,
                                  clipBehavior: Clip.antiAlias,
                                  child: _results.isNotEmpty ? _resultsList() : _cartTable(),
                                ),
                              ),
                              // Pinned under the table: in a long invoice the
                              // cashier no longer scrolls up to add the next
                              // item. Enter adds, and the cursor comes back.
                              const SizedBox(height: 8),
                              _addBar(),
                              Padding(
                                padding: const EdgeInsets.only(top: 6, left: 4),
                                child: _lastAttemptText(),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(width: 16),
                        SizedBox(width: 340, child: _summary()),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  /// What the logo tile shows while the emblem is still decoding.
  Widget _emblemPlaceholder() => const Center(
    child: Text(
      'م',
      style: TextStyle(color: PosColors.navy, fontSize: 26, fontWeight: FontWeight.w700),
    ),
  );

  Widget _rail() {
    return Container(
      width: 220,
      color: PosColors.navy,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            color: PosColors.navyDeep,
            padding: const EdgeInsets.all(14),
            child: Row(
              children: [
                Container(
                  width: 52,
                  height: 52,
                  padding: const EdgeInsets.all(5),
                  decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(12)),
                  // The emblem is decoded a frame or two after the screen
                  // opens; until then the tile shows the shop's initial, so
                  // the cashier never sees an empty white square.
                  child: Image.asset(
                    'assets/branding/almarwa-emblem.png',
                    frameBuilder: (context, child, frame, wasSync) =>
                        frame == null ? _emblemPlaceholder() : child,
                    errorBuilder: (context, error, stack) => _emblemPlaceholder(),
                  ),
                ),
                const SizedBox(width: 10),
                const Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'المروه',
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: Colors.white, fontSize: 21, fontWeight: FontWeight.w600),
                      ),
                      Text(
                        'KAYAN · كاشير',
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: Color(0xFFB9C6D8), fontSize: 13),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.all(8),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
              decoration: BoxDecoration(color: PosColors.primary, borderRadius: BorderRadius.circular(10)),
              child: const Row(
                children: [
                  Icon(Icons.point_of_sale, color: Colors.white),
                  SizedBox(width: 10),
                  Text('البيع', style: TextStyle(color: Colors.white, fontSize: 17, fontWeight: FontWeight.w600)),
                ],
              ),
            ),
          ),
          const Spacer(),
          TextButton.icon(
            key: const Key('themeToggle'),
            onPressed: () => setState(() => _dark = !_dark),
            icon: Icon(
              _dark ? Icons.light_mode_outlined : Icons.dark_mode_outlined,
              size: 20,
              color: const Color(0xFFB9C6D8),
            ),
            label: Text(
              _dark ? 'الوضع النهاري' : 'الوضع الليلي',
              style: const TextStyle(color: Color(0xFFB9C6D8), fontSize: 14),
            ),
          ),
          Container(
            color: PosColors.navyDeep,
            padding: const EdgeInsets.all(14),
            child: Text(
              'جهاز: ${widget.deviceCode}\nالكاشير: ${widget.cashierName}',
              key: const Key('deviceInfo'),
              style: const TextStyle(color: Color(0xFFB9C6D8), fontSize: 14, height: 1.7),
            ),
          ),
        ],
      ),
    );
  }

  Widget _offlineBar() {
    final scheme = _scheme;
    return Container(
      key: const Key('offlineBar'),
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(color: scheme.errorContainer, borderRadius: BorderRadius.circular(10)),
      child: Row(
        children: [
          Icon(Icons.cloud_off, color: scheme.onErrorContainer),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              'السيرفر مش متصل. الفاتورة محفوظة على الجهاز، هنكمل أول ما يرجع',
              style: TextStyle(fontWeight: FontWeight.bold, color: scheme.onErrorContainer),
            ),
          ),
          TextButton(
            key: const Key('retryNow'),
            onPressed: () => unawaited(_runSync()),
            child: const Text('حاول دلوقتي'),
          ),
        ],
      ),
    );
  }

  /// «فيه {عدد} فاتورة مستنية الترحيل» بصيغ العدد المعتمدة: واحدة، فاتورتين،
  /// ٣–١٠ فواتير، وأكتر من كده فاتورة. الرقم صفر مالوش جملة.
  String _pendingLine(int count) {
    if (count == 1) return 'فيه فاتورة واحدة مستنية الترحيل';
    if (count == 2) return 'فيه فاتورتين مستنية الترحيل';
    if (count <= 10) return 'فيه $count فواتير مستنية الترحيل';
    return 'فيه $count فاتورة مستنية الترحيل';
  }

  /// «آخر محاولة إرسال: 10:30 / نجحت» أو «… / فشلت — السبب». سطر ثابت تحت
  /// شريط الإضافة، بيسجّل آخر محاولة إرسال بالتلاتة: الوقت، النتيجة، والسبب.
  Widget _lastAttemptText() {
    final ok = _lastAttemptOk;
    final at = _lastAttemptAt;
    final line = posLastSendLine(
      at == null ? null : PosSendAttempt(at: at, ok: ok == true, reason: _lastAttemptReason),
    );
    return Text(
      line,
      key: const Key('lastSendAttempt'),
      style: TextStyle(fontSize: 13, color: ok == false ? const Color(0xFFC62828) : PosColors.mute),
    );
  }

  /// The office's stores, opened in place: what each one holds, and nothing to
  /// press. The sale still comes from this machine's own shelf.
  Widget _companyStoresPanel() {
    return Card(
      key: const Key('companyStoresPanel'),
      margin: const EdgeInsets.only(top: 8),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text('مخازن المكتب — قراءة فقط', style: TextStyle(fontWeight: FontWeight.bold)),
            const SizedBox(height: 4),
            const Text(
              'البيع من مخزن الجهاز بس. الأرصدة دي للعلم، ومفيش تحويل من هنا.',
              style: TextStyle(fontSize: 11, color: PosColors.mute),
            ),
            const SizedBox(height: 10),
            for (final store in widget.companyStores) ...[
              Text(
                '${store.code} ${store.nameAr}',
                key: Key('companyStore-${store.code}'),
                style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13),
              ),
              const SizedBox(height: 4),
              if (store.lines.isEmpty)
                const Padding(
                  padding: EdgeInsetsDirectional.only(start: 8, bottom: 6),
                  child: Text('مفيش أرصدة مسجّلة هنا.', style: TextStyle(fontSize: 11, color: PosColors.mute)),
                )
              else
                for (final line in store.lines)
                  Padding(
                    padding: const EdgeInsetsDirectional.only(start: 8, bottom: 2),
                    child: Row(
                      children: [
                        Expanded(child: Text('${line.code} ${line.nameAr}', style: const TextStyle(fontSize: 12))),
                        Text(posQuantity(line.quantity), style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                      ],
                    ),
                  ),
              const SizedBox(height: 8),
            ],
          ],
        ),
      ),
    );
  }

  Widget _statusText() {
    final pending = widget.pendingCount();
    final waiting = pending > 0 ? ' · ${_pendingLine(pending)}' : '';
    if (widget.sync == null) {
      return Text('بدون مزامنة$waiting', key: const Key('status'), style: const TextStyle(fontSize: 14, color: PosColors.mute));
    }
    if (_online == null) {
      return const Text('بيتصل بالسيرفر…', key: Key('status'), style: TextStyle(fontSize: 14, color: PosColors.mute));
    }
    if (_online == false) {
      return Text('غير متصل$waiting', key: const Key('status'), style: const TextStyle(fontSize: 14, color: Color(0xFFC62828)));
    }
    final at = _lastSync;
    String two(int value) => value.toString().padLeft(2, '0');
    final when = at == null ? '' : ' · آخر مزامنة ${two(at.hour)}:${two(at.minute)}';
    return Text('متصل$when$waiting', key: const Key('status'), style: const TextStyle(fontSize: 14, color: PosColors.money));
  }

  /// The add bar under the table: the box, the button, and the connection
  /// line, in one strip that never scrolls away.
  Widget _addBar() {
    final scheme = _scheme;
    return Card(
      key: const Key('addBar'),
      margin: EdgeInsets.zero,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        child: Row(
          children: [
            Expanded(
              child: TextField(
                key: const Key('scan'),
                controller: _scan,
                focusNode: _focus,
                autofocus: true,
                style: const TextStyle(fontSize: 22),
                decoration: InputDecoration(
                  hintText: 'امسح الباركود أو اكتب اسم الصنف ثم Enter',
                  // The hint wraps instead of ending in «...» when the bar
                  // gets narrow.
                  hintMaxLines: 2,
                  prefixIcon: const Icon(Icons.qr_code_scanner, size: 30),
                  filled: true,
                  fillColor: scheme.surfaceContainerLowest,
                  contentPadding: const EdgeInsets.symmetric(vertical: 16),
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(10)),
                ),
                onChanged: _typing,
                onSubmitted: _submit,
              ),
            ),
            const SizedBox(width: 12),
            SizedBox(
              height: 56,
              child: FilledButton.icon(
                key: const Key('addItem'),
                onPressed: () => _submit(_scan.text),
                icon: const Icon(Icons.add, size: 24),
                label: const Text(
                  'إضافة صنف',
                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600),
                ),
              ),
            ),
            const SizedBox(width: 12),
            // Flexible, so a long waiting line wraps instead of being cut or
            // pushing the bar out of the screen.
            Flexible(child: _statusText()),
          ],
        ),
      ),
    );
  }

  Widget _resultsList() {
    return ListView.separated(
      key: const Key('results'),
      itemCount: _results.length,
      separatorBuilder: (context, index) => const Divider(height: 1),
      itemBuilder: (_, index) {
        final item = _results[index];
        return ListTile(
          key: Key('result-${item.id}'),
          title: Text(item.nameAr, style: const TextStyle(fontSize: 18)),
          subtitle: Text(item.code),
          trailing: Text(posMoney(item.price), style: const TextStyle(fontWeight: FontWeight.w600)),
          onTap: () => _addItem(item),
        );
      },
    );
  }

  Widget _cartTable() {
    final header = TextStyle(fontWeight: FontWeight.w600, color: _scheme.onPrimaryContainer);
    final lines = _cart.lines;
    return Column(
      children: [
        Container(
          color: _scheme.primaryContainer,
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          child: Row(
            children: [
              Expanded(child: Text('الصنف', style: header)),
              SizedBox(width: 200, child: Text('الكمية', style: header, textAlign: TextAlign.center)),
              SizedBox(width: 110, child: Text('السعر', style: header, textAlign: TextAlign.center)),
              SizedBox(width: 120, child: Text('الإجمالي', style: header, textAlign: TextAlign.center)),
            ],
          ),
        ),
        Expanded(
          child: lines.isEmpty
              ? const Center(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.shopping_cart_outlined, size: 56, color: PosColors.mute),
                      SizedBox(height: 8),
                      Text('الفاتورة فاضية', style: TextStyle(fontSize: 20, color: PosColors.mute)),
                      Text('امسح باركود صنف للبدء', style: TextStyle(color: PosColors.mute)),
                    ],
                  ),
                )
              : ListView.separated(
                  key: const Key('lines'),
                  itemCount: lines.length,
                  separatorBuilder: (context, index) =>
                      const Divider(height: 1),
                  itemBuilder: (context, index) =>
                      _lineRow(context, lines[index], index),
                ),
        ),
      ],
    );
  }

  Widget _lineRow(BuildContext context, PosCartLine line, int index) {
    // The context here is the one under this screen's Theme, so the stripe
    // follows the theme the cashier is looking at, light or dark.
    final selected = _selected == index;
    return InkWell(
      key: Key('line-${line.item.id}'),
      onTap: () => setState(() => _selected = index),
      child: Container(
        // The shared stripe, with the selected line over it: the same two
        // colours the rest of the program uses, in both themes.
        color: TableRowTint.of(context, index, selected: selected),
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
        child: Row(
          children: [
            Expanded(
              child: Text(
                line.item.nameAr,
                // No ellipsis anywhere: a long name wraps and the row grows.
                style: const TextStyle(fontSize: 18),
              ),
            ),
            SizedBox(
              width: 200,
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  IconButton.filledTonal(
                    key: Key('plus-${line.item.id}'),
                    tooltip: 'زيادة',
                    icon: const Icon(Icons.add),
                    onPressed: () {
                      setState(() => _cart.setQuantity(line.item.id, line.quantity + Decimal.one));
                      _refocus();
                    },
                  ),
                  SizedBox(
                    width: 52,
                    child: Text(
                      posQuantity(line.quantity),
                      key: Key('qty-${line.item.id}'),
                      textAlign: TextAlign.center,
                      style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold),
                    ),
                  ),
                  IconButton.filledTonal(
                    key: Key('minus-${line.item.id}'),
                    tooltip: 'نقص',
                    icon: const Icon(Icons.remove),
                    onPressed: () {
                      setState(() => _cart.setQuantity(line.item.id, line.quantity - Decimal.one));
                      _refocus();
                    },
                  ),
                ],
              ),
            ),
            SizedBox(width: 110, child: Text(posMoney(line.item.price), textAlign: TextAlign.center)),
            SizedBox(
              width: 120,
              child: Text(
                posMoney(line.total),
                textAlign: TextAlign.center,
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _summary() {
    final has = !_cart.isEmpty;
    final scheme = _scheme;
    Widget row(String label, String value) => Padding(
          padding: const EdgeInsets.symmetric(vertical: 3),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [Text(label), Text(value, style: const TextStyle(fontWeight: FontWeight.w600))],
          ),
        );
    return SingleChildScrollView(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Card(
            margin: EdgeInsets.zero,
            color: scheme.primary,
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text('الإجمالي المطلوب', style: TextStyle(color: scheme.onPrimary.withValues(alpha: 0.85), fontSize: 16)),
                  FittedBox(
                    fit: BoxFit.scaleDown,
                    alignment: AlignmentDirectional.centerStart,
                    child: Text(
                      posMoney(_cart.total),
                      key: const Key('total'),
                      style: TextStyle(color: scheme.onPrimary, fontSize: 56, fontWeight: FontWeight.bold),
                    ),
                  ),
                  Text('جنيه مصري', style: TextStyle(color: scheme.onPrimary.withValues(alpha: 0.85))),
                ],
              ),
            ),
          ),
          const SizedBox(height: 12),
          Card(
            margin: EdgeInsets.zero,
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                children: [
                  row('عدد الأصناف', '${_cart.lines.length}'),
                  row('المجموع', posMoney(_cart.total)),
                ],
              ),
            ),
          ),
          const SizedBox(height: 12),
          SizedBox(
            height: 72,
            child: FilledButton.icon(
              key: const Key('payBtn'),
              style: FilledButton.styleFrom(backgroundColor: PosColors.money),
              icon: const Icon(Icons.payments_outlined, size: 32),
              onPressed: has ? () => unawaited(_pay()) : null,
              label: const Text('دفع (F2)', style: TextStyle(fontSize: 26, fontWeight: FontWeight.bold)),
            ),
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(
                child: OutlinedButton(
                  key: const Key('holdBtn'),
                  onPressed: has ? _hold : null,
                  child: const Text('تعليق (F6)'),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: OutlinedButton(
                  key: const Key('resumeBtn'),
                  onPressed: _held.isNotEmpty && !has ? _resume : null,
                  child: Text('استدعاء معلّقة (${_held.length})'),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          OutlinedButton(
            key: const Key('clearBtn'),
            onPressed: has ? () => unawaited(_clearAll()) : null,
            child: const Text('تفريغ'),
          ),
          if (widget.companyStores.isNotEmpty) ...[
            const SizedBox(height: 12),
            OutlinedButton.icon(
              key: const Key('companyStoresBtn'),
              icon: const Icon(Icons.warehouse_outlined, size: 18),
              onPressed: () => setState(() => _showCompanyStores = !_showCompanyStores),
              label: Text(_showCompanyStores ? 'إخفاء مخازن المكتب' : 'مخازن المكتب'),
            ),
            if (_showCompanyStores) _companyStoresPanel(),
          ],
        ],
      ),
    );
  }
}
