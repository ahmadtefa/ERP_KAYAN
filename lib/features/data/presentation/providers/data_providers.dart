import 'dart:typed_data';

import '../../../../core/platform/backup_save_target.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/error/app_error_text.dart';
import '../../../../core/error/failure.dart';
import '../../../../core/platform/download_request.dart';
import '../../../../core/platform/picked_file.dart';
import '../../../auth/presentation/providers/auth_providers.dart';

export '../../../auth/presentation/providers/auth_providers.dart'
    show appConfigProvider;

/// Builds the address of a report file or a print page, and the credential
/// that has to travel in it.
///
/// The browser opens these links itself: a new tab cannot carry an
/// Authorization header. What goes in the address is therefore a one-minute
/// download ticket minted for the occasion, never the sign-in token - see
/// `_downloadTicket`.
final reportLinkProvider = Provider<ReportLinkBuilder>(
  (ref) => ReportLinkBuilder(ref),
);

class ReportLinkBuilder {
  ReportLinkBuilder(this._ref);

  final Ref _ref;

  /// A ticket already minted, and when it stops being good.
  ///
  /// Several buttons are often pressed in a row, and a ticket is good for a
  /// minute anyway, so the same one is reused until it is nearly spent
  /// rather than asking the server for a new one on every click.
  String? _ticket;
  DateTime? _ticketExpiresAt;

  String get _base => _ref.read(appConfigProvider).apiBaseUrl;

  /// Asks the server for a one-minute credential to put in an address.
  ///
  /// A print page opened in a new tab is a navigation, and a navigation
  /// cannot carry an Authorization header — so something has to travel in
  /// the address. It is a ticket rather than the sign-in token, because an
  /// address ends up in browser history and in logs, and because a ticket
  /// buys this one file and nothing else.
  Future<String> _downloadTicket() async {
    final now = DateTime.now();
    final held = _ticket;
    final expiresAt = _ticketExpiresAt;
    if (held != null &&
        expiresAt != null &&
        now.isBefore(expiresAt.subtract(const Duration(seconds: 10)))) {
      return held;
    }
    final response = await _ref
        .read(apiClientProvider)
        .raw
        .post<Map<String, dynamic>>('/auth/download-ticket');
    final data = Map<String, dynamic>.from(response.data ?? const {});
    final ticket = '${data['ticket'] ?? ''}';
    if (ticket.isEmpty) {
      throw StateError(
        'The server did not issue a download ticket. Sign in again and '
        'try once more.',
      );
    }
    final seconds = int.tryParse('${data['expiresIn'] ?? 60}') ?? 60;
    _ticket = ticket;
    _ticketExpiresAt = now.add(Duration(seconds: seconds));
    return ticket;
  }

  /// A spreadsheet or a CSV of one report.
  Future<DownloadRequest> file({
    required String report,
    required String format,
    required String language,
    String? from,
    String? to,
    String? accountId,
    String? branchId,
    /// A partner statement carries who it is about; every other report
    /// ignores the two.
    String? partyId,
    String? kind,
  }) async {
    final query = <String, String>{
      'format': format,
      'lang': language,
      'from': ?from,
      'to': ?to,
      'accountId': ?accountId,
      'branchId': ?branchId,
      'partyId': ?partyId,
      'kind': ?kind,
      'ticket': await _downloadTicket(),
    };
    return DownloadRequest(
      url: '$_base/exports/$report/download?${_encode(query)}',
    );
  }

  /// The report as a PDF file, made by the server.
  Future<DownloadRequest> pdf({
    required String report,
    required String language,
    String? from,
    String? to,
    String? accountId,
    String? partyId,
    String? kind,
    bool? showSalePrice,
    bool? showPurchasePrice,
    bool? showCost,
  }) async {
    final query = <String, String>{
      'lang': language,
      if (showSalePrice != null) 'showSalePrice': showSalePrice.toString(),
      if (showPurchasePrice != null) 'showPurchasePrice': showPurchasePrice.toString(),
      if (showCost != null) 'showCost': showCost.toString(),
      'from': ?from,
      'to': ?to,
      'accountId': ?accountId,
      'partyId': ?partyId,
      'kind': ?kind,
      'ticket': await _downloadTicket(),
    };
    return DownloadRequest(url: '$_base/exports/$report/pdf?${_encode(query)}');
  }

