import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/app.dart';
import 'package:erp_kayan/app/router/app_router.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/storage/token_store.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:integration_test/integration_test.dart';

/// Presses a download button in the program and then looks at the disk.
///
/// The defect the shop reported twice: the button asked the server for a file,
/// the server made it, and nothing arrived. A green answer from the server
/// proves the file was made; it proves nothing about the step between the
/// button and the disk. So this test does what a person does - opens the screen,
/// presses «نسخ احتياطي», waits - and then reads the folder the program says it
/// saved to, with the file's name, its size and its first bytes.
///
/// Run:
///   flutter test integration_test/download_button_test.dart -d windows \
///     --dart-define=KAYAN_LIVE_API=http://127.0.0.1:PORT/api/v1 \
///     --dart-define=KAYAN_DOWNLOAD_PROOF_DIR=C:\path\to\shots
///
/// Without both values it is skipped: a machine with no program under test has
/// nothing to press, and a test that quietly passed there would be worse than
/// no test.
const _liveApi = String.fromEnvironment('KAYAN_LIVE_API');
const _proofDir = String.fromEnvironment('KAYAN_DOWNLOAD_PROOF_DIR');
const _username = String.fromEnvironment('KAYAN_LOGIN_USER', defaultValue: 'admin');
const _password = String.fromEnvironment('KAYAN_LOGIN_PASSWORD', defaultValue: 'Shop@12345');
const _company = String.fromEnvironment('KAYAN_LOGIN_COMPANY');

/// Which list's backup button to press. The button is the same widget on every
/// list, so one list is enough to prove the path.
const _route = String.fromEnvironment('KAYAN_DOWNLOAD_ROUTE', defaultValue: AppRoutes.customers);

const _width = 1366.0;
const _height = 768.0;

/// The folder the program says it saves into: the person's own Downloads.
Directory _downloads() {
  final home = Platform.environment['USERPROFILE'] ?? Platform.environment['HOME'];
  if (home != null && home.isNotEmpty) {
    final folder = Directory('$home${Platform.pathSeparator}Downloads');
    if (folder.existsSync()) return folder;
  }
  return Directory(_proofDir);
}

/// Every file in the folder, by name, with the size it has right now.
Map<String, int> _snapshot(Directory folder) {
  if (!folder.existsSync()) return const {};
  return {
    for (final entity in folder.listSync())
      if (entity is File) entity.path.split(Platform.pathSeparator).last: entity.lengthSync(),
  };
}

Future<bool> _until(WidgetTester tester, bool Function() ready, {int seconds = 60}) async {
  for (var i = 0; i < seconds * 2; i++) {
    if (ready()) return true;
    await tester.pump(const Duration(milliseconds: 500));
  }
  return ready();
}

Future<void> _capture(WidgetTester tester, String path) async {
  final view = tester.binding.renderViews.first;
  final layer = view.debugLayer! as OffsetLayer;
  final image = await layer.toImage(Offset.zero & view.size);
  final data = await image.toByteData(format: ui.ImageByteFormat.png);
  final file = File(path);
  file.parent.createSync(recursive: true);
  file.writeAsBytesSync(data!.buffer.asUint8List());
}

