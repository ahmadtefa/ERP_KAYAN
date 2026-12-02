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

/// Answers the preview as the server does for a demo file on a company that
/// holds books, then refuses the restore with the body the real route sends.
class _RefusingData extends DataService {
  _RefusingData() : super(Dio());
  int restoreCalls = 0;

  @override
  Future<Map<String, dynamic>> inspectBackup(PickedFile file) async => const {
        'companyName': 'DEMO',
        'companyCode': 'DEMO',
        'belongsToThisCompany': true,
        'createdAt': '2026-12-02T00:00:00Z',
        'contains': {'account': 47},
        'current': {'account': 12},
        'warnings': <String>[],
      };

  @override
  Future<Map<String, dynamic>> restoreBackup(PickedFile file, {required bool replace}) async {
    restoreCalls++;
    final request = RequestOptions(path: '/backup/restore');
    throw DioException(
      requestOptions: request,
      type: DioExceptionType.badResponse,
      response: Response<Map<String, dynamic>>(
        requestOptions: request,
        statusCode: 400,
        data: const {
          'statusCode': 400,
          'code': 'BACKUP_DEMO_OVER_REAL_DATA',
          'title': 'Bad Request',
          'detail': 'This file is not this company\'s own backup. Nothing was changed.',
        },
      ),
    );
  }
}

void main() {
  for (final arabic in [true, false]) {
    testWidgets('demo file over a company with books: the refusal is on the screen (${arabic ? 'ar' : 'en'})', (tester) async {
      tester.view.physicalSize = const Size(1200, 2600);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final data = _RefusingData();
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
      expect(tester.widget<FilledButton>(restoreButton).onPressed, isNotNull);
      await tester.tap(restoreButton);
      await tester.pumpAndSettle();

      // The confirmation dialog: confirm it, as a person would.
      final confirm = find.descendant(of: find.byType(AlertDialog), matching: find.byType(FilledButton));
      expect(confirm, findsOneWidget);
      await tester.tap(confirm);
      await tester.pumpAndSettle();

      expect(data.restoreCalls, 1);
      expect(tester.takeException(), isNull);
      expect(find.byType(AlertDialog), findsNothing);
      if (arabic) {
        expect(find.textContaining('هذا الملف ليس نسخة هذه الشركة'), findsOneWidget);
        expect(find.textContaining('لم يتغير شيء'), findsOneWidget);
        expect(find.textContaining('ادخل إلى شركة فارغة أو أنشئ شركة جديدة'), findsOneWidget);
        expect(find.textContaining('رمز المساعدة: BACKUP_DEMO_OVER_REAL_DATA'), findsOneWidget);
      } else {
        expect(find.textContaining("This file is not this company's own backup"), findsOneWidget);
        expect(find.textContaining('Nothing changed.'), findsOneWidget);
        expect(find.textContaining('Support code: BACKUP_DEMO_OVER_REAL_DATA'), findsOneWidget);
      }
      // The panel is still usable afterwards: not stuck busy, the file is kept.
      expect(find.byType(LinearProgressIndicator), findsNothing);
      expect(find.text('company-backup.json'), findsOneWidget);
    });
  }
}
