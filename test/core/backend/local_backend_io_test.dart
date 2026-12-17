import 'dart:io';

import 'package:erp_kayan/core/backend/local_backend_io.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('damaged-licence diagnostics', () {
    test('keeps only an enforced and healthy database server for diagnostics', () {
      final health = <String, dynamic>{
        'status': 'ok',
        'database': 'up',
        'license': {
          'enforcement': 'enforce',
          'configured': false,
          'stateError': 'LICENSE_STATE_DAMAGED',
        },
      };
      expect(keepServerForLicenceDiagnostics(health), isTrue);
      // A missing verification key also needs a diagnostics-only server. It
      // must not turn an unconfigured or warn-mode server into a ready one.
      expect(
        keepServerForLicenceDiagnostics({
          ...health,
          'license': {'enforcement': 'enforce', 'configured': false},
        }),
        isTrue,
      );
      expect(
        keepServerForLicenceDiagnostics({
          ...health,
          'license': {'enforcement': 'warn', 'configured': false},
        }),
        isFalse,
      );
      expect(
        keepServerForLicenceDiagnostics({
          ...health,
          'license': {'enforcement': 'enforce'},
        }),
        isFalse,
      );
      expect(keepServerForLicenceDiagnostics(null), isFalse);
      expect(keepServerForLicenceDiagnostics({...health, 'database': 'down'}), isFalse);
      expect(keepServerForLicenceDiagnostics({...health, 'status': 'degraded'}), isFalse);
      expect(
        keepServerForLicenceDiagnostics({
          ...health,
          'license': {'enforcement': 'warn', 'stateError': 'LICENSE_STATE_DAMAGED'},
        }),
        isFalse,
      );
      expect(
        keepServerForLicenceDiagnostics({
          ...health,
          'license': {'enforcement': 'enforce', 'configured': true},
        }),
        isFalse,
      );
    });
  });

  group('KayanDatabaseConfig', () {
    test('recovery requires both matching database identities', () {
      const url = 'postgresql://erp_app:password@127.0.0.1:5432/erp_kayan';
      expect(KayanDatabaseConfig.hasMatchingDatabaseIdentity(url, 'erp_kayan'), isTrue);
      expect(KayanDatabaseConfig.hasMatchingDatabaseIdentity(url, 'other'), isFalse);
      expect(KayanDatabaseConfig.hasMatchingDatabaseIdentity(url, null), isFalse);
      expect(KayanDatabaseConfig.hasMatchingDatabaseIdentity(null, 'erp_kayan'), isFalse);
      expect(KayanDatabaseConfig.hasMatchingDatabaseIdentity('postgresql://localhost/', ''), isFalse);
    });
    test('matches the PostgreSQL port the Windows installer provisions', () {
      // The shipped Setup puts the bundled cluster on 5432. It used to be 5433
      // here - the port of the older development cluster - so a copy without a
      // readable settings file went looking for a database the installer never
      // creates, and could find a previous installation's company instead.
      expect(KayanDatabaseConfig.port, 5432);
    });

    test('encodes application database credentials in its URL', () {
      final url = KayanDatabaseConfig.buildDatabaseUrl(
        username: 'erp@app',
        password: 'p@ss:/?#',
      );

      expect(
        url,
        'postgresql://erp%40app:p%40ss%3A%2F%3F%23@127.0.0.1:5432/erp_kayan?schema=public',
      );
      final uri = Uri.parse(url);
      expect(uri.host, KayanDatabaseConfig.host);
      expect(uri.port, KayanDatabaseConfig.port);
      expect(uri.pathSegments.first, KayanDatabaseConfig.databaseName);
    });

    test('recognizes only the configured local database endpoint', () {
      expect(
        KayanDatabaseConfig.isLocalDatabaseUrl(
          'postgresql://erp_app:secret@127.0.0.1:5433/erp_kayan?schema=public',
        ),
        isFalse,
      );
      expect(
        KayanDatabaseConfig.isLocalDatabaseUrl(
          'postgresql://erp_app:secret@127.0.0.1:5432/erp_kayan',
        ),
        isTrue,
      );
      expect(
        KayanDatabaseConfig.isLocalDatabaseUrl(
          'postgresql://erp_app:secret@127.0.0.1:5434/erp_kayan',
        ),
        isFalse,
      );
      expect(KayanDatabaseConfig.isLocalDatabaseUrl(null), isFalse);
    });

    test('accepts the new-company database this product itself creates', () {
      // A new company (or a safe reset) gets erp_kayan_<timestamp> on the same
      // cluster. Refusing it here would call the installation's own database a
      // foreign one - the mistake that made "a new company" fail at the end of
      // Setup.
      expect(
        KayanDatabaseConfig.isLocalDatabaseUrl(
          'postgresql://erp_app:secret@127.0.0.1:5432/'
          'erp_kayan_20261027120000?schema=public',
        ),
        isTrue,
      );
      // Still anchored: another role, another name, another server.
      expect(
        KayanDatabaseConfig.isLocalDatabaseUrl(
          'postgresql://postgres:secret@127.0.0.1:5432/'
          'erp_kayan_20261027120000?schema=public',
        ),
        isFalse,
      );
      expect(
        KayanDatabaseConfig.isLocalDatabaseUrl(
          'postgresql://erp_app:secret@127.0.0.1:5432/erp_kayan_other',
        ),
        isFalse,
      );
      expect(
        KayanDatabaseConfig.isLocalDatabaseUrl(
          'postgresql://erp_app:secret@127.0.0.1:5432/erp_kayan_2026102712000',
        ),
        isFalse,
      );
      expect(
        KayanDatabaseConfig.isLocalDatabaseUrl(
          'postgresql://erp_app:secret@192.168.1.5:5432/erp_kayan',
        ),
        isFalse,
      );
    });

    test('reads the database name out of a connection string', () {
      expect(
        KayanDatabaseConfig.databaseNameFromUrl(
          'postgresql://erp_app:secret@127.0.0.1:5432/erp_kayan_20261027120000'
          '?schema=public',
        ),
        'erp_kayan_20261027120000',
      );
      expect(KayanDatabaseConfig.databaseNameFromUrl(null), isNull);
      expect(KayanDatabaseConfig.databaseNameFromUrl(''), isNull);
      expect(
        KayanDatabaseConfig.databaseNameFromUrl('postgresql://host:5432'),
        isNull,
      );
    });

    test('builds the admin URL on the same provisioned PostgreSQL port', () {
      final uri = Uri.parse(
        KayanDatabaseConfig.buildAdminDatabaseUrl(password: 'admin-secret'),
      );

      expect(uri.host, KayanDatabaseConfig.host);
      expect(uri.port, KayanDatabaseConfig.port);
      expect(uri.pathSegments.single, KayanDatabaseConfig.adminDatabaseName);
    });

    test(
      'the screen gets words the shop can act on, and the log gets the address and the code',
      () {
        final message = KayanDatabaseConfig.startupFailureMessage(
          serviceExists: true,
          authenticationOk: false,
          settingsPath: r'C:\Users\test\AppData\kayan.env',
          errorCode: 'Prisma P1000',
        );

        // The shop reads one Arabic sentence and a next step; nothing on the
        // screen names a setting, a port or an error code.
        expect(message, contains('الدعم الفني'));
        expect(message, isNot(contains('DATABASE_URL')));
        expect(message, isNot(contains('Prisma')));
        expect(message, isNot(contains(r'C:\Users')));

        final detail = KayanDatabaseConfig.startupFailureDetail(
          serviceExists: true,
          authenticationOk: false,
          settingsPath: r'C:\Users\test\AppData\kayan.env',
          errorCode: 'Prisma P1000',
        );
        expect(detail, contains('Prisma P1000'));
        expect(detail, contains(r'C:\Users\test\AppData\kayan.env'));
        expect(detail, contains('authOk=false'));
      },
    );
  });

  group('the installer settings stamp', () {
    late Directory folder;

    setUp(() {
      folder = Directory.systemTemp.createTempSync('kayan-settings-test');
    });

    tearDown(() {
      folder.deleteSync(recursive: true);
    });

    test('is read from a settings file written by the installer', () {
      final file = File('${folder.path}${Platform.pathSeparator}kayan.env');
      file.writeAsStringSync(
        'DATABASE_URL="postgresql://erp_app:secret@127.0.0.1:5432/'
        'erp_kayan?schema=public"\nKAYAN_SETTINGS_GENERATION="1761600000"\n',
      );
      expect(BackendLayout.readSettingsGeneration(file), 1761600000);
    });

    test('is absent in a file the program wrote for itself', () {
      final file = File('${folder.path}${Platform.pathSeparator}kayan.env');
      file.writeAsStringSync('HOST=0.0.0.0\nDATABASE_URL="x"\n');
      expect(BackendLayout.readSettingsGeneration(file), isNull);
    });

    test('is absent when the file does not exist', () {
      expect(
        BackendLayout.readSettingsGeneration(
          File('${folder.path}${Platform.pathSeparator}missing.env'),
        ),
        isNull,
      );
    });
  });
}
