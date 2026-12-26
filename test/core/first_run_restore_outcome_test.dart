import 'package:erp_kayan/core/backend/local_backend_io.dart';
import 'package:flutter_test/flutter_test.dart';

/// The contract between the first-run restore script and the desktop shell.
///
/// The script prints four lines; the screen shows what they say. If either
/// side drifts, a person sees the wrong sentence about their company's data -
/// which is the one thing a restore must never get wrong.
void main() {
  test('a restored archive is read back with its company and counts', () {
    final outcome = LocalBackend.restoreOutcomeFromOutput(
      'KAYAN-RESTORE-STATE=restored\n'
      'KAYAN-RESTORE-COMPANY=kayan_erp\n'
      'KAYAN-RESTORE-MESSAGE-AR=تم استرجاع الشركة وكل بياناتها من الملف.\n'
      'KAYAN-RESTORE-MESSAGE-EN=The company and all its data were restored.\n'
      'KAYAN-RESTORE-DETAIL=companies 1/1\n'
      'KAYAN-RESTORE-DETAIL=users 4/4\n',
      0,
    );
    expect(outcome.restored, isTrue);
    expect(outcome.code, 'restored');
    expect(outcome.companyCode, 'kayan_erp');
    expect(outcome.messageAr, contains('تم استرجاع الشركة'));
    expect(outcome.details, ['companies 1/1', 'users 4/4']);
  });

  test('a damaged file keeps its own sentence and is not a success', () {
    final outcome = LocalBackend.restoreOutcomeFromOutput(
      'KAYAN-RESTORE-STATE=corrupt\n'
      'KAYAN-RESTORE-COMPANY=kayan_erp\n'
      'KAYAN-RESTORE-MESSAGE-AR=الملف تالف.\n'
      'KAYAN-RESTORE-MESSAGE-EN=The file is damaged.\n',
      1,
    );
    expect(outcome.restored, isFalse);
    expect(outcome.code, 'corrupt');
    expect(outcome.companyCode, 'kayan_erp');
    expect(outcome.messageAr, 'الملف تالف.');
  });

  test('the same company already on the machine asks before replacing', () {
    final outcome = LocalBackend.restoreOutcomeFromOutput(
      'KAYAN-RESTORE-STATE=needs-replace\n'
      'KAYAN-RESTORE-COMPANY=co\n'
      'KAYAN-RESTORE-MESSAGE-AR=الشركة موجودة.\n'
      'KAYAN-RESTORE-MESSAGE-EN=Already here.\n',
      1,
    );
    expect(outcome.needsReplace, isTrue);
    expect(outcome.restored, isFalse);
  });

  test('an answer that never arrived is a failure, never a success', () {
    final outcome = LocalBackend.restoreOutcomeFromOutput('', 1);
    expect(outcome.restored, isFalse);
    expect(outcome.code, 'failed');
    expect(outcome.messageAr, isNotEmpty);
  });
}
