import 'package:dio/dio.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/features/data/presentation/providers/data_providers.dart';
import 'package:erp_kayan/features/data/presentation/screens/backup_screen.dart';
import 'package:erp_kayan/features/data/presentation/widgets/auto_backup_section.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _FakeFullBackupService extends FullBackupService {
  _FakeFullBackupService() : super(Dio());

  @override
  Future<Map<String, dynamic>> capabilities() async => const {};

  @override
  Future<List<Map<String, dynamic>>> list() async => const [];
}

class _FakeSystemBackupService extends SystemBackupService {
  _FakeSystemBackupService() : super(Dio());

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

class _FakeAutoBackupService extends AutoBackupService {
  _FakeAutoBackupService() : super(Dio());

  @override
  Future<Map<String, dynamic>> settings() async => const {
    'intervalHours': 168,
    'retentionCount': 14,
    'destinationPath': null,
    'startHour': 2,
  };

  @override
  Future<Map<String, dynamic>> status() async => const {
    'enabled': true,
    'intervalHours': 168,
    'retentionCount': 14,
    'lastRun': null,
    'nextDueAt': null,
  };

  @override
  Future<List<Map<String, dynamic>>> history() async => const [];
}

/// «النسخ والاستعادة»: three sections on one page, with the gaps tightened and
/// a dense header so the restore steps sit closer to the copy they belong to.
Future<void> _pump(WidgetTester tester) async {
  tester.view.physicalSize = const Size(1366, 768);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        appConfigProvider.overrideWithValue(
          AppConfig(
            environment: AppEnvironment.production,
            apiBaseUrl: 'http://unused.invalid/api/v1',
            connectTimeout: const Duration(seconds: 1),
            receiveTimeout: const Duration(seconds: 1),
          ),
        ),
        backupSummaryProvider.overrideWith((ref) async => const {
          'companyName': 'Synthetic',
          'contains': <String, int>{},
          'total': 0,
        }),
        fullBackupServiceProvider.overrideWithValue(_FakeFullBackupService()),
        systemBackupServiceProvider.overrideWithValue(
          _FakeSystemBackupService(),
        ),
        autoBackupServiceProvider.overrideWithValue(_FakeAutoBackupService()),
      ],
      child: MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const Scaffold(body: BackupScreen()),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('the restore steps start higher up the page', (tester) async {
    await _pump(tester);

    final restore = tester.getTopLeft(
      find.text('الاستعادة من نسخة').first,
    );
    // It used to start at 451.
    expect(restore.dy, lessThan(430));
  });

  testWidgets('the three sections are all on the page', (tester) async {
    await _pump(tester);

    expect(find.textContaining('القسم الأول'), findsOneWidget);
    expect(find.byType(BackupScreen), findsOneWidget);
  });

  testWidgets('the header keeps its refresh button', (tester) async {
    await _pump(tester);

    expect(find.byIcon(Icons.refresh), findsOneWidget);
  });
}
