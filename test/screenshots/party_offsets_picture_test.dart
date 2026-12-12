import 'dart:io';
import 'dart:ui' as ui;

import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/parties/presentation/screens/party_offsets_screen.dart';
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
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async {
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
    if (path == '/parties/offsets') {
      return [
        {
          'id': 'o2', 'offsetNumber': 'POF-000004', 'offsetDate': '2026-12-10',
          'amount': '1000.0000', 'status': 'reversed',
          'customerName': 'النور للتجارة', 'supplierName': 'النور للتجارة',
          'reference': 'CANCEL-9', 'notes': 'مقاصة اتلغت',
        },
        {
          'id': 'o1', 'offsetNumber': 'POF-000003', 'offsetDate': '2026-12-08',
          'amount': '30000.0000', 'status': 'posted',
          'customerName': 'النور للتجارة', 'supplierName': 'النور للتجارة',
          'reference': 'ورقة ٤٥', 'notes': 'مقاصة نص الشهر',
        },
      ];
    }
    return const [];
  }

  @override
  Future<Map<String, dynamic>> getObject(String path, {Map<String, dynamic>? query}) async {
    if (path == '/parties/offsets/preview') {
      return {
        'asOf': '2026-12-12',
        'customerOpen': '52736.0000',
        'supplierOpen': '35700.0000',
        'customerSettleable': '52736.0000',
        'supplierSettleable': '35700.0000',
        'settleable': '35700.0000',
        'customerDocuments': [
          {'id': 'si1', 'number': 'SI-000015', 'date': '2026-11-20', 'total': '2736.0000', 'paid': '0.0000', 'open': '2736.0000'},
          {'id': 'si2', 'number': 'SI-000016', 'date': '2026-12-01', 'total': '50000.0000', 'paid': '0.0000', 'open': '50000.0000'},
        ],
        'supplierDocuments': [
          {'id': 'pi1', 'number': 'PI-000011', 'date': '2026-11-25', 'total': '30000.0000', 'paid': '0.0000', 'open': '30000.0000'},
          {'id': 'pi2', 'number': 'PI-000012', 'date': '2026-12-02', 'total': '5700.0000', 'paid': '0.0000', 'open': '5700.0000'},
        ],
      };
    }
    return <String, dynamic>{};
  }

  @override
  Future<Map<String, dynamic>> post(String path, {Object? body, String? idempotencyKey}) async =>
      {'id': 'o3', 'offsetNumber': 'POF-000005'};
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

  testWidgets('the settlement screen: balances, the document fields and the list', (tester) async {
    tester.view.physicalSize = const Size(1500, 1250);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final key = GlobalKey();
    await tester.pumpWidget(ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(_Api()),
        currentUserProvider.overrideWithValue(const AppUser(
          id: 'u1', username: 'accountant', fullName: 'Accountant', companyId: 'company-1',
          permissions: ['parties.suppliers.read', 'parties.suppliers.update', 'accounting.journal.post'],
        )),
      ],
      child: RepaintBoundary(
        key: key,
        child: MaterialApp(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const Scaffold(body: PartyOffsetsScreen()),
        ),
      ),
    ));
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'party-offsets-list-ar');

    await tester.tap(find.byType(DropdownButtonFormField<String>).first);
    await tester.pumpAndSettle();
    await tester.tap(find.textContaining('C-100').last);
    await tester.pumpAndSettle();
    await tester.tap(find.byType(DropdownButtonFormField<String>).last);
    await tester.pumpAndSettle();
    await tester.tap(find.textContaining('S-100').last);
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const ValueKey('party-offset-reference')), 'ورقة ٤٥');
    await tester.enterText(find.byKey(const ValueKey('party-offset-notes')), 'مقاصة نص الشهر');
    await tester.enterText(find.byKey(const ValueKey('party-offset-amount')), '30000');
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'party-offsets-form-ar');

    await tester.tap(find.text('مراجعة وترحيل'));
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'party-offsets-review-ar');
  });
}
