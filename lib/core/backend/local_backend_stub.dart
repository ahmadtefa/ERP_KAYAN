/// The web build's answer to "start the server for me": it cannot be done.
///
/// A page in a browser cannot start a process, and it does not need to: the
/// server that delivered the page is already there. This stub therefore
/// reports `unsupported`, and the program goes straight to its normal screens.
library;

import 'company_setup_data.dart';

/// The outcome of asking a build to start its own server.
///
/// Structurally identical to the desktop implementation's class - same
/// constructors, same fields - because code above this layer (the gate,
/// its tests) is written once against this type and is analyzed against
/// whichever variant the current target resolves. Only the behaviour
/// differs: on the web [LocalBackend] only ever returns
/// [LocalBackendStatus.unsupported].
class LocalBackendStatus {
  const LocalBackendStatus.unsupported()
    : baseUrl = null,
      problem = null,
      logPath = null,
      databaseProblem = false,
      needsFirstAdministrator = false;
  const LocalBackendStatus.ready(this.baseUrl)
    : problem = null,
      logPath = null,
      databaseProblem = false,
      needsFirstAdministrator = false;
  const LocalBackendStatus.failed(
    this.problem, {
    this.logPath,
    this.databaseProblem = false,
  }) : baseUrl = null,
       needsFirstAdministrator = false;

  /// Present for shape parity with the desktop class. A browser build
  /// never starts a server, so it never meets an empty database either -
  /// the pages it loads come from a server that is already set up.
  const LocalBackendStatus.needsFirstAdministrator()
    : baseUrl = null,
      problem = null,
      logPath = null,
      databaseProblem = false,
      needsFirstAdministrator = true;

  /// e.g. `http://127.0.0.1:3000/api/v1` - already the value the client wants.
  final String? baseUrl;

  /// A sentence in the user's language explaining what went wrong.
  final String? problem;

  /// Where the server's own output was written, so a person can read it or
  /// send it on.
  final String? logPath;

  /// True when the server is running but cannot reach the database.
  final bool databaseProblem;

  /// True when this machine still needs its first administrator.
  final bool needsFirstAdministrator;

  bool get isReady => baseUrl != null;
}

/// The answer from putting a backup back on a machine that has nothing on it
/// yet: the company in the file becomes this installation's company.
///
/// The words are the restore's own, in both languages, because this answer is
/// shown on the first-run screen - the one screen that appears before the
/// translation files are ready.
class FirstRunRestoreOutcome {
  const FirstRunRestoreOutcome({
    required this.code,
    required this.messageAr,
    required this.messageEn,
    this.companyCode,
    this.companyNameAr,
    this.companyNameEn,
    this.details = const [],
  });

  /// A browser build cannot restore: the server that delivered the page is
  /// already set up.
  const FirstRunRestoreOutcome.unsupported()
    : code = 'unsupported',
      messageAr = 'الاسترجاع من شاشة أول تشغيل مش متاح في النسخة دي.',
      messageEn = 'Restoring from the first-run screen is not available in this build.',
      companyCode = null,
      companyNameAr = null,
      companyNameEn = null,
      details = const [];

  /// restored, not-a-backup, newer-version, corrupt, other-company,
  /// needs-replace, failed, unsupported.
  final String code;
  final String messageAr;
  final String messageEn;

  /// The company the file carries, so the screen can name it.
  final String? companyCode;

  /// For a company file (JSON): the name to create the company under.
  final String? companyNameAr;
  final String? companyNameEn;

  /// What was proved afterwards, or why it stopped.
  final List<String> details;

  bool get restored => code == 'restored';

  /// A company file (JSON): the company and its first administrator have to be
  /// created before its rows can go back.
  bool get needsAdministrator => code == 'company-file';

  /// The same company is already on this machine and the replacement has not
  /// been agreed yet.
  bool get needsReplace => code == 'needs-replace';
}

/// Present so the two builds share one shape. On the web there is nothing to
/// start and nothing to stop.
class LocalBackend {
  static LocalBackend? get instance => null;

  static String get baseUrl => '';

  static Future<LocalBackendStatus> ensureRunning({
    required String appDisplayName,
  }) async =>
      const LocalBackendStatus.unsupported();

  static Future<void> shutdown() async {}

  /// A browser build has no database of its own to put a file into.
  static Future<FirstRunRestoreOutcome> restoreFirstRunBackup(
    String filePath, {
    bool replace = false,
  }) async => const FirstRunRestoreOutcome.unsupported();

  static Future<FirstRunRestoreOutcome> finishCompanyFileRestore(
    String filePath, {
    required String companyCode,
    required String companyNameAr,
    required String companyNameEn,
    required String adminUsername,
    required String adminPassword,
  }) async => const FirstRunRestoreOutcome.unsupported();

  /// A browser build always talks to the server that delivered the page.
  static String? normalizeServerAddress(String raw) => null;
  static Future<String?> savedClientServer() async => null;
  static Future<String?> saveClientServer(String raw) async => null;
  static Future<void> clearClientServer() async {}
  static const String clientVersion = '1.0.0';
  static bool isOlderVersion(String a, String b) => false;

  /// Nothing to create on the web: the server that delivered this page is
  /// already somebody's running installation.
  static Future<LocalBackendStatus> createFirstAdministrator({
    required String username,
    required String password,
    required String appDisplayName,
    CompanySetupData? company,
  }) async =>
      const LocalBackendStatus.unsupported();
}
