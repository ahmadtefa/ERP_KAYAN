import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/screens/stock_documents_screen.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// Answers every read with an empty page, so the screen settles on its empty
/// state instead of a list.
class _EmptyApi extends ApiClient {
  _EmptyApi()
    : super(
        AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'),
        FakeTokenStore(),
      );

  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async => const [];

  @override
  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {'items': <Object>[], 'total': 0};

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async => const {'items': <Object>[], 'total': 0};
}

const _user = AppUser(
  id: 'u',
  username: 'u',
  fullName: 'User',
  companyId: 'c',
  branchId: 'b',
  isSuperAdmin: true,
);

/// Answers the reads the create dialog makes: the branch's stores, and nothing
/// else. The dialog is the part under test here, not the list behind it.
class _StoresApi extends _EmptyApi {
  @override
  Future<List<Map<String, dynamic>>> getList(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path.contains('warehouses')) {
      return [
        {
          'id': 'wh-1',
          'code': 'MAIN',
          'nameEn': 'Main store',
          'nameAr': 'المخزن الرئيسي',
          'isDefault': true,
        },
      ];
    }
    return const [];
  }

  @override
  Future<Map<String, dynamic>> getObject(
    String path, {
    Map<String, dynamic>? query,
  }) async {
    if (path.contains('by-barcode')) {
      final code = Uri.decodeComponent(path.split('/').last);
      final milk = code.startsWith('1');
      return {
        'item': {
          'id': milk ? 'it-1' : 'it-2',
          'code': milk ? 'MILK-1L' : 'SUGAR-1K',
          'nameEn': milk ? 'Milk 1L' : 'Sugar 1kg',
          'nameAr': milk ? 'حليب ١ لتر' : 'سكر ١ كجم',
          'unit': 'piece',
          'isStockTracked': true,
        },
        'unit': 'piece',
        'matched': 'item',
        'factor': '1',
      };
    }
    return const {'items': <Object>[], 'total': 0};
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('the empty stock-document state says what happened and the next step', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1700, 1000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_EmptyApi()),
          currentUserProvider.overrideWithValue(_user),
        ],
        child: const MaterialApp(
          locale: Locale('en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(body: StockDocumentsScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.textContaining('No stock documents'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('the dialog says what each press does, in the document\'s own terms', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1400, 950);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_StoresApi()),
          currentUserProvider.overrideWithValue(_user),
        ],
        child: const MaterialApp(
          locale: Locale('en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(body: StockDocumentsScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('New document').first);
    await tester.pumpAndSettle();

    // The two presses are told apart on the screen, not only by their labels.
    final effect = find.byKey(const ValueKey('stock-document-effect'));
    expect(effect, findsOneWidget);
    expect(
      find.descendant(
        of: effect,
        matching: find.textContaining('keeps the document as a draft'),
      ),
      findsOneWidget,
    );
    // A count is described as what a count does, with the figures typed so far.
    expect(
      find.descendant(of: effect, matching: find.textContaining('sets the balance')),
      findsOneWidget,
    );
    expect(
      find.descendant(of: effect, matching: find.textContaining('0 line(s)')),
      findsOneWidget,
    );
    expect(
      find.descendant(of: effect, matching: find.textContaining('total')),
      findsNothing,
    );

    // Changing the kind changes what the document will do, in the same place.
    await tester.tap(find.text('Count').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Transfer').last);
    await tester.pumpAndSettle();
    expect(
      find.descendant(of: effect, matching: find.textContaining('moves the quantity')),
      findsOneWidget,
    );
    // Nothing that was there before is gone: the transfer still names both
    // stores, and the items section still takes lines and scans.
    expect(find.text('To store'), findsOneWidget);
    expect(find.text('Items and quantities'), findsOneWidget);
    expect(find.byKey(const ValueKey('stock-document-barcode')), findsOneWidget);

    expect(tester.takeException(), isNull);
  });

  testWidgets('a total appears only when the lines count the same thing', (tester) async {
    tester.view.physicalSize = const Size(1400, 950);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiClientProvider.overrideWithValue(_StoresApi()),
          currentUserProvider.overrideWithValue(_user),
        ],
        child: const MaterialApp(
          locale: Locale('en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(body: StockDocumentsScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('New document').first);
    await tester.pumpAndSettle();

    final effect = find.byKey(const ValueKey('stock-document-effect'));
    // One line, then a second line of a different item: no total is printed,
    // because the two figures count different things.
    await tester.enterText(find.byKey(const ValueKey('stock-document-barcode')), '1111');
    await tester.pump();
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('stock-document-barcode')), '2222');
    await tester.pump();
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();

    expect(find.descendant(of: effect, matching: find.textContaining('2 line(s)')), findsOneWidget);
    expect(find.descendant(of: effect, matching: find.textContaining('total')), findsNothing);
  });
}
