import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:erp_kayan/features/session/presentation/providers/session_lock_provider.dart';

/// The idle lock, without waiting half an hour for it.
///
/// The clock is moved by hand here; everything else - the warning window, the
/// moment of locking, the unlock, and the fact that activity puts the countdown
/// back - is the code that runs on a shop's machine.
ProviderContainer containerWith(int seconds) {
  final container = ProviderContainer(
    overrides: [sessionIdleSecondsProvider.overrideWith((ref) async => seconds)],
  );
  addTearDown(container.dispose);
  return container;
}

void main() {
  // The keyboard handler the lock listens on needs the binding.
  TestWidgetsFlutterBinding.ensureInitialized();

  test('nothing happens while the person is working', () async {
    final container = containerWith(600);
    await container.read(sessionIdleSecondsProvider.future);
    final lock = container.read(sessionLockProvider.notifier);

    lock.debugSetLastActivity(DateTime.now().subtract(const Duration(minutes: 5)));
    lock.check();

    final state = container.read(sessionLockProvider);
    expect(state.locked, isFalse);
    expect(state.warning, isFalse);
  });

  test('the banner comes a minute before the lock, not at it', () async {
    final container = containerWith(600);
    await container.read(sessionIdleSecondsProvider.future);
    final lock = container.read(sessionLockProvider.notifier);

    // Nine and a half minutes idle: inside the last minute of a ten-minute limit.
    lock.debugSetLastActivity(DateTime.now().subtract(const Duration(seconds: 570)));
    lock.check();
    expect(container.read(sessionLockProvider).warning, isTrue);
    expect(container.read(sessionLockProvider).locked, isFalse);

    // Ten minutes and a second: locked.
    lock.debugSetLastActivity(DateTime.now().subtract(const Duration(seconds: 601)));
    lock.check();
    expect(container.read(sessionLockProvider).locked, isTrue);
    expect(container.read(sessionLockProvider).warning, isFalse);
  });

  test('a limit shorter than the clock still shows the notice before the lock', () async {
    // The installed proof sets six seconds, because it cannot sit still for
    // half an hour. The clock's ordinary beat is fifteen seconds, so without a
    // shorter beat for a short limit the first look would already be past it
    // and the program would lock without ever saying it was about to.
    final container = containerWith(6);
    await container.read(sessionIdleSecondsProvider.future);
    final lock = container.read(sessionLockProvider.notifier);

    expect(lock.pollInterval, lessThan(SessionLockController.tick),
        reason: 'a six-second limit must not be looked at every fifteen seconds');

    lock.debugSetLastActivity(DateTime.now().subtract(const Duration(seconds: 2)));
    lock.check();
    expect(container.read(sessionLockProvider).warning, isTrue);
    expect(container.read(sessionLockProvider).locked, isFalse);

    lock.debugSetLastActivity(DateTime.now().subtract(const Duration(seconds: 7)));
    lock.check();
    expect(container.read(sessionLockProvider).locked, isTrue);
  });

  test('any activity puts the countdown back and takes the banner away', () async {
    final container = containerWith(600);
    await container.read(sessionIdleSecondsProvider.future);
    final lock = container.read(sessionLockProvider.notifier);

    lock.debugSetLastActivity(DateTime.now().subtract(const Duration(seconds: 590)));
    lock.check();
    expect(container.read(sessionLockProvider).warning, isTrue);

    lock.noteActivity();
    expect(container.read(sessionLockProvider).warning, isFalse);

    lock.check();
    expect(container.read(sessionLockProvider).locked, isFalse);
  });

  test('a locked session opens again with the right password, keeping the screen', () async {
    final container = containerWith(600);
    await container.read(sessionIdleSecondsProvider.future);
    final lock = container.read(sessionLockProvider.notifier);

    lock.debugSetLastActivity(DateTime.now().subtract(const Duration(hours: 1)));
    lock.check();
    expect(container.read(sessionLockProvider).locked, isTrue);

    // Activity while locked must not quietly open it: the password is the only way.
    lock.noteActivity();
    expect(container.read(sessionLockProvider).locked, isTrue);

    lock.unlock();
    expect(container.read(sessionLockProvider).locked, isFalse);
  });

  test('a zero limit turns the lock off for a company that does not want it', () async {
    final container = containerWith(0);
    await container.read(sessionIdleSecondsProvider.future);
    final lock = container.read(sessionLockProvider.notifier);

    lock.debugSetLastActivity(DateTime.now().subtract(const Duration(days: 1)));
    lock.check();
    expect(container.read(sessionLockProvider).locked, isFalse);
    expect(container.read(sessionLockProvider).warning, isFalse);
  });

  test('the invoice on the screen is reported to the banner', () async {
    final container = containerWith(600);
    await container.read(sessionIdleSecondsProvider.future);
    final lock = container.read(sessionLockProvider.notifier);

    expect(container.read(sessionLockProvider).unsavedWork, isFalse);
    lock.markUnsavedWork(true);
    expect(container.read(sessionLockProvider).unsavedWork, isTrue);
    lock.markUnsavedWork(false);
    expect(container.read(sessionLockProvider).unsavedWork, isFalse);
  });
}
