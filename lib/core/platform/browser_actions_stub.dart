/// Used when the program is built for something that is not a browser.
///
/// A print page opens in the machine's own browser - the address already
/// carries everything the server needs - and choosing or saving a file uses
/// the operating system's own dialogs, through the same `file_selector`
/// plugin the rest of the program already depends on.
///
/// A download is fetched by the program itself, so a refusal from the server
/// is reported on the screen that asked for the file instead of turning into
/// an error page nobody asked for.
library;

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:file_selector/file_selector.dart';
import 'package:flutter/foundation.dart' show visibleForTesting;

import 'download_request.dart';
import 'file_type_filter.dart';
import 'picked_file.dart';

/// Opens [url] in the machine's default browser.
///
/// The browser then shows the print page and its print dialogue. The server
/// listens on this machine, so the browser can reach the address as-is.
///
/// It finishes only once the browser has been started, and fails with a
/// sentence the person can act on when it cannot be. Saying "the print page
/// opened" before that is how a print button comes to look broken.
Future<void> openInNewTab(String url) => _openInBrowser(url);

/// Checks the server really has the file, saves it where the person says, and
/// only then reports success.
///
/// The save location comes from the operating system's own dialog, which is
/// the only place a person can choose a folder, a name, and whether to replace
/// what is there. It used to be opened by starting PowerShell and reading the
/// path it printed; a machine where that program is missing, blocked by
/// policy, or simply slow enough to be killed produced an "unexpected error"
/// after a download that had already succeeded - with nothing saved and
/// nothing to read. The dialog is now the platform's own, so there is no
/// second program between the person and their file.
Future<String?> downloadFile(DownloadRequest request) async {
  final uri = Uri.tryParse(request.url);
  if (uri == null) {
    throw const DownloadFailure('عنوان الملف غير صالح.');
  }

  final client = HttpClient();
  try {
    final httpRequest = await client.getUrl(uri);
    final response = await httpRequest.close();
    if (Platform.isWindows) {
      // Windows desktop must let the user choose the actual destination;
      // handing the URL to a browser silently picks that browser's Downloads
      // folder and is not equivalent to saving the file in KAYAN.
      final bytes = await response.fold<BytesBuilder>(
        BytesBuilder(copy: false),
        (builder, chunk) => builder..add(chunk),
      );
      final payload = bytes.takeBytes();
      if (response.statusCode < 200 || response.statusCode >= 300) {
        final body = utf8.decode(payload, allowMalformed: true);
        throw DownloadFailure(
          _reasonFrom(body, response.statusCode),
          statusCode: response.statusCode,
        );
      }
      final disposition = response.headers.value('content-disposition');
      final fromHeader = disposition == null
          ? null
          : RegExp(r'filename="?([^";]+)"?').firstMatch(disposition)?.group(1);
      final suggested = _safeFileName(
        request.fileName ??
            fromHeader ??
            (uri.pathSegments.isNotEmpty ? uri.pathSegments.last : 'download.pdf'),
      );
      // A success status is not yet a file: an address that missed the API
      // is answered with the web app's page, and that page must never be
      // saved under a .pdf or .xlsx name.
      validateDownloadedFile(payload, suggested);
      final path = await saveLocationChooser(suggested);
      if (path == null) {
        throw const DownloadFailure(
          'ما لقيناش مكان نحفظ فيه الملف على الجهاز.',
          code: 'DOWNLOAD_SAVE_UNAVAILABLE',
        );
      }
      await writeDownloadedFile(bytes: payload, path: path);
      return path;
    }
    if (response.statusCode >= 400) {
      final body = await response
          .transform(const Utf8Decoder(allowMalformed: true))
          .take(2000)
          .join();
      throw DownloadFailure(
        _reasonFrom(body, response.statusCode),
        statusCode: response.statusCode,
      );
    }
    // The file itself is the browser's job on non-Windows desktop; this
    // socket has said all it needed to.
    final socket = await response.detachSocket();
    socket.destroy();
  } on DownloadFailure {
    rethrow;
  } on SocketException catch (error) {
    throw DownloadFailure(
      'تعذّر الوصول للخادم: ${error.message}',
      code: 'DOWNLOAD_SERVER_UNREACHABLE',
    );
  } on Object catch (error) {
    // Everything else that can go wrong between the button and the disk - a
    // refused connection, a certificate the machine does not accept, a folder
    // it may not write to, a save dialogue the system refuses to open - used to
    // reach the screen as a raw exception, and the screen answered it with
    // «لم تكتمل العملية بسبب خطأ غير متوقع». That sentence is true and useless:
    // it names neither the step nor the reason, and the shop reported it as
    // «مش بتم العملية» twice. The failure keeps its own words now.
    throw DownloadFailure(
      'ما اتنزّلش الملف بسبب خطأ على الجهاز ($error).',
      code: 'DOWNLOAD_FAILED',
    );
  } finally {
    client.close(force: true);
  }

  await _openInBrowser(request.url);
  return null;
}