  /// The print page, opened in a new tab. `auto` opens the print dialogue by
  /// itself — a tab has no way to send a header, so this one carries a
  /// ticket in the address.
  Future<String> print({
    required String report,
    required String language,
    bool auto = true,
    String? from,
    String? to,
    String? accountId,
    String? partyId,
    String? kind,
    bool? showSalePrice,
    bool? showPurchasePrice,
    bool? showCost,
  }) async {
    final query = <String, String>{
      'lang': language,
      if (showSalePrice != null) 'showSalePrice': showSalePrice.toString(),
      if (showPurchasePrice != null) 'showPurchasePrice': showPurchasePrice.toString(),
      if (showCost != null) 'showCost': showCost.toString(),
      if (auto) 'auto': '1',
      'from': ?from,
      'to': ?to,
      'accountId': ?accountId,
      'partyId': ?partyId,
      'kind': ?kind,
      'ticket': await _downloadTicket(),
    };
    return '$_base/exports/$report/print?${_encode(query)}';
  }

  /// ── the everyday lists ──
  ///
  /// Same idea as a report, one word different in the path: a list is named
  /// after the screen it came from, and carries whatever filter that screen
  /// is currently showing, so the file matches what the person can see.

  /// A list as a spreadsheet or a plain file.
  Future<DownloadRequest> listFile({
    required String list,
    required String format,
    required String language,
    Map<String, String> filters = const {},
  }) async {
    final query = <String, String>{
      'format': format,
      'lang': language,
      ...filters,
      'ticket': await _downloadTicket(),
    };
    return DownloadRequest(
      url: '$_base/exports/lists/$list/download?${_encode(query)}',
    );
  }

  /// A list as a PDF file, made by the server.
  Future<DownloadRequest> listPdf({
    required String list,
    required String language,
    Map<String, String> filters = const {},
    bool? showSalePrice,
    bool? showPurchasePrice,
    bool? showCost,
  }) async {
    final query = <String, String>{
      'lang': language,
      if (showSalePrice != null) 'showSalePrice': showSalePrice.toString(),
      if (showPurchasePrice != null) 'showPurchasePrice': showPurchasePrice.toString(),
      if (showCost != null) 'showCost': showCost.toString(),
      ...filters,
      'ticket': await _downloadTicket(),
    };
    return DownloadRequest(
      url: '$_base/exports/lists/$list/pdf?${_encode(query)}',
    );
  }

  /// A list as a page to print.
  Future<String> listPrint({
    required String list,
    required String language,
    bool auto = true,
    Map<String, String> filters = const {},
    bool? showSalePrice,
    bool? showPurchasePrice,
    bool? showCost,
  }) async {
    final query = <String, String>{
      'lang': language,
      if (showSalePrice != null) 'showSalePrice': showSalePrice.toString(),
      if (showPurchasePrice != null) 'showPurchasePrice': showPurchasePrice.toString(),
      if (showCost != null) 'showCost': showCost.toString(),
      if (auto) 'auto': '1',
      ...filters,
      'ticket': await _downloadTicket(),
    };
    return '$_base/exports/lists/$list/print?${_encode(query)}';
  }

  Future<DownloadRequest> documentFile({
    required String kind,
    required String id,
    required String format,
    required String language,
  }) async {
    final query = <String, String>{
      'format': format,
      'lang': language,
      'ticket': await _downloadTicket(),
    };
    return DownloadRequest(
      url: '$_base/exports/documents/$kind/$id/download?${_encode(query)}',
    );
  }

  Future<DownloadRequest> documentPdf({
    required String kind,
    required String id,
    required String language,
    bool? showSalePrice,
    bool? showPurchasePrice,
    bool? showCost,
  }) async {
    final query = <String, String>{
      'lang': language,
      if (showSalePrice != null) 'showSalePrice': showSalePrice.toString(),
      if (showPurchasePrice != null) 'showPurchasePrice': showPurchasePrice.toString(),
      if (showCost != null) 'showCost': showCost.toString(),
      'ticket': await _downloadTicket(),
    };
    return DownloadRequest(
      url: '$_base/exports/documents/$kind/$id/pdf?${_encode(query)}',
    );
  }

  /// The sales invoice as the electronic-invoice XML file. The address carries
  /// a one-minute ticket like every other file, so it opens in the browser's
  /// downloader and saves without a second sign-in.
  Future<DownloadRequest> documentEtaXml({
    required String kind,
    required String id,
  }) async {
    final query = <String, String>{'ticket': await _downloadTicket()};
    return DownloadRequest(
      url: '$_base/exports/documents/$kind/$id/eta-xml?${_encode(query)}',
    );
  }

  Future<String> documentPrint({
    required String kind,
    required String id,
    required String language,
    bool auto = true,
    bool? showSalePrice,
    bool? showPurchasePrice,
    bool? showCost,
  }) async {
    final query = <String, String>{
      'lang': language,
      if (showSalePrice != null) 'showSalePrice': showSalePrice.toString(),
      if (showPurchasePrice != null) 'showPurchasePrice': showPurchasePrice.toString(),
      if (showCost != null) 'showCost': showCost.toString(),
      if (auto) 'auto': '1',
      'ticket': await _downloadTicket(),
    };
    return '$_base/exports/documents/$kind/$id/print?${_encode(query)}';
  }

