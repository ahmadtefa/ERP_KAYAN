import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/widgets/bulk_reprice_dialog.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

/// The bulk reprice, as a person meets it: one percent, a preview that shows
/// every old price beside its new one, and an apply that is only offered once
/// the numbers have been read.
class _RepriceApi extends ApiClient {
  _RepriceApi() : super(AppConfig.forLocalServer('http://127.0.0.1:3210/api/v1'), FakeTokenStore());

  Map<String, dynamic>? previewBody;
  Map<String, dynamic>? applyBody;

  @override
  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) async {
    if (path == '/inventory/categories') {
      return [
        {'id': 'cat-1', 'nameAr': 'أدوات'},
      ];
    }
    if (path == '/inventory/items') {
      return [
        {'id': 'item-1', 'code': '2001', 'nameAr': 'صنف تجريبي'},
      ];
    }
    return const [];
  }

  @override
  Future<Map<String, dynamic>> post(String path, {Object? body, String? idempotencyKey}) async {
    if (path == '/inventory/items/reprice/preview') {
      previewBody = Map<String, dynamic>.from(body as Map);
      return {
        'percent': '10.00',
        'direction': 'decrease',
        'rounding': '0.50',
        'counts': {'total': 2, 'changing': 1, 'belowCost': 1, 'unchanged': 1},
        'fingerprint': 'fingerprint-1',
        'rows': [
          {
            'itemId': 'item-1',
            'code': '2001',
            'nameAr': 'صنف تجريبي',
            'unit': 'علبة',
            'currentPrice': '21.00',
            'newPrice': '18.50',
            'averageCost': '18.40',
            'newMarginPercent': '-0.54',
            'warnings': ['BELOW_COST'],
          },
          {
            'itemId': 'item-2',
            'code': '2002',
            'nameAr': 'صنف ثابت',
            'unit': 'كيس',
            'currentPrice': '10.00',
            'newPrice': '10.00',
            'averageCost': '5.00',
            'newMarginPercent': '50.00',
            'warnings': ['UNCHANGED'],
          },
        ],
      };
    }
    if (path == '/inventory/items/reprice/apply') {
      applyBody = Map<String, dynamic>.from(body as Map);
      return {'batchNumber': 'RP-20261220-A1B2C3', 'changed': 1, 'skipped': 1, 'rows': const []};
    }
    return const {};
  }
}

Future<void> _pump(WidgetTester tester, _RepriceApi api) async {
  await tester.pumpWidget(
    ProviderScope(
      overrides: [apiClientProvider.overrideWithValue(api)],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => showBulkRepriceDialog(context, canSeeCost: true),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('the preview shows the old price, the new one and the warnings', (tester) async {
    final api = _RepriceApi();
    await _pump(tester, api);

    await tester.tap(find.text('معاينة'));
    await tester.pumpAndSettle();

    expect(api.previewBody?['percent'], '10');
    expect(api.previewBody?['direction'], 'increase');
    expect(api.previewBody?['scope'], {'all': true});
    // The row that would sell under its own cost is named as such.
    expect(find.text('تحت التكلفة'), findsOneWidget);
    expect(find.text('ما اتغيرش'), findsOneWidget);
    expect(find.text('18.50'), findsOneWidget);
    expect(find.text('21.00'), findsOneWidget);
  });

  testWidgets('applying carries the preview fingerprint and reports the batch', (tester) async {
    final api = _RepriceApi();
    await _pump(tester, api);

    await tester.tap(find.text('معاينة'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('تطبيق'));
    await tester.pumpAndSettle();
    // The confirmation says how many prices move before anything is written.
    expect(find.textContaining('هيتغير سعر 1 صنف'), findsOneWidget);
    // The confirmation dialog has its own apply button; the one in the
    // dialog behind it is the same word, so the last one is the confirmation.
    await tester.tap(find.widgetWithText(FilledButton, 'تطبيق').last);
    await tester.pumpAndSettle();

    expect(api.applyBody?['fingerprint'], 'fingerprint-1');
    expect(find.textContaining('RP-20261220-A1B2C3'), findsOneWidget);
    expect(find.textContaining('اتغيّر سعر 1 صنف'), findsOneWidget);
  });

  testWidgets('nothing can be applied before a preview has been read', (tester) async {
    final api = _RepriceApi();
    await _pump(tester, api);

    final apply = tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'تطبيق').first);
    expect(apply.onPressed, isNull);
  });
}