/// Asks the operating system where the file should go.
///
/// Returns null when the person closed the dialogue without choosing, which is
/// how one changes their mind. A dialogue that could not be opened at all is
/// reported in words the person can act on, never as an unexpected error: the
/// download itself has already succeeded at this point, and the only thing
/// missing is somewhere to put it.
@visibleForTesting
Future<String?> Function(String suggestedName) saveLocationChooser = _downloadsPath;

/// Joins two path parts with the separator this machine uses.
String _join(String folder, String name) =>
    folder.endsWith(Platform.pathSeparator) ? '$folder$name' : '$folder${Platform.pathSeparator}$name';

/// Where a downloaded file goes: the person's own Downloads folder, under the
/// name the server gave it, with a number added if that name is taken.
///
/// It used to be a «حفظ باسم» window, and that window was one of the ways a
/// download died: a machine where the dialogue could not open answered the
/// button with an error and nothing on disk, and the shop reported it twice as
/// «مش بتم العملية». Every accounting program saves to Downloads and says where
/// the file went; this now does the same, so no download depends on a window
/// the operating system may refuse to draw.
Future<String?> _downloadsPath(String suggestedName) async {
  final safe = _safeFileName(suggestedName);
  final candidates = <String>[
    if ((Platform.environment['USERPROFILE'] ?? '').isNotEmpty)
      _join(Platform.environment['USERPROFILE']!, 'Downloads'),
    if ((Platform.environment['HOME'] ?? '').isNotEmpty) _join(Platform.environment['HOME']!, 'Downloads'),
  ];
  String? folder;
  for (final candidate in candidates) {
    try {
      await Directory(candidate).create(recursive: true);
      folder = candidate;
      break;
    } on FileSystemException {
      continue;
    }
  }
  folder ??= Directory.systemTemp.path;
  var path = _join(folder, safe);
  final dot = safe.lastIndexOf('.');
  final stem = dot > 0 ? safe.substring(0, dot) : safe;
  final extension = dot > 0 ? safe.substring(dot) : '';
  for (var attempt = 2; File(path).existsSync() && attempt < 1000; attempt += 1) {
    path = _join(folder, '$stem-$attempt$extension');
  }
  return path;
}

/// Shows a saved file in the machine's own file window, with the file selected.
///
/// The button that says "the file is here" has to be able to open the folder it
/// names; a message with no way to reach the file is the same dead end as an
/// error.
Future<void> revealInFolder(String path) async {
  try {
    if (Platform.isWindows) {
      await Process.run('explorer.exe', ['/select,', path]);
      return;
    }
    if (Platform.isMacOS) {
      await Process.run('open', ['-R', path]);
      return;
    }
    await Process.run('xdg-open', [File(path).parent.path]);
  } on Object {
    // Nothing to add: the file is already saved, and the person can open the
    // folder themselves from the message.
  }
}

/// The platform's own Save As window. Kept behind its own seam so a test can
/// make it fail the way a locked-down machine does, and still see the sentence
/// written for that failure instead of the raw exception.
@visibleForTesting
Future<String?> Function({
  required String suggestedName,
  required List<XTypeGroup> acceptedTypeGroups,
}) saveLocationDialog = _showSaveLocationDialog;

/// The path of a file the person chose, without reading it.
///
/// A complete backup can be gigabytes, so the restore opens the file itself and
/// only needs where it is. This is the desktop build: the system's own dialogue
/// answers with a real path. Cancelling returns null - the normal way to change
/// one's mind - and a dialogue that cannot open throws, so the screen can say
/// so instead of going quiet.
Future<String?> pickFilePath({List<String> extensions = const []}) async {
  final accepted = normalizeFileExtensions(extensions);
  final XFile? file;
  try {
    file = await openFile(
      acceptedTypeGroups: accepted.isEmpty
          ? const <XTypeGroup>[]
          : <XTypeGroup>[
              XTypeGroup(label: 'نسخة كيان الاحتياطية / KAYAN backup', extensions: accepted),
            ],
    );
  } on Object catch (error) {
    throw StateError(
      'The file window could not be opened on this computer: $error',
    );
  }
  final path = file?.path;
  return path == null || path.isEmpty ? null : path;
}

