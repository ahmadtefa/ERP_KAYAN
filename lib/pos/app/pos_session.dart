import 'package:dio/dio.dart' show Dio;
import '../../core/config/app_config.dart';
import '../../core/network/api_client.dart';
import '../../core/storage/token_store.dart';
import '../pos_client.dart';
import '../pos_delta.dart';
import '../pos_models.dart';
import '../sale_queue.dart';
import 'pos_storage.dart';

/// The connection of one paired till: its server, its sign-in and its queue.
class PosSession {
  PosSession._({
    required this.settings,
    required this.storage,
    required this.api,
    required this.client,
    required this.queue,
  });

  final PosSettings settings;
  final PosStorage storage;
  final ApiClient api;
  final PosClient client;
  final SaleQueue queue;

  /// Opens the session of an already paired till. The sign-in tokens are in
  /// the keystore from the pairing; the queue file is opened (or created).
  static Future<PosSession> open(PosSettings settings, PosStorage storage, {TokenStore? tokens, Dio? dio}) async {
    await storage.directory.create(recursive: true);
    final api = _api(settings.serverUrl, tokens ?? TokenStore(), dio: dio);
    final queue = await SaleQueue.open(storage.queueFile);
    return PosSession._(
      settings: settings,
      storage: storage,
      api: api,
      client: PosClient(api: api, deviceCode: settings.deviceCode),
      queue: queue,
    );
  }

  /// Pairs this machine: trades the one-time code for the till's account,
  /// signs in as that account and keeps the tokens. The password the server
  /// generated is used once, here, and is not stored anywhere.
  static Future<PosSettings> pair({
    required String serverUrl,
    required String deviceCode,
    required String pairingCode,
    required PosStorage storage,
    TokenStore? tokens,
  }) async {
    final url = normalizeServerUrl(serverUrl);
    if (url.isEmpty) {
      throw const FormatException('عنوان السيرفر غير صحيح. / The server address is not valid.');
    }
    final store = tokens ?? TokenStore();
    final api = _api(url, store);
    final code = deviceCode.trim().toUpperCase();
    final paired = await api.post('/pos/pair', body: {
      'deviceCode': code,
      'pairingCode': pairingCode.trim(),
    });
    final username = '${paired['username'] ?? ''}';
    final password = '${paired['password'] ?? ''}';
    if (username.isEmpty || password.isEmpty) {
      throw const FormatException('رد السيرفر على التهيئة غير مفهوم. / The server answered the pairing with something unreadable.');
    }
    final login = await api.post('/auth/login', body: {'username': username, 'password': password});
    final access = login['accessToken'];
    if (access is! String || access.isEmpty) {
      throw const FormatException('السيرفر لم يعطِ جلسة دخول. / The server did not give a session.');
    }
    final refresh = login['refreshToken'];
    await store.saveTokens(accessToken: access, refreshToken: refresh is String ? refresh : null);
    final settings = PosSettings(serverUrl: url, deviceCode: code, username: username);
    await storage.writeSettings(settings);
    return settings;
  }

  static ApiClient _api(String baseUrl, TokenStore tokens, {Dio? dio}) => ApiClient(AppConfig.forLocalServer(baseUrl), tokens, dio: dio);

  /// The catalogue and rules the till sells with. Online it comes from the
  /// server and is kept in a file; with no network the last copy is used, so
  /// a till that was switched on with the router off still opens.
  Future<PosBootstrap> loadBootstrap() async {
    try {
      final fresh = await client.bootstrap();
      await storage.writeCatalogue(fresh);
      // The revision this whole answer is as of, so the next pull is a delta
      // rather than another whole catalogue.
      final rev = '${fresh['rev'] ?? ''}';
      if (rev.isNotEmpty) await storage.writeSyncRev(rev);
      return PosBootstrap(fresh, fromServer: true);
    } on Object catch (error) {
      final cached = await storage.readCatalogue();
      if (cached == null) rethrow;
      return PosBootstrap(cached, fromServer: false, reason: error.toString());
    }
  }

  /// Brings the catalogue up to date with the least the server has to send.
  ///
  /// The machine asks for what changed since the revision it holds. When the
  /// office does not know that revision - a restored backup, a machine from
  /// another shop - it says `full: true` and the whole catalogue is taken
  /// again. A machine that cannot reach the office keeps the catalogue it has:
  /// the till sells offline, and the difference is settled when the network
  /// comes back.
  ///
  /// Returns the catalogue as it now stands, and whether anything changed.
  Future<PosBootstrap> refresh() async {
    final held = await storage.readSyncRev();
    final cached = await storage.readCatalogue();
    if (held == null || cached == null) return loadBootstrap();

    final Map<String, dynamic> answer;
    try {
      answer = await client.changes(sinceRev: held);
    } on Object {
      return PosBootstrap(cached, fromServer: false);
    }
    if (answer['full'] == true) return loadBootstrap();
    if (answer['unchanged'] == true) {
      return PosBootstrap(cached, fromServer: true);
    }

    final merged = applyPosDelta(cached, answer);
    await storage.writeCatalogue(merged);
    final rev = '${answer['rev'] ?? held}';
    await storage.writeSyncRev(rev);
    return PosBootstrap(merged, fromServer: true);
  }

  Future<void> addSale(PosSale sale) => queue.add(sale);

  int get pendingCount => queue.unsentCount;

  Future<SyncOutcome> sync() => client.sendPending(queue);
}

/// A catalogue answer and where it came from.
class PosBootstrap {
  const PosBootstrap(this.data, {required this.fromServer, this.reason});

  final Map<String, dynamic> data;
  final bool fromServer;
  final String? reason;

  String get companyName {
    final company = data['company'];
    return company is Map ? '${company['nameAr'] ?? ''}' : '';
  }
}
