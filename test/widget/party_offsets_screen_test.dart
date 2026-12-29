import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/parties/presentation/screens/party_offsets_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// The settlement screen, driven the way a person drives it.
///
/// The figures it shows are the server's: the test never invents a balance, it
/// answers the preview the way the server does and then checks that what the
/// screen does with that answer is right - the available amount is the lower of
/// the two balances, the amount above it is refused before anything is sent,
/// and a settlement that is sent carries the number the user typed.
class _OffsetsApi extends ApiClient {
  _OffsetsApi()
    : super(AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'), FakeTokenStore());

  final List<String> posts = [];
  Map<String, dynamic>? created;
  final List<Map<String, dynamic>> settlements = [];

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/parties/customers') {
      return [
        {'id': 'c1', 'code': 'C-100', 'nameAr': 'النور للتجارة', 'nameEn': 'Al Noor'},
      ];
    }
    if (path == '/parties/suppliers') {
      return [
        {'id': 's1', 'code': 'S-100', 'nameAr': 'النور للتجارة', 'nameEn': 'Al Noor'},
      ];
    }
    if (path == '/parties/offsets') return settlements;
    return const [];
  }

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path == '/parties/offsets/preview') {
      return {
        'asOf': '2026-12-20',
        'customerOpen': '1000.0000',
        'supplierOpen': '700.0000',
        'customerSettleable': '1000.0000',
        'supplierSettleable': '700.0000',
        'settleable': '700.0000',
        'customerDocuments': [
          {'id': 'si1', 'number': 'SI-1', 'date': '2026-12-05', 'total': '1000.0000', 'paid': '0.0000', 'open': '1000.0000'},
        ],
        'supplierDocuments': [
          {'id': 'pi1', 'number': 'PI-1', 'date': '2026-12-06', 'total': '700.0000', 'paid': '0.0000', 'open': '700.0000'},
        ],
      };
    }
    return <String, dynamic>{};
  }

  @override
  Future<Map<String, dynamic>> post(
    String path, {
    Object? body,
    String? idempotencyKey,
  }) async {
    posts.add(path);
    if (path == '/parties/offsets') {
      created = Map<String, dynamic>.from(body! as Map);
      return {'id': 'offset-1', 'offsetNumber': 'POF-1'};
    }
    if (path == '/parties/offsets/offset-1/post') {
      // The list the screen reads after posting: the document the server now holds.
      settlements.add({
        'id': 'offset-1',
        'offsetNumber': 'POF-1',
        'offsetDate': created?['offsetDate'],
        'amount': '700.0000',
        'status': 'posted',
        'customerName': 'النور للتجارة',
        'supplierName': 'النور للتجارة',
        'reference': created?['reference'],
        'notes': created?['notes'],
      });
      return <String, dynamic>{};
    }
    return <String, dynamic>{};
  }
}

final _user = AppUser(
  id: 'u1',
  username: 'admin',
  fullName: 'مدير',
  companyId: 'co1',
  isSuperAdmin: true,
  permissions: const ['parties.suppliers.read', 'parties.suppliers.update', 'accounting.journal.post'],
);