Future<String?> _showSaveLocationDialog({
  required String suggestedName,
  required List<XTypeGroup> acceptedTypeGroups,
}) async {
  final location = await getSaveLocation(
    suggestedName: suggestedName,
    acceptedTypeGroups: acceptedTypeGroups,
  );
  return location?.path;
}

/// Writes what the server sent, then confirms the file is really there.
///
/// The write returning means the operating system accepted the whole buffer,
/// so a file that exists is a saved file. Reading its size back is a second
/// question that can fail for reasons that have nothing to do with the
/// download - a virus scanner holding a file it has just seen, a folder on a
/// network share - and turning that into an error after the person already has
/// their file is worse than saying nothing. A size that is readable and wrong
/// is still reported: that is a corrupt file, and it has to be said.
@visibleForTesting
Future<void> writeDownloadedFile({
  required List<int> bytes,
  required String path,
}) async {
  final file = File(path);
  await file.writeAsBytes(bytes, flush: true);
  await verifySavedFile(path, bytes.length);
}

/// Null when the file on disk holds exactly what was written, a sentence when
/// it does not, and nothing at all when the size cannot be read.
@visibleForTesting
Future<void> verifySavedFile(String path, int expectedBytes) async {
  final int onDisk;
  try {
    onDisk = await File(path).length();
  } on FileSystemException {
    // The bytes are written; only the size query failed.
    return;
  }
  if (onDisk == expectedBytes) return;
  throw const DownloadFailure(
    'الملف اتحفظ، بس حجمه مش مطابق للّي الخادم بعته. افتحه واتأكد، أو نزّله تاني في فولدر مختلف.',
    code: 'DOWNLOAD_SAVE_SIZE_MISMATCH',
  );
}

String _safeFileName(String name) {
  final cleaned = name
      .replaceAll(RegExp(r'[<>:"/\\|?*\x00-\x1F]'), '_')
      .trim();
  return cleaned.isEmpty ? 'download.pdf' : cleaned;
}

/// The server's own explanation, when it sent one (RFC 9457 `detail`).
String _reasonFrom(String body, int status) {
  try {
    final decoded = jsonDecode(body);
    if (decoded is Map && decoded['detail'] is String) {
      return decoded['detail'] as String;
    }
  } catch (_) {
    // Not JSON: the plain text will do.
  }
  final trimmed = body.trim();
  return trimmed.isEmpty
      ? 'The server would not send the file (HTTP $status).'
      : trimmed;
}

Future<void> _openInBrowser(String url) async {
  final Future<Process> started;
  if (Platform.isWindows) {
    // The documented Windows way to open a URL with the user's own browser,
    // with no shell involved and therefore no quoting traps in the address.
    started = Process.start(
      'rundll32',
      ['url.dll,FileProtocolHandler', url],
      mode: ProcessStartMode.detached,
    );
  } else if (Platform.isMacOS) {
    started = Process.start('open', [url], mode: ProcessStartMode.detached);
  } else {
    started = Process.start('xdg-open', [url], mode: ProcessStartMode.detached);
  }
  // A machine with no browser, or a policy that forbids starting one, used to
  // be swallowed here - the button said the page had opened and nothing had.
  // The caller shows this as an error instead.
  try {
    await started;
  } catch (_) {
    throw const DownloadFailure(
      'تعذّر فتح متصفح على الجهاز. ثبّت متصفحًا، أو اجعله المتصفح الافتراضي، وبعدها أعد المحاولة.',
    );
  }
}

/// Asks the person for a spreadsheet or a backup file.
///
/// The system's own dialogue, the same plugin the rest of the program uses to
/// choose a picture or a company logo. Cancellation returns null - the normal
/// way to change one's mind - and only a real failure to read the chosen file
/// throws.
Future<PickedFile?> pickFile({List<String> extensions = const []}) async {
  final accepted = normalizeFileExtensions(extensions);
  final XFile? file;
  try {
    file = await openFile(
      acceptedTypeGroups: accepted.isEmpty
          ? const <XTypeGroup>[]
          : <XTypeGroup>[
              XTypeGroup(label: 'Supported files', extensions: accepted),
            ],
    );
  } on Object catch (error) {
    throw StateError(
      'The file window could not be opened on this computer: $error',
    );
  }
  if (file == null) return null;
  final name = file.name;
  final extension = name.contains('.') ? name.split('.').last.toLowerCase() : '';
  final mime = switch (extension) {
    'png' => 'image/png',
    'jpg' || 'jpeg' => 'image/jpeg',
    'webp' => 'image/webp',
    'xlsx' =>
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'csv' => 'text/csv',
    'json' => 'application/json',
    _ => 'application/octet-stream',
  };
  return PickedFile(
    name: name,
    bytes: await file.readAsBytes(),
    mimeType: mime,
  );
}