  /// Opens the branded quotation print preview in a new tab. It carries a
  /// one-minute ticket, like every other browser-facing file.
  Future<String> quotationPrint({
    required String id,
    required String language,
    bool auto = true,
  }) async {
    final query = <String, String>{
      'lang': language,
      if (auto) 'auto': '1',
      'ticket': await _downloadTicket(),
    };
    return '$_base/sales/quotations/$id/print?${_encode(query)}';
  }

  /// Opens the supply-and-install invoice as it prints, in a new tab.
  Future<String> contractingInvoicePrint({
    required String id,
    required String language,
    bool auto = true,
  }) async {
    final query = <String, String>{
      'lang': language,
      if (auto) 'auto': '1',
      'ticket': await _downloadTicket(),
    };
    return '$_base/contracting/invoices/$id/print?${_encode(query)}';
  }

  /// The quotation as the finished PDF the customer receives.
  Future<DownloadRequest> quotationPdf({
    required String id,
    required String language,
  }) async {
    final query = <String, String>{
      'lang': language,
      'ticket': await _downloadTicket(),
    };
    return DownloadRequest(
      url: '$_base/sales/quotations/$id/pdf?${_encode(query)}',
    );
  }

  /// A separate master-data backup that can only restore the selected list.
  Future<DownloadRequest> masterDataBackup({
    required String kind,
  }) async {
    if (!const {'items', 'customers', 'suppliers'}.contains(kind)) {
      throw ArgumentError.value(kind, 'kind', 'Unknown master-data backup type');
    }
    final query = {'ticket': await _downloadTicket()};
    return DownloadRequest(
      url: '$_base/master-data-backups/$kind/download?${_encode(query)}',
      fileName: 'kayan-$kind.json',
    );
  }

  /// A blank spreadsheet to fill in, for one kind of import.
  Future<DownloadRequest> importTemplate({
    required String kind,
    required String language,
  }) async {
    final query = <String, String>{
      'lang': language,
      'ticket': await _downloadTicket(),
    };
    return DownloadRequest(
      url: '$_base/import/templates/$kind?${_encode(query)}',
      fileName: 'kayan-template-$kind.xlsx',
    );
  }

  /// The whole company, as one file.
  Future<DownloadRequest> backup() async {
    final query = <String, String>{'ticket': await _downloadTicket()};
    return DownloadRequest(url: '$_base/backup/download?${_encode(query)}');
  }

  /// The bundled sample company backup, not a restore shortcut.
  Future<DownloadRequest> demoBackup() async {
    final query = <String, String>{'ticket': await _downloadTicket()};
    return DownloadRequest(
      url: '$_base/backup/demo/download?${_encode(query)}',
      fileName: 'kayan-company-backup-demo.json',
    );
  }

  /// One complete system backup, sitting on the server.
  Future<DownloadRequest> systemBackupDownload(String name) async {
    final query = <String, String>{'ticket': await _downloadTicket()};
    return DownloadRequest(
      url: '$_base/backup/complete/${Uri.encodeComponent(name)}/download'
          '?${_encode(query)}',
    );
  }

  /// One full-database backup file, sitting on the server.
  Future<DownloadRequest> fullBackupDownload(String name) async {
    final query = <String, String>{'ticket': await _downloadTicket()};
    return DownloadRequest(
      url: '$_base/backup/full/${Uri.encodeComponent(name)}/download'
          '?${_encode(query)}',
    );
  }

  /// Printable barcode label sheet for one item's units. Each spec is a
  /// `unitId:copies` pair and repeats as its own query entry, so a unit never
  /// has to share a line with another unit's barcode.
  Future<String> barcodeLabelPrint({
    required String itemId,
    required List<({String unitId, int copies})> specs,
    required String language,
    required String paper,
    required bool showPrice,
    bool auto = true,
  }) async {
    final query = <String>[
      'lang=$language',
      'paper=$paper',
      'showPrice=$showPrice',
      if (auto) 'auto=1',
      'ticket=${await _downloadTicket()}',
      ...specs.map(
        (spec) =>
            'specs=${Uri.encodeQueryComponent('${spec.unitId}:${spec.copies}')}',
      ),
    ];
    return '$_base/inventory/items/$itemId/barcode-labels/print?${query.join('&')}';
  }

