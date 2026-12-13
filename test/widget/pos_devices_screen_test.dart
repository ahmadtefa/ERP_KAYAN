import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/pos/presentation/screens/pos_devices_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:erp_kayan/shared/widgets/searchable_select_field.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// A till list shaped exactly like `PosService.list`, plus the two lists the
/// registration form chooses from.
class _PosApi extends ApiClient {
  _PosApi({this.empty = false})
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  /// A company that has never registered a till: the server answers with an
  /// empty page, and the screen must say so instead of showing a failure.
  final bool empty;

  final posts = <String>[];
  final postBodies = <(String, Object?)>[];
  final patches = <(String, Object?)>[];

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    switch (path) {
      case '/pos/devices':
        if (empty) return const [];
        return [
          {
            'id': 'dev-1',
            'code': 'POS-01',
            'nameAr': 'كاشير الكاشير',
            'nameEn': 'Front till',
            'warehouseId': 'wh-1',
            'warehouseCode': 'MAIN',
            'warehouseNameAr': 'المخزن الرئيسي',
            'warehouseNameEn': 'Main store',
            'cashAccountId': 'ca-1',
            'cashAccountCode': 'CA1',
            'lastSeenAt': '2026-12-06T09:15:00.000Z',
            'revokedAt': null,
            'pairingExpiresAt': null,
          },
          {
            'id': 'dev-2',
            'code': 'POS-02',
            'nameAr': 'كاشير المخزن',
            'nameEn': 'Back till',
            'warehouseId': 'wh-2',
            'warehouseCode': 'BR2',
            'warehouseNameAr': 'المخزن الثاني',
            'warehouseNameEn': 'Second store',
            'cashAccountId': 'ca-1',
            'cashAccountCode': 'CA1',
            'lastSeenAt': null,
            'revokedAt': null,
            'pairingExpiresAt': null,
          },
        ];
      case '/inventory/warehouses':
        return [
          {
            'id': 'wh-1',
            'code': 'MAIN',
            'nameEn': 'Main store',
            'nameAr': 'المخزن الرئيسي',
            'isActive': true,
          },
          {
            'id': 'wh-9',
            'code': 'SHOP',
            'nameEn': 'Shop shelf',
            'nameAr': 'مخزن المحل',
            'isActive': true,
          },
        ];
      case '/cash/accounts':
        return [
          {
            'id': 'ca-1',
            'code': 'CA1',
            // The real endpoint answers with a lower-case kind (see
            // CashAccountsService.toResponse); the fake used to say CASH and hid
            // the case-mismatch that stopped every till from being registered.
            'kind': 'cash',
            'nameEn': 'Front box',
            'nameAr': 'الخزنة الرئيسية',
            'isActive': true,
          },
          {
            'id': 'ba-1',
            'code': 'BK1',
            'kind': 'bank',
            'nameEn': 'Bank',
            'nameAr': 'البنك',
            'isActive': true,
          },
        ];
    }
    throw StateError('UNEXPECTED_GET $path');
  }

  @override
  Future<Map<String, dynamic>> patch(String path, {Object? body}) async {
    patches.add((path, body));
    return const {};
  }

  @override
  Future<Map<String, dynamic>> post(
    String path, {
    Object? body,
    String? idempotencyKey,
  }) async {
    posts.add(path);
    postBodies.add((path, body));
    if (path == '/pos/devices') {
      return {
        'device': {'id': 'dev-3', 'code': 'POS-03', 'nameAr': 'كاشير جديد', 'nameEn': 'New till'},
        'username': 'pos-pos-03',
        'pairingCode': 'A1B2C3D4E5F6',
        'pairingExpiresAt': '2026-12-06T13:00:00.000Z',
      };
    }
    if (path.endsWith('/pairing-code')) {
      return {
        'pairingCode': 'FFFFFFFFFFFF',
        'pairingExpiresAt': '2026-12-06T13:30:00.000Z',
      };
    }
    return const {};
  }
}

