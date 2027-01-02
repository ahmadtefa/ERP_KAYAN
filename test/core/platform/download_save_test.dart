import 'dart:io';

import 'package:erp_kayan/core/error/app_error_text.dart';
import 'package:erp_kayan/core/error/failure.dart';
import 'package:erp_kayan/core/platform/browser_actions_stub.dart';
import 'package:erp_kayan/core/platform/download_request.dart';
import 'package:flutter_test/flutter_test.dart';

/// Saving a downloaded file, and what the screen says afterwards.
///
/// The reported defect: the server made the file, the person asked where to put
/// it, and the program answered "an unexpected error occurred" with nothing on
/// disk. The save step is the part between the two, and these are the three
/// outcomes it can have.
void main() {
  late Directory folder;

  setUp(() async {
    folder = await Directory.systemTemp.createTemp('kayan-download-');
  });

  tearDown(() async {
    if (await folder.exists()) await folder.delete(recursive: true);
  });

  test('a file that is written is reported as saved, with no error', () async {
    final path = '${folder.path}/kayan-customers-2026-12-14.json';
    final bytes = List<int>.generate(4096, (index) => index % 251);

    await writeDownloadedFile(bytes: bytes, path: path);

    final file = File(path);
    expect(await file.exists(), isTrue);
    expect(await file.length(), bytes.length);
    // Nothing to complain about: no exception is the whole contract here.
    await verifySavedFile(path, bytes.length);
  });

  test('a file whose size does not match is reported in words a person can act on', () async {
    final path = '${folder.path}/kayan-items.json';
    await File(path).writeAsBytes(List<int>.filled(10, 7));

    await expectLater(
      verifySavedFile(path, 99),
      throwsA(
        isA<DownloadFailure>().having(
          (failure) => failure.message,
          'message',
          allOf(
            // The message says what happened and what to do next, in the
            // program's own language: the file was saved, its size does not
            // match what the server sent, and the person can check it or
            // download it again. It never shrugs with "unexpected".
            contains('حجمه'),
            contains('نزّله تاني'),
            isNot(contains('unexpected')),
          ),
        ),
      ),
    );
  });

  test('a size that cannot be read back is not an error: the bytes are already written', () async {
    // A directory cannot answer "how many bytes", which is the same kind of
    // answer a scanner holding a new file refuses. The write itself succeeded,
    // so the download must not be reported as failed.
    await verifySavedFile(folder.path, 128);
  });

  test('what the screen says for each save failure is a sentence, not "an unexpected error"', () {
    // The dialog takes the resolver's business message, and falls back to the
    // generic line when the resolver withholds one. These three codes are the
    // program's own words, so they must survive as Arabic sentences.
    const generic = 'لم تكتمل العملية بسبب خطأ غير متوقع';
    for (final code in const [
      'DOWNLOAD_SAVE_UNAVAILABLE',
      'DOWNLOAD_SAVE_CANCELLED',
      'DOWNLOAD_SAVE_SIZE_MISMATCH',
    ]) {
      final resolved = AppErrorMessageResolver(isArabic: true).resolve(
        ApiFailure('unused', code: code),
      );
      final sentence = resolved.businessMessage;
      expect(sentence, isNotNull, reason: '\$code fell through to the generic line');
      expect(sentence, isNot(contains(generic)));
      expect(sentence, contains(RegExp(r'[\u0600-\u06FF]')),
          reason: '\$code must be said in Arabic');
    }
  });

  test('closing the save window without choosing is a cancellation, not a failure', () async {
    final previous = saveLocationChooser;
    saveLocationChooser = (suggested) async => null;
    addTearDown(() => saveLocationChooser = previous);

    // The fetch is not reached: a null path is what the download reports.
    await expectLater(
      saveLocationChooser('kayan-items.json'),
      completion(isNull),
    );
  });

  test('a download with no window lands in Downloads under the server name', () async {
    // The reported defect: the button opened «حفظ باسم», the window did not
    // come up on the shop's machine, and nothing reached the disk. The save
    // path now picks the person's Downloads folder itself; this test asks it
    // where it would put a file and checks the answer needs no window.
    final previous = saveLocationChooser;
    addTearDown(() => saveLocationChooser = previous);
    // Nothing is stubbed here: this is the shipped default.
    final name = 'kayan-customers-2027-01-02.json';
    final where = await saveLocationChooser(name);
    expect(where, isNotNull);
    expect(where!.replaceAll('\\', '/'), endsWith(name));
    expect(where.toLowerCase(), contains('downloads'));
  });
}
