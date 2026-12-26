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
  Future<Map<String, dynamic>> settings() async => const {
        'intervalHours': 168, 'retentionCount': 14, 'destinationPath': null, 'startHour': 2,
      };
  @override
  Future<Map<String, dynamic>> status() async => const {
        'enabled': true, 'intervalHours': 168, 'retentionCount': 14, 'lastRun': null, 'nextDueAt': null,
      };
  @override
  Future<List<Map<String, dynamic>>> history() async => const [];
}

/// Answers the preview, then restores the file the way the server does when it
/// had to leave something out: the rows are in, and the answer carries what it
/// could not take.
class _RestoringData extends DataService {
  _RestoringData() : super(Dio());

  @override
  Future<Map<String, dynamic>> inspectBackup(PickedFile file) async => const {
        'companyName': 'شركة المروه',
        'companyCode': 'KAYAN',
        'belongsToThisCompany': true,
        'createdAt': '2026-12-02T00:00:00Z',
        'contains': {'account': 34},
        'current': {'account': 0},
        'warnings': <String>[],
      };

  @override
  Future<Map<String, dynamic>> restoreBackup(PickedFile file, {required bool replace}) async => {
        'companyId': '11111111-1111-4111-8111-111111111111',
        'companyName': 'شركة المروه',
        'createdAt': '2026-12-02T00:00:00Z',
        'replaced': true,
        'written': const {'account': 34, 'item': 300},
        'total': 334,
        'safetyBackup': 'kayan-safety.json',
        'skipped': const [
          {
            'table': 'budget',
            'kind': 'DUPLICATE_KEY',
            'count': 1,
            'keys': ['costCenterId="cc1", accountId="a1"'],
          },
        ],
        'warnings': const [
          'تم تخطي 1 صف من جدول «budget» لأن الملف بيكرر مفتاح البرنامج بيعتبره فريد.',
          'الملف فيه 1 باركود مكرر على 2 صنف/وحدة، منهم: 62000100000 (2).',
        ],
      };
}

void main() {
  testWidgets('a restore that left rows out says so on the screen, not only in a log', (tester) async {
    tester.view.physicalSize = const Size(1200, 2600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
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
        dataServiceProvider.overrideWithValue(_RestoringData()),
        backupFilePickerProvider.overrideWithValue(() async => PickedFile(
              name: 'company-backup.json',
              bytes: utf8.encode('{}'),
              mimeType: 'application/json',
            )),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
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
    expect(confirm, findsOneWidget);
    await tester.tap(confirm);
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
    // The restore finished, and what it could not take is on the screen.
    expect(find.textContaining('تم تخطي 1 صف من جدول «budget»'), findsOneWidget);
    expect(find.textContaining('62000100000'), findsOneWidget);
    expect(find.byIcon(Icons.warning_amber_outlined), findsWidgets);
    // The counts of what was restored are still there next to it.
    expect(find.textContaining('34'), findsWidgets);
  });
}
