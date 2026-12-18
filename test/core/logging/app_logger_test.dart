import 'dart:async';

import 'package:erp_kayan/core/logging/app_logger.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:logging/logging.dart';

/// The one place logging is set up.
///
/// Two things matter and both are silent when wrong: the program must not print
/// debug chatter to a shop's screen unless it was asked for, and a named logger
/// must keep the name so a line can be traced to where it came from.
void main() {
  late List<LogRecord> seen;
  late StreamSubscription<LogRecord> subscription;

  setUpAll(() {
    AppLogger.init();
    seen = <LogRecord>[];
    subscription = Logger.root.onRecord.listen(seen.add);
  });

  tearDownAll(() async {
    await subscription.cancel();
  });

  setUp(() {
    seen.clear();
  });

  test('keeps the name it was asked for', () {
    expect(AppLogger.of('cash').name, 'cash');
    // A dotted name keeps its full path, so a line can be traced to the screen
    // it came from and not only to the last segment.
    expect(AppLogger.of('reports.screen').fullName, 'reports.screen');
  });

  test('records a message at the level the program runs at', () {
    AppLogger.of('cash').info('تم فتح شاشة النقد');

    expect(seen, hasLength(1));
    expect(seen.single.level, Level.INFO);
    expect(seen.single.loggerName, 'cash');
    expect(seen.single.message, 'تم فتح شاشة النقد');
  });

  test('does not record debug chatter in a normal run', () {
    AppLogger.of('cash').fine('this is developer detail');
    AppLogger.of('cash').finest('this is finer still');

    expect(seen, isEmpty);
  });

  test('records a warning and a severe line, which a shop may have to see', () {
    AppLogger.of('backup').warning('النسخة الاحتياطية لم تكتمل');
    AppLogger.of('backup').severe('تعذر حفظ الملف');

    expect(seen.map((record) => record.level), [Level.WARNING, Level.SEVERE]);
  });

  test('initialising twice keeps the setup it already made', () {
    AppLogger.init();
    AppLogger.init(verbose: true);

    AppLogger.of('cash').fine('still not recorded');

    expect(seen, isEmpty, reason: 'the first setup is the one that counts');
  });
}
