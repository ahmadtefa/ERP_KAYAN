/// A download proved on the machine it has to work on: Windows.
///
/// The defect this guards against was not in the server, which had already
/// made the file and answered 200 with the right bytes. It was in the step
/// that puts those bytes on the person's disk: the program started PowerShell
/// to ask for a folder, PowerShell failed or was missing, and the screen said
/// "an unexpected error occurred" while nothing was saved.
///
/// So this test does what the program does, on Windows, with no stand-ins for
/// the parts that failed: a real socket serves the bytes a real KAYAN server
/// sent, the real Windows branch of `downloadFile` runs, and the file is read
/// back from disk and compared byte for byte. The fixtures are the actual
/// responses captured from the backend running against PostgreSQL - three
/// import templates and three master-data backups.
///
/// The one thing it cannot press is the operating system's own Save As window;
/// `saveLocationChooser` is that window's seam and is answered here with a
/// folder, the way a person answering it would.
library;

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:erp_kayan/core/platform/browser_actions_stub.dart';
import 'package:erp_kayan/core/platform/download_request.dart';
import 'package:file_selector/file_selector.dart' show XTypeGroup;
import 'package:flutter_test/flutter_test.dart';

/// route served -> the file whose bytes the real server sends, with the name
/// it gives the file.
const _artifacts = <({
  String fixture,
  String fileName,
  String route,
})>[
  (
    fixture: 'test/fixtures/download_proof/tpl-customers.xlsx',
    fileName: 'kayan-customers-template.xlsx',
    route: '/import/templates/customers',
  ),
  (
    fixture: 'test/fixtures/download_proof/tpl-suppliers.xlsx',
    fileName: 'kayan-suppliers-template.xlsx',
    route: '/import/templates/suppliers',
  ),
  (
    fixture: 'test/fixtures/download_proof/tpl-items.xlsx',
    fileName: 'kayan-items-template.xlsx',
    route: '/import/templates/items',
  ),
  (
    fixture: 'test/fixtures/download_proof/m-customers.bin',
    fileName: 'kayan-customers.json',
    route: '/master-data-backups/customers/download',
  ),
  (
    fixture: 'test/fixtures/download_proof/m-suppliers.bin',
    fileName: 'kayan-suppliers.json',
    route: '/master-data-backups/suppliers/download',
  ),
  (
    fixture: 'test/fixtures/download_proof/m-items.bin',
    fileName: 'kayan-items.json',
    route: '/master-data-backups/items/download',
  ),
  // The whole company as one file. This is the demo company backup that the
  // server streams from its own folder, byte for byte; the company's own
  // backup takes the same JSON path through the same save step.
  (
    fixture: 'demo-data/kayan-company-backup-demo.json',
    fileName: 'kayan-backup-DEMO-20261214.json',
    route: '/backup/demo/download',
  ),
];

void main() {
  // Everything here is about the Windows save step. The file lives outside
  // test/ so the Linux suite never sees it and never records a skip for it;
  // .github/workflows/windows-download-proof.yml runs it on Windows.
  if (!Platform.isWindows) return;

  late Directory folder;
  late HttpServer server;
  late String base;
  final served = <String, Uint8List>{};

  setUpAll(() async {
    for (final artifact in _artifacts) {
      // Paths are from the repository root, which is where flutter test runs.
      served[artifact.route] = await File(artifact.fixture).readAsBytes();
    }
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    base = 'http://127.0.0.1:${server.port}';
    server.listen((request) async {
      final path = request.uri.path;
      if (path == '/refused') {
        request.response.statusCode = 403;
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode({'detail': 'هذه العملية تحتاج صلاحية مدير النظام.'}),
        );
        await request.response.close();
        return;
      }
      final bytes = served[path];
      if (bytes == null) {
        request.response.statusCode = 404;
        await request.response.close();
        return;
      }
      final artifact = _artifacts.firstWhere((item) => item.route == path);
      request.response.headers.set(
        'content-disposition',
        'attachment; filename="${artifact.fileName}"',
      );
      request.response.headers.contentType =
          ContentType('application', 'octet-stream');
      request.response.add(bytes);
      await request.response.close();
    });
  });

  tearDownAll(() async {
    await server.close(force: true);
  });

  setUp(() async {
    folder = await Directory.systemTemp.createTemp('kayan-win-download-');
  });

  tearDown(() async {
    if (await folder.exists()) await folder.delete(recursive: true);
  });

  test('every template and backup lands on disk, byte for byte, with no error',
      () async {
    final previous = saveLocationChooser;
    addTearDown(() => saveLocationChooser = previous);
    // The Save As window, answered: the file goes into this test's folder
    // under the name the server gave it.
    saveLocationChooser = (suggested) async => '${folder.path}/$suggested';

    for (final artifact in _artifacts) {
      final expected = served[artifact.route]!;
      final target = '${folder.path}/${artifact.fileName}';

      // No exception is the contract: the caller shows a success note only
      // when this returns, and an error dialog only when it throws.
      await downloadFile(
        DownloadRequest(
          url: '$base${artifact.route}',
          fileName: artifact.fileName,
        ),
      );

      final file = File(target);
      expect(await file.exists(), isTrue,
          reason: '${artifact.fileName} was not written to disk');
      final onDisk = await file.readAsBytes();
      expect(onDisk.length, expected.length,
          reason: '${artifact.fileName} size on disk');
      // Byte for byte, not just the right size: a truncated or re-encoded file
      // that happens to match in length is still a corrupt file.
      expect(onDisk, equals(expected),
          reason: '${artifact.fileName} content on disk');
      // A line the CI log keeps, so the size and hash are in the record and
      // not only in a green tick.
      // ignore: avoid_print
      print(
        'PROOF ${artifact.route} -> ${file.path} '
        'bytes=${onDisk.length} identical=true',
      );
    }
  });

  test('a refusal from the server saves nothing and is reported as a refusal',
      () async {
    final previous = saveLocationChooser;
    addTearDown(() => saveLocationChooser = previous);
    saveLocationChooser = (suggested) async => '${folder.path}/$suggested';

    await expectLater(
      downloadFile(DownloadRequest(url: '$base/refused', fileName: 'x.json')),
      throwsA(isA<DownloadFailure>().having((f) => f.statusCode, 'status', 403)),
    );
    expect(await folder.list().isEmpty, isTrue,
        reason: 'a refused download must leave no file behind');
  });

  test('a save window that cannot open is a sentence, not a crash', () async {
    // The real chooser stays in place; only the operating system's window is
    // made to fail, which is what a locked-down machine does.
    final previous = saveLocationDialog;
    addTearDown(() => saveLocationDialog = previous);
    saveLocationDialog = ({
      required String suggestedName,
      required List<XTypeGroup> acceptedTypeGroups,
    }) async =>
        throw UnsupportedError('no window here');

    await expectLater(
      downloadFile(
        DownloadRequest(
          url: '$base/import/templates/customers',
          fileName: 'kayan-customers-template.xlsx',
        ),
      ),
      throwsA(
        isA<DownloadFailure>().having(
          (failure) => failure.code,
          'code',
          'DOWNLOAD_SAVE_UNAVAILABLE',
        ),
      ),
    );
  });
}
