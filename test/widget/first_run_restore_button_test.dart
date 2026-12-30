import 'package:erp_kayan/core/backend/backend_gate.dart';
import 'package:erp_kayan/core/backend/local_backend.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'test_harness.dart';

/// The restore button on the first-run screen was reported dead on Windows: it
/// was pressed and nothing happened. These two tests hold the wiring that made
/// it dead, so it cannot go quiet again without a failing test.
void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
    // Every test puts the seams back the way the program ships them.
    addTearDown(() {
      firstRunBackupPicker = (extensions) => Future<String?>.value();
      firstRunRestore = (path, {bool replace = false}) async =>
          const FirstRunRestoreOutcome.unsupported();
    });
  });

  testWidgets('the restore button opens the picker and hands the file to the restore', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1400, 2000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    List<String>? asked;
    String? restored;
    firstRunBackupPicker = (extensions) async {
      asked = extensions;
      return '/tmp/company.kayanbackup';
    };
    firstRunRestore = (path, {bool replace = false}) async {
      restored = path;
      return const FirstRunRestoreOutcome(
        code: 'failed',
        messageAr: 'الملف مش نسخة كيان / not a KAYAN backup',
        messageEn: 'not a KAYAN backup',
      );
    };

    await tester.pumpWidget(
      wrapWithApp(
        child: BackendGate(
          initialStatus: const LocalBackendStatus.needsFirstAdministrator(),
          child: const SizedBox.shrink(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    final button = find.byKey(const ValueKey('first-run-restore'));
    expect(button, findsOneWidget, reason: 'the button is on the first-run screen');
    await tester.ensureVisible(button);
    await tester.tap(button);
    await tester.pumpAndSettle();

    expect(asked, isNotNull, reason: 'the press reached the file picker');
    expect(asked, contains('kayanbackup'));
    expect(restored, '/tmp/company.kayanbackup',
        reason: 'the chosen file reached the restore');
    // The answer the restore gave is on the screen, not swallowed.
    expect(find.byKey(const ValueKey('first-run-restore-problem')), findsOneWidget);
  });

  testWidgets('a picker that cannot open says so instead of going quiet', (tester) async {
    tester.view.physicalSize = const Size(1400, 2000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    var restoreCalls = 0;
    firstRunBackupPicker = (extensions) async =>
        throw StateError('the dialogue could not open');
    firstRunRestore = (path, {bool replace = false}) async {
      restoreCalls++;
      return const FirstRunRestoreOutcome.unsupported();
    };

    await tester.pumpWidget(
      wrapWithApp(
        child: BackendGate(
          initialStatus: const LocalBackendStatus.needsFirstAdministrator(),
          child: const SizedBox.shrink(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    final button = find.byKey(const ValueKey('first-run-restore'));
    await tester.ensureVisible(button);
    await tester.tap(button);
    await tester.pumpAndSettle();

    expect(restoreCalls, 0, reason: 'nothing is restored when no file was chosen');
    expect(find.byKey(const ValueKey('first-run-restore-problem')), findsOneWidget,
        reason: 'a picker that fails is reported on the screen');
  });
}
