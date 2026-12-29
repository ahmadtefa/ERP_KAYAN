import 'package:erp_kayan/core/backend/backend_gate.dart';
import 'package:erp_kayan/core/backend/local_backend.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

/// The first-run restore button is wired to the real picker.
///
/// This is the regression that reached a customer: the button shipped with a
/// picker that answered nothing on Windows, so pressing it did nothing at all
/// and the screen said nothing either. These tests press the button and prove
/// what it does next.
void main() {
  Future<void> pumpFirstRun(WidgetTester tester) async {
    tester.view.physicalSize = const Size(1200, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      MaterialApp(
        home: BackendGate(
          initialStatus: const LocalBackendStatus.needsFirstAdministrator(),
          child: const SizedBox.shrink(),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('pressing restore asks for a file, then hands its path to the '
      'restore', (tester) async {
    final asked = <List<String>>[];
    final restored = <String>[];
    firstRunBackupPicker = (extensions) async {
      asked.add(extensions);
      return r'C:\Users\shop\Downloads\company.kayanbackup';
    };
    firstRunRestore = (path, {bool replace = false}) async {
      restored.add(path);
      return const FirstRunRestoreOutcome(
        code: 'corrupt',
        messageAr: 'الملف تالف: فيه ملف جواه مش مطابق للبصمة.',
        messageEn: 'The file is damaged.',
      );
    };
    addTearDown(() {
      firstRunBackupPicker = (extensions) => Future<String?>.value();
      firstRunRestore = (path, {bool replace = false}) async =>
          const FirstRunRestoreOutcome.unsupported();
    });

    await pumpFirstRun(tester);
    // The first-run form scrolls once the core fields are tall enough to
    // push the backup box below the fold, so bring the button into view
    // before pressing it instead of tapping at coordinates off screen.
    final restoreButton = find.byKey(const ValueKey('first-run-restore'));
    await tester.ensureVisible(restoreButton);
    await tester.pumpAndSettle();
    await tester.tap(restoreButton);
    await tester.pumpAndSettle();

    // Both kinds of file are offered in the dialogue, not only one.
    expect(asked.single, ['kayanbackup', 'json']);
    // The chosen path really reached the restore.
    expect(restored.single, r'C:\Users\shop\Downloads\company.kayanbackup');
    // And the answer is on the screen, in Arabic, not in the log.
    expect(find.byKey(const ValueKey('first-run-restore-problem')), findsOneWidget);
    expect(find.textContaining('الملف تالف'), findsOneWidget);
  });

  testWidgets('a dialogue that cannot open says so instead of going quiet', (
    tester,
  ) async {
    var restoredCalls = 0;
    firstRunBackupPicker = (extensions) async =>
        throw StateError('The file window could not be opened');
    firstRunRestore = (path, {bool replace = false}) async {
      restoredCalls += 1;
      return const FirstRunRestoreOutcome.unsupported();
    };
    addTearDown(() {
      firstRunBackupPicker = (extensions) => Future<String?>.value();
      firstRunRestore = (path, {bool replace = false}) async =>
          const FirstRunRestoreOutcome.unsupported();
    });

    await pumpFirstRun(tester);
    // The first-run form scrolls once the core fields are tall enough to
    // push the backup box below the fold, so bring the button into view
    // before pressing it instead of tapping at coordinates off screen.
    final restoreButton = find.byKey(const ValueKey('first-run-restore'));
    await tester.ensureVisible(restoreButton);
    await tester.pumpAndSettle();
    await tester.tap(restoreButton);
    await tester.pumpAndSettle();

    expect(find.textContaining('مقدرتش أفتح نافذة اختيار الملف'), findsOneWidget);
    expect(restoredCalls, 0);
  });

  testWidgets('closing the dialogue is not an error', (tester) async {
    var restoredCalls = 0;
    firstRunBackupPicker = (extensions) async => null;
    firstRunRestore = (path, {bool replace = false}) async {
      restoredCalls += 1;
      return const FirstRunRestoreOutcome.unsupported();
    };
    addTearDown(() {
      firstRunBackupPicker = (extensions) => Future<String?>.value();
      firstRunRestore = (path, {bool replace = false}) async =>
          const FirstRunRestoreOutcome.unsupported();
    });

    await pumpFirstRun(tester);
    // The first-run form scrolls once the core fields are tall enough to
    // push the backup box below the fold, so bring the button into view
    // before pressing it instead of tapping at coordinates off screen.
    final restoreButton = find.byKey(const ValueKey('first-run-restore'));
    await tester.ensureVisible(restoreButton);
    await tester.pumpAndSettle();
    await tester.tap(restoreButton);
    await tester.pumpAndSettle();

    expect(restoredCalls, 0);
    expect(find.byKey(const ValueKey('first-run-restore-problem')), findsNothing);
  });
}