  /// The same label sheet rendered to PDF by the server's browser pipeline.
  Future<DownloadRequest> barcodeLabelPdf({
    required String itemId,
    required List<({String unitId, int copies})> specs,
    required String language,
    required String paper,
    required bool showPrice,
  }) async {
    final query = <String>[
      'lang=$language',
      'paper=$paper',
      'showPrice=$showPrice',
      'ticket=${await _downloadTicket()}',
      ...specs.map(
        (spec) =>
            'specs=${Uri.encodeQueryComponent('${spec.unitId}:${spec.copies}')}',
      ),
    ];
    return DownloadRequest(
      url: '$_base/inventory/items/$itemId/barcode-labels/pdf?${query.join('&')}',
    );
  }

  String _encode(Map<String, String> query) => query.entries
      .map((entry) => '${entry.key}=${Uri.encodeQueryComponent(entry.value)}')
      .join('&');
}

/// The spreadsheet templates supported by the import service.
enum ImportKind {
  customers,
  suppliers,
  items,
  chartOfAccounts,
  openingBalances,
  itemThresholds;

  /// The name the API uses.
  String get slug => switch (this) {
    ImportKind.customers => 'customers',
    ImportKind.suppliers => 'suppliers',
    ImportKind.items => 'items',
    ImportKind.chartOfAccounts => 'chart-of-accounts',
    ImportKind.openingBalances => 'opening-balances',
    ImportKind.itemThresholds => 'item-thresholds',
  };

  /// Thresholds are always matched to an item and a warehouse, so they are
  /// written the upsert way by nature: the file sets the limits of a pair.
  bool get supportsUpsert => this == ImportKind.customers ||
      this == ImportKind.suppliers ||
      this == ImportKind.items ||
      this == ImportKind.itemThresholds;
}

/// What happens to a record the file carries that already exists.
enum ImportMode {
  /// Leave it alone and count it as skipped. The safe default.
  insert,

  /// Update the columns the file carries, and only those.
  upsert;

  String get slug => this == ImportMode.upsert ? 'upsert' : 'insert';
}

/// The outcome of reading a file, whether it was a dry run or the real thing.
class ImportReport {
  const ImportReport(this.raw);

  final Map<String, dynamic> raw;

  bool get dryRun => raw['dryRun'] == true;
  int get totalRows => _int('totalRows');
  int get created => _int('created');
  int get updated => _int('updated');
  int get skipped => _int('skipped');
  int get clearedBlankTaxRates => _int('clearedBlankTaxRates');

  List<Map<String, dynamic>> get errors => (raw['errors'] as List? ?? const [])
      .whereType<Map>()
      .map(Map<String, dynamic>.from)
      .toList();

  List<Map<String, dynamic>> get preview =>
      (raw['preview'] as List? ?? const [])
          .whereType<Map>()
          .map(Map<String, dynamic>.from)
          .toList();

  List<String> get unknownColumns =>
      (raw['unknownColumns'] as List? ?? const [])
          .map((value) => '$value')
          .toList();

  bool get hasErrors => errors.isNotEmpty;

  int _int(String key) => int.tryParse('${raw[key] ?? 0}') ?? 0;
}

/// The import screen's state: which kind, what was read, and what came back.
class ImportController extends Notifier<ImportState> {
  @override
  ImportState build() => const ImportState();

  void chooseKind(ImportKind kind) {
    // A new kind invalidates the previous result: the counts on screen
    // belonged to a different list.
    state = ImportState(kind: kind);
  }

  void chooseMode(ImportMode mode) {
    // The dry run counted what would happen in the old mode; those numbers
    // cannot vouch for the button that writes in the new one.
    state = state.copyWith(mode: mode, clearReport: true);
  }

  void chooseBlankTaxPolicy(bool clear) => state = state.copyWith(
    clearBlankTaxRates: clear,
    clearReport: true,
  );

  void chooseFile(PickedFile? file) => state = state.copyWith(
    clearBlankTaxRates: false,
    file: file,
    clearFile: file == null,
    clearReport: true,
  );

  void beginning() =>
      state = state.copyWith(busy: true, failure: null, clearReport: true);

  void succeeded(ImportReport report) =>
      state = state.copyWith(busy: false, report: report, failure: null);

  void failed(String message) =>
      state = state.copyWith(busy: false, failure: message);

  /// Stops the request in flight. The file is not written: the server answers
  /// a cancelled upload by dropping it, and the transaction has not started.
  CancelToken? _inFlight;

  CancelToken startOperation() {
    _inFlight?.cancel('replaced by a newer operation');
    _inFlight = CancelToken();
    return _inFlight!;
  }

  void cancelOperation() {
    _inFlight?.cancel('cancelled by the person');
    _inFlight = null;
    state = state.copyWith(busy: false, clearReport: true);
  }

  void cancelled(String message) =>
      state = state.copyWith(busy: false, failure: message, clearReport: true);

  void reset() => state = const ImportState();
}

class ImportState {
  const ImportState({
    this.kind = ImportKind.customers,
    this.mode = ImportMode.insert,
    this.clearBlankTaxRates = false,
    this.file,
    this.busy = false,
    this.report,
    this.failure,
  });

