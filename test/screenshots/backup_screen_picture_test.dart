import 'dart:io';
import 'dart:ui' as ui;

import 'package:dio/dio.dart';
import 'package:erp_kayan/app/theme/app_theme.dart';
import 'package:erp_kayan/core/config/app_config.dart';
import 'package:erp_kayan/features/data/presentation/providers/data_providers.dart';
import 'package:erp_kayan/features/data/presentation/screens/backup_screen.dart';
import 'package:erp_kayan/features/data/presentation/widgets/auto_backup_section.dart';
import 'package:erp_kayan/l10n/generated/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../widget/test_harness.dart';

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
    'fullRestoreReasons': ['not in this picture'],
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

Future<void> _shoot(WidgetTester tester, GlobalKey key, String name) async {
  await tester.runAsync(() async {
    final boundary =
        key.currentContext!.findRenderObject() as RenderRepaintBoundary;
    final image = await boundary.toImage();
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    await screenshotFile('$name.png').writeAsBytes(bytes!.buffer.asUint8List());
  });
}

void main() {
  setUpAll(() async {
    final loader = FontLoader('IBMPlexSansArabic');
    for (final w in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
      loader.addFont(
        Future.value(
          ByteData.sublistView(
            File('assets/fonts/IBMPlexSansArabic-$w.ttf').readAsBytesSync(),
          ),
        ),
      );
    }
    await loader.load();
    await (FontLoader('MaterialIcons')..addFont(
          Future.value(
            ByteData.sublistView(File(materialIconsFontPath).readAsBytesSync()),
          ),
        ))
        .load();
  });

  testWidgets('the backup and restore screen', (tester) async {
    tester.view.physicalSize = const Size(1366, 768);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final key = GlobalKey();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          appConfigProvider.overrideWithValue(
            AppConfig(
              environment: AppEnvironment.production,
              apiBaseUrl: 'http://screenshot.invalid/api/v1',
              connectTimeout: const Duration(seconds: 1),
              receiveTimeout: const Duration(seconds: 1),
            ),
          ),
          backupSummaryProvider.overrideWith(
            (ref) async => const {
              'companyName': 'شركة تجريبية',
              'contains': <String, int>{
                'accounts': 84,
                'parties': 132,
                'items': 240,
                'invoices': 1105,
              },
              'total': 1561,
            },
          ),
          fullBackupServiceProvider.overrideWithValue(_FakeFullBackupService()),
          systemBackupServiceProvider.overrideWithValue(
            _FakeSystemBackupService(),
          ),
          autoBackupServiceProvider.overrideWithValue(_FakeAutoBackupService()),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          locale: const Locale('ar'),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: RepaintBoundary(
            key: key,
            child: const Scaffold(body: BackupScreen()),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await _shoot(tester, key, 'backup-ar');
  });
}
