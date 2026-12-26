import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/core/platform/picked_file.dart';
import 'package:erp_kayan/features/data/presentation/providers/data_providers.dart';
import 'package:erp_kayan/features/data/presentation/screens/backup_screen.dart';
import 'package:erp_kayan/features/data/presentation/widgets/auto_backup_section.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _FullBackup extends FullBackupService {
  _FullBackup() : super(Dio());
  @override
  Future<Map<String, dynamic>> capabilities() async => const {};
  @override
  Future<List<Map<String, dynamic>>> list() async => const [];
}

class _SystemBackup extends SystemBackupService {
  _SystemBackup() : super(Dio());
  @override
  Future<Map<String, dynamic>> capabilities() async => const {
        'available': true,
        'fullRestoreSupported': false,
        'fullRestoreReasons': ['not in this test'],
      };
  @override
  Future<List<Map<String, dynamic>>> list() async => const [];
  @override
  Future<Map<String, dynamic>> status() async => const {
        'maintenance': false,
        'journal': {'unfinished': false},
      };
}

class _AutoBackup extends AutoBackupService {
  _AutoBackup() : super(Dio());
  @override
  Future<Map<String, dynamic>> status() async => const {
        'enabled': false,
        'schedule': 'daily',
        'keep': 7,
        'hour': 2,
        'lastAt': null,
        'lastOk': null,
        'directory': '',
      };
  @override
  Future<Map<String, dynamic>> save(Map<String, dynamic> body) async => body;
}

/// A restore that succeeded but says the file does not carry two tables.
class _RestoringData extends DataService {
  _RestoringData() : super(Dio());

  @override
  Future<Map<String, dynamic>> inspectBackup(PickedFile file) async => const {
        'companyName': 'Synthetic',
        'companyCode': 'SYN-1',
        'belongsToThisCompany': true,
        'createdAt': '2026-12-02T00:00:00Z',
        'contains': {'item': 3},
        'current': {'item': 0},
        'warnings': <String>[],
      };

  @override
  Future<Map<String, dynamic>> restoreBackup(PickedFile file, {required bool replace}) async => const {
        'companyId': '11111111-1111-4111-8111-111111111111',
        'companyName': 'Synthetic',
        'createdAt': '2026-12-02T00:00:00Z',
        'replaced': false,
        'written': {'item': 3},
        'total': 3,
        'safetyBackup': 'safety.json.gz',
        'addons': {'agriculture': '1.4.4'},
        'notInBackup': ['brick_orders', 'brick_order_consumptions'],
      };
}

void main() {
  for (final arabic in [true, false]) {
    testWidgets('a restore says which tables the file did not carry (${arabic ? 'ar' : 'en'})', (tester) async {
      tester.view.physicalSize = const Size(1200, 2600);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final data = _RestoringData();
      await tester.pumpWidget(ProviderScope(
        overrides: [
          appConfigProvider.overrideWithValue(AppConfig(
            environment: AppEnvironment.production,
            apiBaseUrl: 'http://unused.invalid/api/v1',
            connectTimeout: const Duration(seconds: 1),
            receiveTimeout: const Duration(seconds: 1),
          )),
          backupSummaryProvider.overrideWith((ref) async => const {
                'companyName': 'Synthetic', 'contains': <String, int>{}, 'total': 0,
              }),
          fullBackupServiceProvider.overrideWithValue(_FullBackup()),
          systemBackupServiceProvider.overrideWithValue(_SystemBackup()),
          autoBackupServiceProvider.overrideWithValue(_AutoBackup()),
          dataServiceProvider.overrideWithValue(data),
          backupFilePickerProvider.overrideWithValue(() async => PickedFile(
                name: 'company-backup.json',
                bytes: utf8.encode('{}'),
                mimeType: 'application/json',
              )),
        ],
        child: MaterialApp(
          locale: Locale(arabic ? 'ar' : 'en'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: const Scaffold(body: BackupScreen()),
        ),
      ));
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.byIcon(Icons.folder_open_outlined).first);
      await tester.tap(find.byIcon(Icons.folder_open_outlined).first);
      await tester.pumpAndSettle();

      final restoreButton = find.widgetWithIcon(FilledButton, Icons.restore);
      await tester.ensureVisible(restoreButton);
      await tester.tap(restoreButton);
      await tester.pumpAndSettle();

      final confirm = find.descendant(of: find.byType(AlertDialog), matching: find.byType(FilledButton));
      await tester.tap(confirm.first);
      await tester.pumpAndSettle();

      // The tables the file does not carry are on the screen, named.
      expect(find.textContaining('brick_orders'), findsOneWidget);
      expect(find.textContaining('brick_order_consumptions'), findsOneWidget);
    });
  }
}
