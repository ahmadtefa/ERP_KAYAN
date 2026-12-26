import 'package:file_selector/file_selector.dart';
import 'package:url_launcher/url_launcher.dart';

import 'download_request.dart';
import 'picked_file.dart';

/// Opens a report, print view, or browser-served API file in the system browser.
///
/// Returns only once the launch has been answered, and throws when no browser
/// started - the same contract as the desktop stub the build actually uses.
Future<void> openInNewTab(String url) async {
  final launched = await launchUrl(
    Uri.parse(url),
    mode: LaunchMode.externalApplication,
  );
  if (!launched) {
    throw DownloadFailure(
      'تعذّر فتح متصفح على الجهاز، فمش ممكن تظهر الصفحة. ثبّت متصفحًا، أو افتح العنوان يدويًا.',
    );
  }
}

/// The path of a file the person chose, without reading it.
///
/// A complete backup can be gigabytes; reading one into memory to hand it to
/// the restore would be the wrong shape entirely. The restore opens the file
/// itself, on the machine, so all it needs is where the file is.
Future<String?> pickFilePath({List<String> extensions = const []}) async {
  final accepted = extensions
      .map((value) => value.startsWith('.') ? value.substring(1) : value)
      .where((value) => value.isNotEmpty)
      .toList(growable: false);
  final file = await openFile(
    acceptedTypeGroups: accepted.isEmpty
        ? const <XTypeGroup>[]
        : [XTypeGroup(label: 'نسخة كيان الاحتياطية / KAYAN backup', extensions: accepted)],
  );
  return file?.path;
}

/// Uses the native file picker on Windows/macOS/Linux and reads only the file
/// the user chose into memory for the existing upload/import flow.
Future<PickedFile?> pickFile({List<String> extensions = const []}) async {
  final accepted = extensions
      .map((value) => value.startsWith('.') ? value.substring(1) : value)
      .where((value) => value.isNotEmpty)
      .toList(growable: false);
  final file = await openFile(
    acceptedTypeGroups: accepted.isEmpty
        ? const <XTypeGroup>[]
        : [XTypeGroup(label: 'Supported files', extensions: accepted)],
  );
  if (file == null) return null;
  final name = file.name;
  final extension = name.contains('.')
      ? name.split('.').last.toLowerCase()
      : '';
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
