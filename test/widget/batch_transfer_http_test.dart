/// These drive the real screen against a live API on a real database, so they
/// need the bridge runners (scripts/run-location-*bridge.mjs) rather than a
/// plain `flutter test` run. The acceptance job excludes this tag and runs the
/// bridges in their own steps: excluded is honest, a silent skip is not.
@Tags(['location-bridge'])
library;

import 'dart:io';

import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/network/api_client.dart';
import 'package:erp_kayan/features/auth/domain/entities/app_user.dart';
import 'package:erp_kayan/features/auth/presentation/providers/auth_providers.dart';
import 'package:erp_kayan/features/inventory/presentation/widgets/batch_operation_dialog.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'test_harness.dart';

void main() {
  testWidgets(
    'actual transfer dialog sends named source and target into migrated SQL',
    (tester) async {
      HttpOverrides.global = null;
      tester.view.physicalSize = const Size(1400, 1100);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final api = ApiClient(
        AppConfig.forLocalServer('http://127.0.0.1:3222/api/v1'),
        FakeTokenStore(),
      );
      late Map<String, dynamic> setup;
      await tester.runAsync(() async {
        setup = await api.get('/setup');
      });
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            apiClientProvider.overrideWithValue(api),
            currentUserProvider.overrideWithValue(
              const AppUser(
                id: '33333333-3333-4333-8333-333333333333',
                username: 'test',
                fullName: 'Synthetic',
                companyId: '11111111-1111-4111-8111-111111111111',
                branchId: '22222222-2222-4222-8222-222222222222',
                permissions: ['inventory.batches.transfer'],
              ),
            ),
          ],
          child: MaterialApp(
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            home: Builder(
              builder: (context) => Scaffold(
                body: TextButton(
                  onPressed: () => showBatchOperationDialog(
                    context,
                    operation: BatchOperation.transfer,
                    batch: Map<String, dynamic>.from(setup['batch'] as Map),
                    warehouses: (setup['warehouses'] as List)
                        .map((x) => Map<String, dynamic>.from(x as Map))
                        .toList(),
                  ),
                  child: const Text('Open transfer'),
                ),
              ),
            ),
          ),
        ),
      );
      Future<void> settle() async {
        // A busy indicator animates forever, so pumpAndSettle can never settle
        // while one is on screen - it spins fake time to its limit and throws
        // "pumpAndSettle timed out". The transfer is a real request against a
        // real database, so the wait has to be real time: pump until the
        // spinner is gone (ten seconds at most), then settle.
        for (var i = 0; i < 200; i++) {
          await tester.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 50)),
          );
          await tester.pump(const Duration(milliseconds: 100));
          if (find.byType(CircularProgressIndicator).evaluate().isEmpty) break;
        }
        await tester.pumpAndSettle();
      }

      // The options come from the API, so they arrive after the field is on
      // screen: waiting for the text to appear is the only honest wait. A fixed
      // delay passes on a fast machine and fails on a slow one.
      Future<void> waitFor(Finder finder, String what) async {
        for (var i = 0; i < 200; i++) {
          if (finder.evaluate().isNotEmpty) return;
          await tester.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 50)),
          );
          await tester.pump(const Duration(milliseconds: 100));
        }
        // The evidence has to say what was on screen when the wait failed, or
        // the next run costs another hour to learn the same nothing.
        final seen = [
          for (final element in find.byType(Text, skipOffstage: false).evaluate())
            if ((element.widget as Text).data != null)
              (element.widget as Text).data!,
        ];
        // ignore: avoid_print
        print('BRIDGE-DEBUG "$what" never appeared; texts on screen: $seen');
      }

      Future<void> choose(String label, String option) async {
        final field = find.widgetWithText(DropdownButtonFormField<String>, label);
        final button = find.descendant(
          of: field,
          matching: find.byType(DropdownButton<String>),
        );
        // A dropdown with no items opens nothing at all: the tap is swallowed
        // and the next finder sees an empty screen. Wait for the options the
        // API sends before opening it.
        for (var i = 0; i < 200; i++) {
          final ready = button.evaluate().isNotEmpty &&
              (tester.widget<DropdownButton<String>>(button.first).items ?? [])
                  .isNotEmpty;
          if (ready) break;
          await tester.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 50)),
          );
          await tester.pump(const Duration(milliseconds: 100));
        }
        await tester.tap(button);
        await tester.pumpAndSettle();
        await waitFor(find.text(option), '$label -> $option');
        await tester.tap(find.text(option).last);
        await settle();
      }

      await tester.tap(find.text('Open transfer'));
      await settle();
      await choose('To warehouse', 'W2 • Overflow');
      await tester.enterText(
        find.widgetWithText(TextFormField, 'Quantity'),
        '3',
      );
      await choose('Source location', 'A-01 • Aisle A shelf 1');
      await choose('Destination location (optional)', 'Z-01 • Target shelf');
      await tester.tap(find.widgetWithText(FilledButton, 'Transfer'));
      await settle();
      expect(find.byType(AlertDialog), findsNothing);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump(const Duration(seconds: 6));
      expect(tester.takeException(), isNull);
    },
    skip: Platform.environment['KAYAN_TRANSFER_LOCATION_UI'] != '1',
  );
}