/// The first bytes of a real file, so a page saved under a file's name is not
/// counted as a download.
String _head(List<int> bytes) =>
    String.fromCharCodes(bytes.take(4)).replaceAll(RegExp(r'[^\x20-\x7E]'), '.');

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('the backup button puts a real file in Downloads', (tester) async {
    if (_liveApi.isEmpty || _proofDir.isEmpty) {
      // ignore: avoid_print
      print('skipped: KAYAN_LIVE_API / KAYAN_DOWNLOAD_PROOF_DIR were not given, so there is no program to press');
      return;
    }

    tester.view.physicalSize = const Size(_width, _height);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await TokenStore().clear();
    await TokenStore().clearRememberedLogin();

    await tester.pumpWidget(
      ProviderScope(
        overrides: [appConfigProvider.overrideWithValue(AppConfig.forLocalServer(_liveApi))],
        child: const ErpApp(),
      ),
    );
    await tester.pumpAndSettle(const Duration(seconds: 1));

    bool loginShown() =>
        find.widgetWithText(TextFormField, 'Username').evaluate().isNotEmpty ||
        find.widgetWithText(TextFormField, 'اسم المستخدم').evaluate().isNotEmpty;

    await _until(tester, () => loginShown() || find.byType(Scaffold).evaluate().isNotEmpty);
    if (loginShown()) {
      final user = find.widgetWithText(TextFormField, 'Username').evaluate().isNotEmpty
          ? find.widgetWithText(TextFormField, 'Username')
          : find.widgetWithText(TextFormField, 'اسم المستخدم');
      final pass = find.widgetWithText(TextFormField, 'Password').evaluate().isNotEmpty
          ? find.widgetWithText(TextFormField, 'Password')
          : find.widgetWithText(TextFormField, 'كلمة المرور');
      await tester.enterText(user.first, _username);
      if (_company.isNotEmpty) {
        final code = find.widgetWithText(TextFormField, 'Company code').evaluate().isNotEmpty
            ? find.widgetWithText(TextFormField, 'Company code')
            : find.widgetWithText(TextFormField, 'كود الشركة');
        await tester.enterText(code.first, _company);
        await tester.pump(const Duration(milliseconds: 200));
      }
      await tester.enterText(pass.first, _password);
      await tester.pump(const Duration(milliseconds: 300));
      final button = find.widgetWithText(FilledButton, 'Sign In').evaluate().isNotEmpty
          ? find.widgetWithText(FilledButton, 'Sign In')
          : find.widgetWithText(FilledButton, 'تسجيل الدخول');
      await tester.tap(button.last);
      expect(await _until(tester, () => !loginShown()), isTrue,
          reason: 'signing in must leave the sign-in screen');
    }

    expect(find.byType(Scaffold).evaluate().isNotEmpty, isTrue, reason: 'the program must be running');

    // Open the list the way the menu does, then let it load.
    final context = tester.element(find.byType(Scaffold).first);
    GoRouter.of(context).go(_route);
    await tester.pumpAndSettle(const Duration(seconds: 2));
    await _until(tester, () => find.byType(Scaffold).evaluate().isNotEmpty, seconds: 20);

    final folder = _downloads();
    final before = _snapshot(folder);

    // The button: on a narrow toolbar it sits behind «المزيد», and it is the
    // same widget either way. Both languages are accepted because the runner's
    // window is English unless the proof switches the program.
    final more = find.byIcon(Icons.more_horiz);
    if (more.evaluate().isNotEmpty) {
      await tester.tap(more.first);
      await tester.pumpAndSettle(const Duration(seconds: 1));
    }
    var pressed = false;
    for (final label in ['نسخ احتياطي', 'Back up']) {
      final item = find.text(label);
      if (item.evaluate().isNotEmpty) {
        await tester.tap(item.last);
        pressed = true;
        break;
      }
    }
    expect(pressed, isTrue, reason: 'the list must draw its backup button');

    // Wait for the file to land. The message the program shows afterwards is
    // photographed below; the disk is what decides.
    String? landed;
    MapEntry<String, int>? written;
    await _until(tester, () {
      final now = _snapshot(folder);
      for (final entry in now.entries) {
        if (!before.containsKey(entry.key) || before[entry.key] != entry.value) {
          landed = entry.key;
          written = entry;
          return entry.value > 0;
        }
      }
      return false;
    }, seconds: 90);
    await tester.pump(const Duration(seconds: 1));

    final shot = '${_proofDir.replaceAll('\\', '/')}/download-after-press.png';
    await _capture(tester, shot);

    if (written == null) {
      // Not a saved file: read what the screen says instead of guessing, so the
      // proof records the server's own refusal (an inactive licence, say) rather
      // than a silent nothing.
      final said = tester
          .widgetList<Text>(find.byType(Text, skipOffstage: false))
          .map((text) => text.data ?? '')
          .where((text) => text.trim().isNotEmpty)
          .join(' | ');
      // ignore: avoid_print
      print('DOWNLOAD-PRESS blocked reason=no file in ${folder.path} screen="$said"');
      fail('the button was pressed but nothing landed in ${folder.path}: $said');
    }

    final path = '${folder.path}${Platform.pathSeparator}$landed';
    final bytes = File(path).readAsBytesSync();
    final head = _head(bytes);
    // ignore: avoid_print
    print('DOWNLOAD-PRESS ok file=$landed bytes=${bytes.length} head=$head folder=${folder.path} shot=$shot');

    expect(bytes.length, greaterThan(0), reason: 'a saved file cannot be empty');
    expect(head.startsWith('{') || head.startsWith('PK'),
        isTrue,
        reason: 'the saved file must be the backup or workbook the server sent, not a page: its first bytes were "$head"');

    File('${_proofDir.replaceAll('\\', '/')}/download-proof.txt').writeAsStringSync(
      'file=$landed\nbytes=${bytes.length}\nhead=$head\nfolder=${folder.path}\nscreen=$shot\nroute=$_route\n',
    );
  });
}