  final ImportKind kind;
  final ImportMode mode;
  final bool clearBlankTaxRates;
  final PickedFile? file;
  final bool busy;
  final ImportReport? report;
  final String? failure;

  bool get canUpload => file != null && !busy;

  /// Whether the last run was a dry run that found something to write. Only
  /// then does the "import for real" button make sense.
  bool get readyToCommit =>
      report != null &&
      report!.dryRun &&
      !report!.hasErrors &&
      (report!.created + report!.updated) > 0;

  ImportState copyWith({
    ImportKind? kind,
    ImportMode? mode,
    bool? clearBlankTaxRates,
    PickedFile? file,
    bool clearFile = false,
    bool? busy,
    ImportReport? report,
    bool clearReport = false,
    String? failure,
  }) {
    return ImportState(
      kind: kind ?? this.kind,
      mode: mode ?? this.mode,
      clearBlankTaxRates: clearBlankTaxRates ?? this.clearBlankTaxRates,
      file: clearFile ? null : (file ?? this.file),
      busy: busy ?? this.busy,
      // A report can be replaced, and it can be thrown away - but it must
      // never survive a change that makes its numbers meaningless.
      report: clearReport ? null : (report ?? this.report),
      failure: failure,
    );
  }
}

final importControllerProvider =
    NotifierProvider<ImportController, ImportState>(ImportController.new);

/// Talks to the import and backup routes.
class DataService {
  DataService(this._dio);

  final Dio _dio;

  /// Sends a file to be imported.
  ///
  /// [dryRun] reads the file and reports what would happen without writing
  /// anything, which is what the screen shows first.
  Future<ImportReport> import({
    required ImportKind kind,
    required PickedFile file,
    required ImportMode mode,
    required bool dryRun,
    bool clearBlankTaxRates = false,
    CancelToken? cancelToken,
  }) async {
    final form = FormData.fromMap({
      'file': MultipartFile.fromBytes(file.bytes, filename: file.name),
    });
    final response = await _dio.post<Map<String, dynamic>>(
      '/import/${kind.slug}',
      data: form,
      queryParameters: {'dryRun': dryRun, 'mode': mode.slug, 'clearBlankTaxRates': clearBlankTaxRates},
      cancelToken: cancelToken,
      // A thousand rows take as long as they take. The client's 30-second
      // receive timeout turned a long import into "the network did not
      // answer", which reads as a failure after the server had already
      // written every row. Reading a file has no deadline; the screen shows
      // progress and offers a cancel instead.
      options: Options(
        contentType: 'multipart/form-data',
        sendTimeout: Duration.zero,
        receiveTimeout: Duration.zero,
      ),
    );
    return ImportReport(Map<String, dynamic>.from(response.data ?? const {}));
  }

  Future<Map<String, dynamic>> backupSummary() async {
    final response = await _dio.get<Map<String, dynamic>>('/backup/summary');
    return Map<String, dynamic>.from(response.data ?? const {});
  }

  /// Reads a backup file without touching anything.
  Future<Map<String, dynamic>> inspectBackup(PickedFile file) async {
    final response = await _dio.post<Map<String, dynamic>>(
      '/backup/inspect',
      data: FormData.fromMap({
        'file': MultipartFile.fromBytes(file.bytes, filename: file.name),
      }),
      // A 40 MB file on a slow PC: reading and checking it is not a 30 second
      // job, and there is no honest upper bound to put on it. Waiting has no
      // deadline; the screen shows progress and offers a cancel.
      options: Options(
        contentType: 'multipart/form-data',
        sendTimeout: Duration.zero,
        receiveTimeout: Duration.zero,
      ),
    );
    return Map<String, dynamic>.from(response.data ?? const {});
  }

  /// Puts a backup back. [replace] is required when the company holds data.
  Future<Map<String, dynamic>> restoreBackup(
    PickedFile file, {
    required bool replace,
  }) async {
    final response = await _dio.post<Map<String, dynamic>>(
      '/backup/restore',
      data: FormData.fromMap({
        'file': MultipartFile.fromBytes(file.bytes, filename: file.name),
      }),
      queryParameters: {'replace': replace},
      // The restore runs as one database transaction on the PC itself; a large
      // file takes as long as it takes, and a deadline only guarantees the
      // person is told the restore failed while it is still running.
      options: Options(
        contentType: 'multipart/form-data',
        sendTimeout: Duration.zero,
        receiveTimeout: Duration.zero,
      ),
    );
    return Map<String, dynamic>.from(response.data ?? const {});
  }
}

final dataServiceProvider = Provider<DataService>(
  (ref) => DataService(ref.read(apiClientProvider).raw),
);

