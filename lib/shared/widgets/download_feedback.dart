import 'package:dio/dio.dart';
import 'package:flutter/material.dart';

import '../../core/error/failure.dart';
import '../../core/platform/browser_actions.dart';
import '../extensions/l10n_extension.dart';
import 'app_error_dialog.dart';

/// How the program hands a file to the platform, and how it opens a page for
/// printing.
///
/// These are the two places a test cannot reach on its own: one needs a server
/// and a browser, the other needs a browser. A test replaces them so it can see
/// the address a button asked for, and what the screen says afterwards, without
/// pretending a file was saved.
@visibleForTesting
Future<String?> Function(DownloadRequest request) downloadFileHandler = downloadFile;

@visibleForTesting
Future<void> Function(String url) openInNewTabHandler = openInNewTab;

/// Fetches a file and says what happened.
///
/// Every download in the program goes through here, so none of them can
/// claim success before the bytes are on their way: the future only
/// completes once the platform has handed the file over, and a refusal from
/// the server is shown as the server worded it.
///
/// The [onStart] and [onDone] callbacks let the button that started this
/// show that it is working, which is the difference between "nothing
/// happened" and "wait a moment" on a slow machine.
/// Returns whether the file was handed over, so a caller with a second way to
/// produce the same document can take it instead of leaving the person with an
/// error and no file. [reportErrors] is false when the caller will say what
/// happened itself.
Future<bool> runDownload(
  BuildContext context,
  Future<DownloadRequest> request, {
  VoidCallback? onStart,
  VoidCallback? onDone,
  bool reportErrors = true,
}) async {
  onStart?.call();
  try {
    final saved = await downloadFileHandler(await request);
    if (!context.mounted) return true;
    // A saved file is worth nothing if the person cannot find it: the note says
    // where it went and carries the way to the folder, instead of "the file is
    // downloading" and a hunt through the machine.
    _saySaved(context, saved ?? context.l10n.downloadStarted);
    return true;
  } catch (error) {
    if (context.mounted && reportErrors) {
      _say(context, _classify(error), isError: true);
    }
    return false;
  } finally {
    onDone?.call();
  }
}

/// Opens a print page in a new tab, and says so.
///
/// It says so only after the page has actually been handed to a browser. On a
/// desktop with no browser installed, or where policy forbids starting one,
/// [openInNewTab] fails and the reason is shown here instead of a success
/// note for something that never happened.
Future<bool> runPrint(
  BuildContext context,
  Future<String> link, {
  VoidCallback? onStart,
  VoidCallback? onDone,
}) async {
  onStart?.call();
  try {
    final url = await link;
    await openInNewTabHandler(url);
    if (!context.mounted) return true;
    _say(context, context.l10n.printOpened, isError: false);
    return true;
  } catch (error) {
    if (!context.mounted) return false;
    _say(context, _classify(error), isError: true);
    return false;
  } finally {
    onDone?.call();
  }
}

Object _classify(Object error) {
  if (error is DownloadFailure) {
    return ApiFailure(
      error.message,
      statusCode: error.statusCode,
      code: error.code,
    );
  }
  if (error is DioException) {
    return ApiFailure(_message(error), statusCode: error.response?.statusCode);
  }
  return error;
}

/// Extract a candidate sentence only for the resolver; it is not trusted
/// or displayed without classification.
String _message(Object error) {
  if (error is DownloadFailure) return error.message;
  if (error is DioException) {
    final data = error.response?.data;
    if (data is Map && data['detail'] is String) {
      return data['detail'] as String;
    }
    if (error.type == DioExceptionType.connectionError) {
      return 'تعذّر الوصول للخادم. تأكد إن البرنامج شغال وأعد المحاولة.';
    }
  }
  return error.toString();
}

void _saySaved(BuildContext context, String where) {
  final arabic = Localizations.localeOf(context).languageCode == 'ar';
  final saved = where.contains(RegExp(r'[\\/]'));
  final messenger = ScaffoldMessenger.of(context);
  messenger.showSnackBar(
    SnackBar(
      content: Row(
        children: [
          const Icon(Icons.download_done_outlined, size: 20),
          const SizedBox(width: 8),
          Expanded(child: Text(saved ? (arabic ? 'اتحفظ في $where' : 'Saved to $where') : where)),
        ],
      ),
      duration: const Duration(seconds: 8),
      behavior: SnackBarBehavior.floating,
      action: saved
          ? SnackBarAction(
              label: arabic ? 'افتح المجلد' : 'Open folder',
              onPressed: () => revealInFolder(where),
            )
          : null,
    ),
  );
}

void _say(BuildContext context, Object message, {required bool isError}) {
  // A failed download is an error: it is not a note to glance at on the way
  // to something else, and its reason (no permission, server unreachable)
  // has to be read. Successes stay as a light note at the bottom.
  if (isError) {
    showAppError(context, message);
    return;
  }
  assert(message is String, 'Success messages must be strings');
  final scheme = Theme.of(context).colorScheme;
  ScaffoldMessenger.of(context).showSnackBar(
    SnackBar(
      content: Row(
        children: [
          Icon(
            isError ? Icons.error_outline : Icons.download_done_outlined,
            color: isError
                ? scheme.onErrorContainer
                : scheme.onPrimaryContainer,
            size: 20,
          ),
          const SizedBox(width: 8),
          Expanded(child: Text(message is String ? message : '')),
        ],
      ),
      backgroundColor: isError
          ? scheme.errorContainer
          : scheme.primaryContainer,
      duration: Duration(seconds: isError ? 10 : 4),
      behavior: SnackBarBehavior.floating,
    ),
  );
}
