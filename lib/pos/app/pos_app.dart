import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

import '../pos_catalog.dart';
import '../screens/pos_cashier_screen.dart';
import 'pos_session.dart';
import 'pos_storage.dart';

/// The till as a program of its own: it pairs once, then opens straight on the
/// sales screen. It shares nothing with the KAYAN application's screens, so a
/// KAYAN copy is the same with or without it.
class PosApp extends StatefulWidget {
  const PosApp({super.key, this.storage});

  /// Tests give their own folder; the program uses the default one.
  final PosStorage? storage;

  @override
  State<PosApp> createState() => _PosAppState();
}

class _PosAppState extends State<PosApp> {
  late final PosStorage _storage = widget.storage ?? PosStorage(PosStorage.defaultDirectory());
  late Future<PosSettings?> _settings = _storage.readSettings();

  void _reload() => setState(() => _settings = _storage.readSettings());

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      title: 'KAYAN كاشير',
      theme: posTheme(),
      locale: const Locale('ar'),
      supportedLocales: const [Locale('ar'), Locale('en')],
      localizationsDelegates: const [
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      home: FutureBuilder<PosSettings?>(
        future: _settings,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Scaffold(body: Center(child: CircularProgressIndicator()));
          }
          final settings = snapshot.data;
          if (settings == null) {
            return PosSetupScreen(storage: _storage, onPaired: _reload);
          }
          return PosSellingGate(
            key: ValueKey('${settings.serverUrl}|${settings.deviceCode}'),
            settings: settings,
            storage: _storage,
            onUnpair: () async {
              await _storage.clearSettings();
              _reload();
            },
          );
        },
      ),
    );
  }
}

/// First run: the address of the KAYAN server, the machine's code and the
/// one-time code the administrator reads off the KAYAN devices screen.
class PosSetupScreen extends StatefulWidget {
  const PosSetupScreen({super.key, required this.storage, required this.onPaired});

  final PosStorage storage;
  final VoidCallback onPaired;

  @override
  State<PosSetupScreen> createState() => _PosSetupScreenState();
}

class _PosSetupScreenState extends State<PosSetupScreen> {
  final _server = TextEditingController();
  final _device = TextEditingController();
  final _code = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _server.dispose();
    _device.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _pair() async {
    if (_server.text.trim().isEmpty || _device.text.trim().isEmpty || _code.text.trim().isEmpty) {
      setState(() => _error = 'اكتب عنوان السيرفر وكود الجهاز وكود التهيئة.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await PosSession.pair(
        serverUrl: _server.text,
        deviceCode: _device.text,
        pairingCode: _code.text,
        storage: widget.storage,
      );
      if (mounted) widget.onPaired();
    } on Object catch (error) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = describePosError(error);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 460),
          child: Card(
            margin: const EdgeInsets.all(24),
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text('تهيئة جهاز الكاشير', style: Theme.of(context).textTheme.headlineSmall),
                  const SizedBox(height: 6),
                  const Text('الكود بتاخده من شاشة أجهزة نقاط البيع في المروه. بيشتغل مرة واحدة بس.'),
                  const SizedBox(height: 16),
                  TextField(
                    key: const Key('setupServer'),
                    controller: _server,
                    textDirection: TextDirection.ltr,
                    decoration: const InputDecoration(labelText: 'عنوان السيرفر', hintText: '192.168.1.20:3000'),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    key: const Key('setupDevice'),
                    controller: _device,
                    textDirection: TextDirection.ltr,
                    decoration: const InputDecoration(labelText: 'كود الجهاز', hintText: 'POS-01'),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    key: const Key('setupCode'),
                    controller: _code,
                    textDirection: TextDirection.ltr,
                    onSubmitted: (_) => _busy ? null : _pair(),
                    decoration: const InputDecoration(labelText: 'كود التهيئة'),
                  ),
                  if (_error != null) ...[
                    const SizedBox(height: 10),
                    Text(_error!, key: const Key('setupError'), style: TextStyle(color: Theme.of(context).colorScheme.error)),
                  ],
                  const SizedBox(height: 16),
                  FilledButton(
                    key: const Key('setupPair'),
                    onPressed: _busy ? null : _pair,
                    child: Text(_busy ? 'جاري التهيئة...' : 'تهيئة'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Opens the session, loads the catalogue and hands over to the sales screen.
class PosSellingGate extends StatefulWidget {
  const PosSellingGate({super.key, required this.settings, required this.storage, required this.onUnpair, this.openSession});

  final PosSettings settings;
  final PosStorage storage;
  final Future<void> Function() onUnpair;

  /// A test gives its own session; the program opens the real one.
  final Future<PosSession> Function()? openSession;

  @override
  State<PosSellingGate> createState() => _PosSellingGateState();
}

class _PosSellingGateState extends State<PosSellingGate> {
  late Future<_Loaded> _loaded = _load();

  Future<_Loaded> _load() async {
    final session = await (widget.openSession?.call() ?? PosSession.open(widget.settings, widget.storage));
    final bootstrap = await session.loadBootstrap();
    return _Loaded(session, bootstrap);
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<_Loaded>(
      future: _loaded,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const Scaffold(body: Center(child: CircularProgressIndicator()));
        }
        if (snapshot.hasError) {
          return Scaffold(
            body: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 480),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Text('تعذر تشغيل الكاشير', style: TextStyle(fontSize: 20, fontWeight: FontWeight.bold)),
                    const SizedBox(height: 8),
                    Text(describePosError(snapshot.error!), key: const Key('gateError'), textAlign: TextAlign.center),
                    const SizedBox(height: 16),
                    Wrap(
                      spacing: 12,
                      children: [
                        FilledButton(
                          key: const Key('gateRetry'),
                          onPressed: () => setState(() => _loaded = _load()),
                          child: const Text('حاول تاني'),
                        ),
                        OutlinedButton(
                          key: const Key('gateUnpair'),
                          onPressed: widget.onUnpair,
                          child: const Text('إعادة تهيئة الجهاز'),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          );
        }
        final loaded = snapshot.requireData;
        final session = loaded.session;
        return PosCashierScreen(
          catalog: PosCatalog.fromBootstrap(loaded.bootstrap.data),
          deviceCode: widget.settings.deviceCode,
          cashierName: widget.settings.cashierName.isEmpty ? widget.settings.username : widget.settings.cashierName,
          onSale: session.addSale,
          pendingCount: () => session.pendingCount,
          sync: session.sync,
          startSequence: session.queue.totalCount + 1,
        );
      },
    );
  }
}

class _Loaded {
  const _Loaded(this.session, this.bootstrap);

  final PosSession session;
  final PosBootstrap bootstrap;
}

/// A sentence a cashier can act on for whatever went wrong.
String describePosError(Object error) {
  final text = error.toString();
  if (error is FormatException) return error.message;
  if (text.contains('POS_PAIRING_INVALID')) {
    return 'كود التهيئة غلط أو انتهت صلاحيته. اطلب كود جديد من شاشة الأجهزة.';
  }
  if (text.contains('POS_DEVICE_REVOKED')) return 'الجهاز ده اتلغى من المروه.';
  if (text.contains('SocketException') || text.contains('Connection') || text.contains('timeout')) {
    return 'مش قادر أوصل للسيرفر. اتأكد من العنوان ومن الشبكة.';
  }
  return text.length > 200 ? text.substring(0, 200) : text;
}