/// Full-database backups: the whole PostgreSQL archive, for disasters.
final backupSaveTargetProvider = Provider<Future<BackupSaveTarget?> Function()>(
  (ref) => chooseBackupSaveTarget,
);

class FullBackupService {
  FullBackupService(this._dio);

  final Dio _dio;

  static const _path = '/backup/full';

  /// What this machine can do, and whether a restore is running right now.
  Future<Map<String, dynamic>> capabilities() async {
    final response = await _dio.get<Map<String, dynamic>>(
      '$_path/capabilities',
    );
    return Map<String, dynamic>.from(response.data ?? const {});
  }

  Future<List<Map<String, dynamic>>> list() async {
    final response = await _dio.get<List<dynamic>>(_path);
    return (response.data ?? const [])
        .whereType<Map>()
        .map((e) => Map<String, dynamic>.from(e))
        .toList(growable: false);
  }

  Future<Map<String, dynamic>> create() async {
    // A full pg_dump plus its read-back validation legitimately takes
    // longer than the client's ordinary 30-second receive timeout; with
    // the default, the request was aborted on the client while the server
    // was still working, which looked like a backup that hangs forever.
    final response = await _dio.post<Map<String, dynamic>>(
      '$_path/database-archive',
      options: Options(receiveTimeout: const Duration(minutes: 15)),
    );
    return Map<String, dynamic>.from(response.data ?? const {});
  }

  Future<Uint8List> downloadBytes(String name) async {
    final response = await _dio.get<List<int>>(
      '$_path/${Uri.encodeComponent(name)}/download',
      options: Options(responseType: ResponseType.bytes, receiveTimeout: const Duration(minutes: 15)),
    );
    final bytes = Uint8List.fromList(response.data ?? const []);
    validateDownloadedFile(bytes, name);
    return bytes;
  }

  Future<void> delete(String name) =>
      _dio.delete<dynamic>('$_path/${Uri.encodeComponent(name)}');

  /// Reads a database archive back and reports what is inside it.
  Future<Map<String, dynamic>> verify(String name) async {
    final response = await _dio.post<Map<String, dynamic>>(
      '$_path/${Uri.encodeComponent(name)}/verify',
      options: Options(receiveTimeout: const Duration(minutes: 10)),
    );
    return Map<String, dynamic>.from(response.data ?? const {});
  }

  /// Restores the whole database from a file on the server or an upload.
  ///
  /// [confirm] must be true — the screen makes the person type the
  /// confirmation before it sends this.
  Future<Map<String, dynamic>> restore({
    PickedFile? file,
    String? fileName,
    required bool confirm,
  }) async {
    final form = FormData.fromMap({
      if (file != null)
        'file': MultipartFile.fromBytes(file.bytes, filename: file.name),
      'fileName': ?fileName,
      'confirm': confirm,
    });
    final response = await _dio.post<Map<String, dynamic>>(
      '$_path/restore',
      data: form,
      queryParameters: {'confirm': confirm},
      // Uploading an archive and restoring it (rehearsal + safety copy +
      // restore + checks) is the longest operation in the program.
      options: Options(
        contentType: 'multipart/form-data',
        sendTimeout: const Duration(minutes: 30),
        receiveTimeout: const Duration(minutes: 30),
      ),
    );
    return Map<String, dynamic>.from(response.data ?? const {});
  }
}

/// Complete system backups: one archive that holds the database, the uploaded
/// files, the settings, the licence *state* and a manifest with the SHA-256 of
/// every file — and the restore that puts it back.
///
/// This is a different system from the company JSON backup, and the screen
/// keeps them apart: a company backup restores one company's books, a system
/// backup restores the whole installation.
class SystemBackupService {
  SystemBackupService(this._dio);

  final Dio _dio;

  static const _path = '/backup/complete';

  /// What this machine can do, whether it may restore at all, and why not.
  Future<Map<String, dynamic>> capabilities() async {
    final response = await _dio.get<Map<String, dynamic>>(
      '$_path/capabilities',
    );
    return Map<String, dynamic>.from(response.data ?? const {});
  }

  /// The complete backups on the server.
  Future<List<Map<String, dynamic>>> list() async {
    final response = await _dio.get<List<dynamic>>(_path);
    return (response.data ?? const [])
        .whereType<Map>()
        .map((entry) => Map<String, dynamic>.from(entry))
        .toList(growable: false);
  }

  /// Takes a complete system backup.
  Future<Map<String, dynamic>> create() async {
    final response = await _dio.post<Map<String, dynamic>>(
      _path,
      // A dump plus reading every byte back to hash it takes longer than the
      // ordinary client timeout; the request is not the place to give up.
      options: Options(receiveTimeout: const Duration(minutes: 30)),
    );
    return Map<String, dynamic>.from(response.data ?? const {});
  }