Future<void> _screen(WidgetTester tester, _OffsetsApi api) async {
  // The screen is a page of cards: a phone-sized test window builds only the
  // cards that fit, so the settlement list would never be on it. A tall window
  // builds the whole page the way a desktop window does.
  tester.view.physicalSize = const Size(1500, 2600);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(api),
        currentUserProvider.overrideWithValue(_user),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const Scaffold(body: PartyOffsetsScreen()),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

Future<void> _choosePair(WidgetTester tester) async {
  // Both parties are chosen in the search windows the fields open.
  await tester.tap(find.byKey(const ValueKey('offset-customer')));
  await tester.pumpAndSettle();
  await tester.tap(find.textContaining('C-100').last);
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(const ValueKey('offset-supplier')));
  await tester.pumpAndSettle();
  await tester.tap(find.textContaining('S-100').last);
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('shows the two balances, the available amount and the open documents', (tester) async {
    final api = _OffsetsApi();
    await _screen(tester, api);
    await _choosePair(tester);

    expect(find.text('1000.0000'), findsWidgets);
    expect(find.text('700.0000'), findsWidgets);
    expect(find.textContaining('المتاح'), findsWidgets);
    expect(find.text('SI-1'), findsOneWidget);
    expect(find.text('PI-1'), findsOneWidget);
  });

  testWidgets('refuses an amount above the available one before anything is sent', (tester) async {
    final api = _OffsetsApi();
    await _screen(tester, api);
    await _choosePair(tester);

    await tester.enterText(find.byKey(const ValueKey('party-offset-amount')), '800');
    await tester.tap(find.text('مراجعة وترحيل'));
    await tester.pumpAndSettle();

    expect(find.textContaining('أكبر من المتاح'), findsOneWidget);
    expect(api.posts, isEmpty);
  });

  testWidgets('reviews the documents it will close, then posts the typed amount', (tester) async {
    final api = _OffsetsApi();
    await _screen(tester, api);
    await _choosePair(tester);

    await tester.enterText(find.byKey(const ValueKey('party-offset-amount')), '700');
    await tester.tap(find.text('مراجعة وترحيل'));
    await tester.pumpAndSettle();

    // The review names the documents on both sides before anything is written.
    expect(find.text('مراجعة المقاصة'), findsOneWidget);
    expect(find.text('مستندات العميل'), findsOneWidget);
    expect(find.text('مستندات المورد'), findsOneWidget);

    await tester.tap(find.text('ترحيل المقاصة'));
    await tester.pumpAndSettle();

    expect(api.posts, ['/parties/offsets', '/parties/offsets/offset-1/post']);
    expect(api.created?['amount'], '700.0000');
    expect(api.created?['customerId'], 'c1');
    expect(api.created?['supplierId'], 's1');
  });

  testWidgets('names the two balances in plain words, with no working note on the screen', (tester) async {
    final api = _OffsetsApi();
    await _screen(tester, api);
    await _choosePair(tester);

    expect(find.text('رصيد العميل'), findsOneWidget);
    expect(find.text('رصيد المورد'), findsOneWidget);
    // The question a developer wrote beside the label never reaches the screen.
    expect(find.textContaining('ليه علينا'), findsNothing);
    expect(find.textContaining('علينا له'), findsNothing);
  });

  testWidgets('carries the date, the reference and the note into the document', (tester) async {
    final api = _OffsetsApi();
    await _screen(tester, api);
    await _choosePair(tester);

    final today = DateTime.now();
    final todayText = '${today.year.toString().padLeft(4, '0')}-'
        '${today.month.toString().padLeft(2, '0')}-'
        '${today.day.toString().padLeft(2, '0')}';

    // The date starts on today and is on the screen, not hidden in the request.
    expect(find.text(todayText), findsOneWidget);

    await tester.enterText(find.byKey(const ValueKey('party-offset-reference')), 'ورقة ٤٥');
    await tester.enterText(find.byKey(const ValueKey('party-offset-notes')), 'مقاصة نص الشهر');
    await tester.enterText(find.byKey(const ValueKey('party-offset-amount')), '700');
    await tester.tap(find.text('مراجعة وترحيل'));
    await tester.pumpAndSettle();

    // The review shows what will be written before it is written.
    expect(find.textContaining('التاريخ $todayText'), findsOneWidget);
    expect(find.textContaining('المرجع ورقة ٤٥'), findsOneWidget);

    await tester.tap(find.text('ترحيل المقاصة'));
    await tester.pumpAndSettle();

    expect(api.created?['offsetDate'], todayText);
    expect(api.created?['reference'], 'ورقة ٤٥');
    expect(api.created?['notes'], 'مقاصة نص الشهر');
  });

  testWidgets('shows the settlement in the list right after it is posted', (tester) async {
    final api = _OffsetsApi();
    await _screen(tester, api);
    await _choosePair(tester);

    expect(find.text('مفيش مقاصات لسه.'), findsOneWidget);

    await tester.enterText(find.byKey(const ValueKey('party-offset-reference')), 'REF-9');
    await tester.enterText(find.byKey(const ValueKey('party-offset-amount')), '700');
    await tester.tap(find.text('مراجعة وترحيل'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('ترحيل المقاصة'));
    await tester.pumpAndSettle();

    // The list is read again after posting: the document it just made is on it.
    expect(find.text('مفيش مقاصات لسه.'), findsNothing);
    expect(find.textContaining('POF-1'), findsOneWidget);
    expect(find.textContaining('REF-9'), findsOneWidget);
  });
}
