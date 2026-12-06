import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/admin/presentation/screens/admin_screen.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// The badge is set from the user list, and an empty field removes it.
class _BadgeApi extends ApiClient {
  _BadgeApi()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );
  String? putPath;
  Map<String, dynamic>? putBody;

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/admin/users') {
      return [
        {
          'id': 'u2',
          'username': 'cashier',
          'fullNameEn': 'Cashier',
          'fullNameAr': 'كاشير',
          'isActive': true,
          'hasBadge': true,
          'extraPermissions': <String>[],
          'branches': <Object>[],
          'roles': <Object>[],
        },
      ];
    }
    return [];
  }

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => {'items': <Object>[]};

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async => {'items': <Object>[]};

  @override
  Future<Map<String, dynamic>> put(String path, {Object? body}) async {
    putPath = path;
    putBody = Map<String, dynamic>.from(body! as Map);
    return {};
  }
}

const _user = AppUser(
  id: 'u1',
  username: 'u1',
  fullName: 'User',
  companyId: 'company',
  isSuperAdmin: true,
);

/// Manages users but may not set passwords, so may not set badges either.
const _userManager = AppUser(
  id: 'u3',
  username: 'u3',
  fullName: 'Manager',
  companyId: 'company',
  permissions: ['admin.users.manage', 'admin.roles.manage'],
);

Future<void> _screen(
  WidgetTester tester,
  _BadgeApi api, {
  AppUser user = _user,
}) async {
  tester.view.physicalSize = const Size(1700, 1200);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(api),
        currentUserProvider.overrideWithValue(user),
      ],
      child: MaterialApp(
        locale: const Locale('en'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const Scaffold(body: AdminScreen()),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('a typed badge code is sent to the badge route', (tester) async {
    final api = _BadgeApi();
    await _screen(tester, api);
    final badge = find.byKey(const Key('badge-u2'));
    await tester.ensureVisible(badge);
    await tester.pumpAndSettle();
    await tester.tap(badge);
    await tester.pumpAndSettle();
    await tester.enterText(
      find.widgetWithText(TextFormField, 'Badge'),
      'CARD-1234',
    );
    await tester.tap(find.widgetWithText(FilledButton, 'Save'));
    await tester.pumpAndSettle();
    expect(api.putPath, '/admin/users/u2/badge');
    expect(api.putBody, {'code': 'CARD-1234'});
  });

  testWidgets('an empty field removes the badge and leaves the password', (
    tester,
  ) async {
    final api = _BadgeApi();
    await _screen(tester, api);
    final badge = find.byKey(const Key('badge-u2'));
    await tester.ensureVisible(badge);
    await tester.pumpAndSettle();
    await tester.tap(badge);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Save'));
    await tester.pumpAndSettle();
    expect(api.putBody, {'code': null});
    expect(
      api.putPath,
      isNot(contains('password')),
      reason: 'the badge must never touch the password route',
    );
    expect(find.text('The badge was removed.'), findsOneWidget);
  });

  testWidgets('without the password permission neither button is offered', (
    tester,
  ) async {
    final api = _BadgeApi();
    await _screen(tester, api, user: _userManager);
    expect(find.text('cashier'), findsOneWidget);
    expect(find.byKey(const Key('badge-u2')), findsNothing);
    expect(find.byKey(const Key('password-u2')), findsNothing);
  });
}