void main() {
  Future<void> pump(
    WidgetTester tester,
    _PosApi api, {
    Locale locale = const Locale('en'),
  }) async {
    tester.view.physicalSize = const Size(1600, 1000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(api),
          currentUserProvider.overrideWithValue(
            AppUser(
              id: 'u',
              username: 'u',
              fullName: 'User',
              companyId: 'c',
              permissions: const ['pos.devices.manage'],
            ),
          ),
        ],
        child: MaterialApp(
          locale: locale,
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const Scaffold(body: PosDevicesScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('lists the tills with their code, warehouse and state', (tester) async {
    await pump(tester, _PosApi());
    expect(find.text('Front till'), findsOneWidget);
    expect(find.text('Back till'), findsOneWidget);
    expect(find.text('POS-01'), findsOneWidget);
    expect(find.text('Main store'), findsOneWidget);
    // one has talked to us, the other has not
    expect(find.text('Paired'), findsOneWidget);
    expect(find.text('Registered, not paired'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('a company with no till says so instead of showing a failure', (
    tester,
  ) async {
    await pump(tester, _PosApi(empty: true), locale: const Locale('ar'));
    expect(
      find.textContaining('مفيش أجهزة مسجّلة'),
      findsOneWidget,
    );
    // the failure the screen used to show when the server had no /pos route
    expect(find.textContaining('لم يتم العثور على السجل المطلوب'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('Arabic shows the Arabic names and the Arabic state words', (tester) async {
    await pump(tester, _PosApi(), locale: const Locale('ar'));
    expect(find.text('كاشير الكاشير'), findsOneWidget);
    expect(find.text('المخزن الرئيسي'), findsOneWidget);
    expect(find.text('مقترن'), findsOneWidget);
    expect(find.text('مسجّل، مش مقترن'), findsOneWidget);
    expect(
      Directionality.of(tester.element(find.text('كاشير الكاشير'))),
      TextDirection.rtl,
    );
  });

  testWidgets('registering a till chooses a box from the list and shows the code', (
    tester,
  ) async {
    final api = _PosApi();
    await pump(tester, api);
    await tester.tap(find.widgetWithText(FilledButton, 'Register a till'));
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextFormField).first, 'POS-03');
    await tester.enterText(find.byType(TextFormField).at(1), 'كاشير جديد');
    await tester.enterText(find.byType(TextFormField).at(2), 'New till');

    // The cash box (and the optional bank) are picked by name, never by uuid.
    // There is no shelf to pick: the till's own store is made by the server
    // when the till is registered, so the person registering it never has to
    // think about shelves - and a till can never be pointed at the shop's own.
    final selects = find.byType(SearchableSelectField);
    expect(selects, findsNWidgets(2));
    await tester.tap(selects.at(0));
    await tester.pumpAndSettle();
    await tester.tap(find.text('CA1 — Front box').last);
    await tester.pumpAndSettle();

    await tester.tap(find.widgetWithText(FilledButton, 'Save'));
    await tester.pumpAndSettle();

    expect(api.postBodies, hasLength(1));
    final body = api.postBodies.single.$2 as Map<String, dynamic>;
    expect(body['code'], 'POS-03');
    expect(body['cashAccountId'], 'ca-1');
    // No shelf is named: the office makes the till its own store on registration.
    expect(body.containsKey('warehouseId'), isFalse);
    // The bank was left empty: nothing is sent for it, so the till takes cash only.
    expect(body.containsKey('bankAccountId'), isFalse);
    // and the one-time code is on the screen, with what to do with it
    expect(find.text('A1B2C3D4E5F6'), findsOneWidget);
    expect(find.textContaining('works once'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('in Arabic the register sheet opens and the cash box is listed by name', (
    tester,
  ) async {
    final api = _PosApi();
    await pump(tester, api, locale: const Locale('ar'));
    await tester.tap(find.widgetWithText(FilledButton, 'تسجيل جهاز'));
    await tester.pumpAndSettle();

    // The sheet is open: the three fields of the form are on screen.
    expect(find.byType(TextFormField), findsNWidgets(3));

    // The box the company actually has is offered by name, not by a uuid and
    // not as an empty list: the case of the kind the server sends must not
    // hide it again.
    final selects = find.byType(SearchableSelectField);
    await tester.tap(selects.at(0));
    await tester.pumpAndSettle();
    expect(find.textContaining('الخزنة الرئيسية'), findsWidgets);
    expect(tester.takeException(), isNull);
  });

  testWidgets('a fresh code can be issued from the row, and the dialog says it is new', (
    tester,
  ) async {
    final api = _PosApi();
    await pump(tester, api);
    await tester.tap(find.byTooltip('Pairing code').first);
    await tester.pumpAndSettle();
    expect(api.posts.single, '/pos/devices/dev-1/pairing-code');
    expect(find.text('FFFFFFFFFFFF'), findsOneWidget);
    await tester.tap(find.text('New code'));
    await tester.pumpAndSettle();
    expect(
      api.posts.where((p) => p == '/pos/devices/dev-1/pairing-code').length,
      2,
    );
  });

  testWidgets('stopping a till asks first, then posts and refreshes', (tester) async {
    final api = _PosApi();
    await pump(tester, api);
    await tester.tap(find.byTooltip('Stop this till').first);
    await tester.pumpAndSettle();
    expect(api.posts, isEmpty);
    await tester.tap(find.widgetWithText(FilledButton, 'Stop it'));
    await tester.pumpAndSettle();
    expect(api.posts.single, '/pos/devices/dev-1/revoke');
  });

  testWidgets('a till can be moved to another shelf from its row', (tester) async {
    final api = _PosApi();
    await pump(tester, api);
    await tester.tap(find.byTooltip('Change the shelf').first);
    await tester.pumpAndSettle();

    // The shelf the till is on now is not offered again: a move, not a no-op.
    await tester.tap(find.byType(SearchableSelectField));
    await tester.pumpAndSettle();
    expect(find.textContaining('SHOP — Shop shelf'), findsWidgets);
    expect(find.textContaining('MAIN — Main store'), findsNothing);
    await tester.tap(find.text('SHOP — Shop shelf').last);
    await tester.pumpAndSettle();

    await tester.tap(find.widgetWithText(FilledButton, 'Change the shelf'));
    await tester.pumpAndSettle();

    expect(api.patches, hasLength(1));
    expect(api.patches.single.$1, '/pos/devices/dev-1/warehouse');
    expect((api.patches.single.$2 as Map<String, dynamic>)['warehouseId'], 'wh-9');
    expect(tester.takeException(), isNull);
  });

  test('the state of a till follows its revoke, its code and its last contact', () {
    expect(
      posDeviceStateOf({'revokedAt': '2026-12-01T00:00:00Z', 'lastSeenAt': '2026-12-02T00:00:00Z'}),
      PosDeviceState.revoked,
    );
    expect(
      posDeviceStateOf({'pairingExpiresAt': '2999-01-01T00:00:00Z'}),
      PosDeviceState.awaitingPairing,
    );
    expect(
      posDeviceStateOf({'pairingExpiresAt': '2000-01-01T00:00:00Z', 'lastSeenAt': '2026-12-02T00:00:00Z'}),
      PosDeviceState.paired,
    );
    expect(posDeviceStateOf(const {}), PosDeviceState.registered);
    expect(pairingClock('not a date'), '');
  });
}
