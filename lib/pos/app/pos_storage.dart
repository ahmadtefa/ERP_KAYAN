import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'dart:io';

/// What this till remembers between runs: which server it belongs to, its own
/// code, the queue of unsent sales and the last catalogue it downloaded.
///
/// Everything lives in one folder beside the user's other program data and
/// never inside the KAYAN data folder, so the till and a KAYAN copy on the
/// same machine cannot touch each other's files.
class PosStorage {
  PosStorage(this.directory);

  final Directory directory;

  /// The folder the till uses on this machine.
  static Directory defaultDirectory() {
    final env = Platform.environment;
    final base = env['KAYAN_POS_HOME'] ??
        (Platform.isWindows
            ? '${env['APPDATA'] ?? env['USERPROFILE'] ?? '.'}${Platform.pathSeparator}KAYAN-POS'
            : '${env['HOME'] ?? '.'}${Platform.pathSeparator}.kayan-pos');
    return Directory(base);
  }

  File get _settingsFile => File('${directory.path}${Platform.pathSeparator}till.json');
  File get queueFile => File('${directory.path}${Platform.pathSeparator}sales-queue.json');
  File get _catalogueFile => File('${directory.path}${Platform.pathSeparator}catalogue.json');
  File get _syncFile => File('${directory.path}${Platform.pathSeparator}sync-rev.json');

  Future<PosSettings?> readSettings() async {
    if (!await _settingsFile.exists()) return null;
    try {
      final decoded = jsonDecode(await _settingsFile.readAsString());
      return decoded is Map<String, dynamic> ? PosSettings.fromJson(decoded) : null;
    } on Object catch (error) {
      // An unreadable pairing file means the till asks to be paired again; the
      // reason still goes to the log instead of disappearing.
      debugPrint('till settings unreadable: $error');
      return null;
    }
  }

  Future<void> writeSettings(PosSettings settings) async {
    await directory.create(recursive: true);
    await _settingsFile.writeAsString(jsonEncode(settings.toJson()), flush: true);
  }

  /// Forgets the pairing. The sale queue is left alone: unsent sales are the
  /// shop's takings.
  Future<void> clearSettings() async {
    if (await _settingsFile.exists()) await _settingsFile.delete();
  }

  Future<Map<String, dynamic>?> readCatalogue() async {
    if (!await _catalogueFile.exists()) return null;
    try {
      final decoded = jsonDecode(await _catalogueFile.readAsString());
      return decoded is Map<String, dynamic> ? decoded : null;
    } on Object catch (error) {
      debugPrint('catalogue file unreadable: $error');
      return null;
    }
  }

  Future<void> writeCatalogue(Map<String, dynamic> bootstrap) async {
    await directory.create(recursive: true);
    // Written beside the real file and moved into place, so a machine that
    // loses power mid-write opens on the last complete catalogue instead of
    // half of one.
    final staging = File('${_catalogueFile.path}.new');
    await staging.writeAsString(jsonEncode(bootstrap), flush: true);
    await staging.rename(_catalogueFile.path);
  }

  /// The revision the catalogue in this folder is as of, or null when the
  /// machine has never completed a pull.
  Future<String?> readSyncRev() async {
    if (!await _syncFile.exists()) return null;
    try {
      final decoded = jsonDecode(await _syncFile.readAsString());
      final rev = decoded is Map ? '${decoded['rev'] ?? ''}' : '';
      return rev.isEmpty ? null : rev;
    } on Object catch (error) {
      debugPrint('sync revision unreadable: $error');
      return null;
    }
  }

  Future<void> writeSyncRev(String rev) async {
    await directory.create(recursive: true);
    await _syncFile.writeAsString(jsonEncode({'rev': rev}), flush: true);
  }
}

/// The till's pairing: where the server is and which machine this is.
class PosSettings {
  const PosSettings({
    required this.serverUrl,
    required this.deviceCode,
    required this.username,
    this.cashierName = '',
  });

  factory PosSettings.fromJson(Map<String, dynamic> json) => PosSettings(
        serverUrl: '${json['serverUrl'] ?? ''}',
        deviceCode: '${json['deviceCode'] ?? ''}',
        username: '${json['username'] ?? ''}',
        cashierName: '${json['cashierName'] ?? ''}',
      );

  final String serverUrl;
  final String deviceCode;
  final String username;
  final String cashierName;

  Map<String, dynamic> toJson() => {
        'serverUrl': serverUrl,
        'deviceCode': deviceCode,
        'username': username,
        'cashierName': cashierName,
      };
}

/// Turns what a person types into an address the till can call: adds http://
/// when missing, drops a trailing slash, and adds /api/v1 when the address has
/// no path, which is where the KAYAN server answers.
String normalizeServerUrl(String typed) {
  var text = typed.trim();
  if (text.isEmpty) return '';
  if (!text.contains('://')) text = 'http://$text';
  while (text.endsWith('/')) {
    text = text.substring(0, text.length - 1);
  }
  final uri = Uri.tryParse(text);
  if (uri == null || uri.host.isEmpty) return '';
  return uri.path.isEmpty ? '$text/api/v1' : text;
}
