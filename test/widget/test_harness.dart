import 'dart:io';

import 'package:erp_kayan/core/result/result.dart';
import 'package:erp_kayan/core/storage/token_store.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/domain/repositories/auth_repository.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:erp_kayan/l10n/generated/app_localizations.dart';

/// In-memory stand-in for [TokenStore].
///
/// The real store talks to the platform keystore, which is unavailable in a
/// widget test. Constructing it is safe; only its methods use the channel.
class FakeTokenStore extends TokenStore {
  String? accessToken;
  String? refreshToken;
  String? locale;

  @override
  Future<String?> readAccessToken() async => accessToken;

  @override
  Future<String?> readRefreshToken() async => refreshToken;

  @override
  Future<void> saveTokens({
    required String accessToken,
    String? refreshToken,
  }) async {
    this.accessToken = accessToken;
    this.refreshToken = refreshToken;
  }

  @override
  Future<void> clear() async {
    accessToken = null;
    refreshToken = null;
  }

  @override
  Future<String?> readLocale() async => locale;

  @override
  Future<void> saveLocale(String languageCode) async => locale = languageCode;
}

const testUser = AppUser(
  id: 'u1',
  username: 'accountant',
  fullName: 'Test Accountant',
  companyId: 'company-1',
  branchId: 'branch-1',
);

/// A signed-in user who may use every screen action. Used by tests that open a screen
/// and press its buttons, since the screens now hide actions the user may not use.
const fullAccessTestUser = AppUser(
  id: 'u1',
  username: 'accountant',
  fullName: 'Test Accountant',
  companyId: 'company-1',
  branchId: 'branch-1',
  isSuperAdmin: true,
);

class FakeAuthRepository implements AuthRepository {
  FakeAuthRepository({this.signInResult = const Success(testUser)});

  Result<AppUser> signInResult;

  @override
  Future<Result<AppUser>> signIn({
    required String username,
    required String password,
  }) async => signInResult;

  @override
  Future<Result<void>> signOut() async => const Success(null);

  @override
  Future<Result<AppUser?>> restoreSession() async => const Success(null);
}

/// Wraps a widget with Riverpod, localization delegates and the supplied
/// locale so tests exercise the same translation path as the real app.
Widget wrapWithApp({
  required Widget child,
  Locale locale = const Locale('en'),
}) {
  return MaterialApp(
    locale: locale,
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    home: child,
  );
}

/// Resolve the SDK actually running this test, not a developer's SDK location.
String get materialIconsFontPath {
  final roots = <String>[
    if (Platform.environment['FLUTTER_ROOT'] case final String root) root,
  ];
  var ancestor = File(Platform.resolvedExecutable).parent;
  for (var i = 0; i < 8; i++) {
    roots.add(ancestor.path);
    ancestor = ancestor.parent;
  }
  for (final root in roots) {
    final font = File(
      '$root/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
    );
    if (font.existsSync()) return font.path;
  }
  throw StateError('Material Icons font missing from the active Flutter SDK');
}

/// Keep visual evidence in a writable project artifact folder on every host.
File screenshotFile(String name) {
  final root = Directory(
    Platform.environment['KAYAN_VISUAL_OUTPUT'] ?? 'build/visual-evidence',
  );
  root.createSync(recursive: true);
  return File('${root.path}/$name');
}

/// Opens a report from the group menus on the reports screen.
///
/// The reports used to be one sideways strip of tabs; they are now menus, one
/// per group. A test that wants a particular report opens each menu in turn
/// until the name it wants is offered, then chooses it.
Future<void> openReport(WidgetTester tester, String label) async {
  final menus = find.byType(PopupMenuButton<int>);
  final count = menus.evaluate().length;
  for (var i = 0; i < count; i++) {
    await tester.ensureVisible(menus.at(i));
    await tester.pumpAndSettle();
    await tester.tap(menus.at(i));
    await tester.pumpAndSettle();
    if (find.text(label).evaluate().isNotEmpty) {
      await tester.tap(find.text(label).last);
      await tester.pumpAndSettle();
      return;
    }
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
  }
  fail('no report menu offers "$label"');
}
