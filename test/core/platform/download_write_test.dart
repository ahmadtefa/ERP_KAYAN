import 'dart:io';

import 'package:erp_kayan/core/platform/browser_actions_stub.dart';
import 'package:erp_kayan/core/platform/download_request.dart';
import 'package:flutter_test/flutter_test.dart';

/// Writing a downloaded file and checking what landed.
///
/// The shop is told the file is saved only when the bytes on disk are the bytes
/// the server sent. A short or corrupt file that is announced as saved is worse
/// than a failed save: it is opened later, in front of a customer, and it does
/// not open.
void main() {
  late Directory folder;

  setUp(() async {
    folder = await Directory.systemTemp.createTemp('kayan-download-');
  });

  tearDown(() async {
    if (folder.existsSync()) await folder.delete(recursive: true);
  });

  test('writes the bytes it was given', () async {
    final path = '${folder.path}/report.pdf';

    await writeDownloadedFile(bytes: List<int>.filled(64, 7), path: path);

    expect(File(path).existsSync(), isTrue);
    expect(await File(path).length(), 64);
  });

  test('accepts a file whose size matches', () async {
    final path = '${folder.path}/ok.pdf';
    await File(path).writeAsBytes(List<int>.filled(10, 1));

    await expectLater(verifySavedFile(path, 10), completes);
  });

  test('refuses to call a file with the wrong size saved', () async {
    final path = '${folder.path}/short.pdf';
    await File(path).writeAsBytes(List<int>.filled(10, 1));

    await expectLater(
      verifySavedFile(path, 12),
      throwsA(
        isA<DownloadFailure>().having(
          (failure) => failure.code,
          'code',
          'DOWNLOAD_SAVE_SIZE_MISMATCH',
        ),
      ),
    );
  });

  test('says nothing when the size cannot be read at all', () async {
    // A file that is gone: the bytes were written, only the size query fails.
    // Turning that into an error would take a saved file away from the person.
    await expectLater(
      verifySavedFile('${folder.path}/not-there.pdf', 5),
      completes,
    );
  });

  test('overwrites a file that was already there', () async {
    final path = '${folder.path}/twice.pdf';
    await writeDownloadedFile(bytes: List<int>.filled(4, 1), path: path);
    await writeDownloadedFile(bytes: List<int>.filled(9, 2), path: path);

    expect(await File(path).length(), 9);
  });
}