  /// Reads an archive back and reports what is inside it.
  Future<Map<String, dynamic>> verify(String name) async {
    final response = await _dio.post<Map<String, dynamic>>(
      '$_path/${Uri.encodeComponent(name)}/verify',
      options: Options(receiveTimeout: const Duration(minutes: 10)),
    );
    return Map<String, dynamic>.from(response.data ?? const {});
  }

  /// Checks a chosen file before anything is restored.
  Future<Map<String, dynamic>> inspect(PickedFile file) async {
    final response = await _dio.post<Map<String, dynamic>>(
      '$_path/inspect',
      data: FormData.fromMap({
        'file': MultipartFile.fromBytes(file.bytes, filename: file.name),
      }),
      options: Options(
        contentType: 'multipart/form-data',
        sendTimeout: const Duration(minutes: 30),
        receiveTimeout: const Duration(minutes: 30),
      ),
    );
    return Map<String, dynamic>.from(response.data ?? const {});
  }

  /// Restores a complete backup. [confirmPhrase] must be the word RESTORE:
  /// the server refuses anything else, deliberately.
  Future<Map<String, dynamic>> restore({
    PickedFile? file,
    String? fileName,
    required bool confirm,
    String confirmPhrase = 'RESTORE',
  }) async {
    final form = FormData.fromMap({
      if (file != null)
        'file': MultipartFile.fromBytes(file.bytes, filename: file.name),
      'fileName': ?fileName,
      'confirm': confirm,
      'confirmPhrase': confirmPhrase,
    });
    final response = await _dio.post<Map<String, dynamic>>(
      '$_path/restore',
      data: form,
      options: Options(
        contentType: 'multipart/form-data',
        sendTimeout: const Duration(minutes: 30),
        receiveTimeout: const Duration(minutes: 60),
      ),
    );
    return Map<String, dynamic>.from(response.data ?? const {});
  }

  /// How the restore is going, and whether one was interrupted.
  Future<Map<String, dynamic>> status() async {
    final response = await _dio.get<Map<String, dynamic>>('$_path/status');
    return Map<String, dynamic>.from(response.data ?? const {});
  }

  /// Puts the safety backup back after an interrupted restore.
  Future<Map<String, dynamic>> resumeRecovery() async {
    final response = await _dio.post<Map<String, dynamic>>(
      '$_path/recovery/resume',
      options: Options(receiveTimeout: const Duration(minutes: 60)),
    );
    return Map<String, dynamic>.from(response.data ?? const {});
  }

  Future<void> delete(String name) =>
      _dio.delete<dynamic>('$_path/${Uri.encodeComponent(name)}');
}

final systemBackupServiceProvider = Provider<SystemBackupService>(
  (ref) => SystemBackupService(ref.read(apiClientProvider).raw),
);

final fullBackupServiceProvider = Provider<FullBackupService>(
  (ref) => FullBackupService(ref.read(apiClientProvider).raw),
);

/// Turns whatever was thrown into something worth reading.
///
/// Preserve the transport status and do not render an arbitrary response body.
/// Known business rules may be translated; unknown internals stay hidden.
String describeApiError(Object error, {bool isArabic = false}) {
  final status = error is DioException ? error.response?.statusCode : null;
  if (error is DioException) {
    final detail = _detailOf(error.response?.data);
    if (detail != null) {
      final body = error.response?.data;
      final raw = body is Map ? (body['errorCode'] ?? body['code']) : null;
      final code = raw is String && RegExp(r'^[A-Z0-9_]{3,64}$').hasMatch(raw)
          ? raw
          : null;
      // The code travels with the sentence, so a reviewed Arabic template is
      // found for it. When there is none, the code and the HTTP status are
      // printed so that a screenshot of the screen is enough to find the cause.
      final message = _safeMessage(
        ApiFailure(detail, statusCode: status, code: code),
        status,
        isArabic,
      );
      final label = isArabic ? 'رمز المساعدة' : 'Support code';
      if (message.contains(label) || status == 401 || status == 403) return message;
      final reference = [
        ?code,
        if (status != null) 'HTTP $status',
      ].join(' / ');
      return reference.isEmpty ? message : '$message\n$label: $reference';
    }
    switch (error.type) {
      case DioExceptionType.connectionTimeout:
      case DioExceptionType.receiveTimeout:
      case DioExceptionType.sendTimeout:
        return isArabic
            ? 'استغرق الخادم وقتًا أطول من المتوقع للرد. انتظر قليلًا ثم أعد المحاولة.'
            : 'The server took too long to answer. Try again.';
      case DioExceptionType.connectionError:
        return isArabic
            ? 'تعذّر الاتصال بالخادم. تأكد من أن البرنامج يعمل ثم أعد المحاولة.'
            : 'The server could not be reached. Check that it is running.';
      default:
        break;
    }
  }
  if (error is DownloadFailure) {
    return _safeMessage(ApiFailure(error.message, statusCode: error.statusCode), error.statusCode, isArabic);
  }
  return _safeMessage(error, status, isArabic);
}

