import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/parties/presentation/widgets/party_statement_dialog.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

/// «مقاصة الأطراف» as the accountant sees it: the two balances in plain words,
/// the date, reference and note the document carries, and the settlements the
/// program already holds.
class _Api extends ApiClient {
  _Api() : super(AppConfig.forLocalServer('http://screenshot.invalid/api/v1'), FakeTokenStore());

  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async {
    if (path.contains('/summary/')) {
      return {
        'party': {'id': 'c1'},
        'totals': {
          'invoiced': '52736.0000', 'paid': '0.0000', 'settled': '30000.0000',
          'outstanding': '22736.0000', 'openingBalance': '0.0000', 'onAccount': '0.0000',
          'netBalance': '22736.0000', 'overdue': '0.0000', 'invoices': 2, 'vouchers': 0,
        },
        'recentDocuments': [],
      };
    }
    if (path.contains('/statement/')) {
      return {
        'openingBalance': '0.0000', 'totalDebit': '52736.0000', 'totalCredit': '30000.0000',
        'closingBalance': '22736.0000',
        'totals': {'invoiced': '52736.0000', 'paid': '0.0000', 'settled': '30000.0000', 'closingBalance': '22736.0000'},
        'rows': [
          {'date': '2026-12-01', 'type': 'SALES_INVOICE', 'id': 'a', 'number': 'SI-000015', 'description': '', 'status': 'POSTED', 'debit': '2736.0000', 'credit': '0.0000', 'balance': '2736.0000'},
          {'date': '2026-12-02', 'type': 'SALES_INVOICE', 'id': 'b', 'number': 'SI-000016', 'description': '', 'status': 'POSTED', 'debit': '50000.0000', 'credit': '0.0000', 'balance': '52736.0000'},
          {'date': '2026-12-12', 'type': 'PARTY_OFFSET', 'id': 'c', 'number': 'POF-000003', 'description': 'ورقة ٤٥ - مقاصة نص الشهر', 'status': 'POSTED', 'debit': '0.0000', 'credit': '30000.0000', 'balance': '22736.0000'},
        ],
      };
    }
    return <String, dynamic>{};
  }
}

Future<void> _shoot(WidgetTester tester, GlobalKey key, String name) async {
  await tester.runAsync(() async {
    final boundary = key.currentContext!.findRenderObject() as RenderRepaintBoundary;
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
  });
}

void main() {
  setUpAll(() async {
    final loader = FontLoader('IBMPlexSansArabic');
    for (final w in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
      loader.addFont(Future.value(ByteData.sublistView(File('assets/fonts/IBMPlexSansArabic-$w.ttf').readAsBytesSync())));
    }
    await loader.load();
    await (FontLoader('MaterialIcons')
          ..addFont(Future.value(ByteData.sublistView(File(materialIconsFontPath).readAsBytesSync()))))
        .load();
  });

  testWidgets('the customer statement after a settlement', (tester) async {
    tester.view.physicalSize = const Size(1300, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final key = GlobalKey();
    await tester.pumpWidget(ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(_Api()),
        currentUserProvider.overrideWithValue(const AppUser(
          id: 'u1', username: 'accountant', fullName: 'Accountant', companyId: 'company-1',
          permissions: ['parties.customers.read'],
        )),
      ],
      child: RepaintBoundary(
        key: key,
        child: MaterialApp(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Builder(builder: (context) => Scaffold(body: Center(
            child: TextButton(
              onPressed: () => showPartyStatementDialog(context, isCustomer: true, party: const {'id': 'c1', 'nameAr': 'النور للتجارة', 'nameEn': 'Al Noor', 'code': 'C-100'}),
              child: const Text('open'),
            ),
          ))),
        ),
      ),
    ));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'party-statement-after-settlement-ar');
    expect(find.textContaining('المقاصة'), findsWidgets);
  });
}