String? _detailOf(Object? data) {
  if (data is Map) {
    for (final key in const ['detail', 'message', 'error']) {
      final value = data[key];
      if (value is String && value.trim().isNotEmpty) return value;
    }
  }
  return null;
}

/// The same resolver the central error dialog uses, so this administrative
/// screen cannot print a DTO field name or a stack frame either. It answers
/// in English because these panels are read by administrators next to the
/// server log.
String _safeMessage(Object raw, int? status, bool isArabic) {
  final resolved = AppErrorMessageResolver(
    isArabic: isArabic,
  ).resolve(raw, statusCode: status);
  final business = resolved.businessMessage;
  if (business != null && business.trim().isNotEmpty) return business;
  if (isArabic) {
    return switch (resolved.reason) {
      AppErrorReason.network =>
        'تعذّر الاتصال بالخادم. تأكد من أن البرنامج يعمل ثم أعد المحاولة.',
      AppErrorReason.permission =>
        'ليست لديك صلاحية لتنفيذ هذه العملية. اطلب من مدير النظام منحك الصلاحية ثم أعد المحاولة.',
      AppErrorReason.notFound =>
        'تعذّر العثور على السجل المطلوب. حدّث الشاشة ثم أعد المحاولة.',
      AppErrorReason.conflict =>
        'تغيّر هذا السجل أثناء عملك عليه. حدّث الشاشة ثم أعد المحاولة.',
      AppErrorReason.invalidInput =>
        'البيانات المرسلة غير صالحة، ولم يتغير شيء. راجع الملف أو الحقول ثم أعد المحاولة، وإن تكررت المشكلة فأرسل لنا صورة الشاشة.',
      AppErrorReason.sessionExpired =>
        'انتهت الجلسة. سجّل الدخول من جديد ثم أعد المحاولة.',
      AppErrorReason.server =>
        'تعذّر على الخادم إكمال الطلب. أعد المحاولة بعد قليل، وإن تكرر ذلك فأرسل لنا صورة الشاشة.',
      AppErrorReason.unknown =>
        'تعذّر إكمال العملية. أعد المحاولة، وإن تكرر ذلك فأرسل لنا صورة الشاشة.',
    };
  }
  return switch (resolved.reason) {
    AppErrorReason.network =>
      'The server could not be reached. Check that it is running.',
    AppErrorReason.permission =>
      'You do not have permission to do this.',
    AppErrorReason.notFound => 'The record could not be found.',
    AppErrorReason.conflict =>
      'This record changed while you were working on it. Reload and try again.',
    AppErrorReason.invalidInput => 'The submitted data is not valid.',
    AppErrorReason.sessionExpired => 'The session has expired. Sign in again.',
    AppErrorReason.server => 'The server failed while handling the request.',
    AppErrorReason.unknown => 'The operation could not be completed.',
  };
}

/// What this installation can produce.
///
/// A PDF needs a browser on the server to lay out Arabic. Where there is none,
/// the PDF button is not shown at all rather than shown and then failing - and
/// the print button, which always works, says how to get the same file.
class ExportCapabilities {
  const ExportCapabilities({
    required this.formats,
    required this.pdfOnTheServer,
  });

  final List<String> formats;
  final bool pdfOnTheServer;

  static const ExportCapabilities unknown = ExportCapabilities(
    formats: ['xlsx', 'csv'],
    pdfOnTheServer: false,
  );

  factory ExportCapabilities.from(Map<String, dynamic> data) {
    return ExportCapabilities(
      formats: (data['formats'] as List? ?? const ['xlsx', 'csv'])
          .map((value) => '$value')
          .toList(),
      pdfOnTheServer: data['pdfOnTheServer'] == true,
    );
  }
}

/// Asked once when the app starts; the answer does not change while it runs.
final exportCapabilitiesProvider = FutureProvider<ExportCapabilities>((
  ref,
) async {
  try {
    final response = await ref
        .read(apiClientProvider)
        .raw
        .get<Map<String, dynamic>>('/exports/capabilities');
    return ExportCapabilities.from(
      Map<String, dynamic>.from(response.data ?? const {}),
    );
  } catch (_) {
    // A server that cannot answer is a server that cannot make a PDF.
    return ExportCapabilities.unknown;
  }
});

/// What the company holds right now, for the backup screen's summary.
final backupSummaryProvider = FutureProvider<Map<String, dynamic>>(
  (ref) => ref.read(dataServiceProvider).backupSummary(),
);
