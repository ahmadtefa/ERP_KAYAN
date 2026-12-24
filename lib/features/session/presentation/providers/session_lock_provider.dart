import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../auth/presentation/providers/auth_providers.dart';

/// How long a signed-in session may sit idle before the program locks itself.
///
/// The company sets it (company settings, half an hour by default, 0 turns the
/// lock off). Until the setting has been read the program uses half an hour,
/// which is the default the server stores, so a slow first read never leaves a
/// session unlocked.
/// The proof run cannot wait half an hour to photograph a lock screen, and it
/// must not change the company's own setting to do it, so the installed proof
/// passes the idle time in seconds on the command line. Nothing else sets it:
/// an ordinary build has no value here and reads the company's setting.
const _proofIdleSeconds = int.fromEnvironment('KAYAN_SESSION_IDLE_SECONDS');

/// The idle limit in seconds. Zero turns the lock off.
final sessionIdleSecondsProvider = FutureProvider<int>((ref) async {
  if (_proofIdleSeconds > 0) return _proofIdleSeconds;
  final api = ref.watch(apiClientProvider);
  final settings = await api.get('/accounting/settings');
  final minutes = settings['sessionIdleMinutes'];
  if (minutes is int) return minutes * 60;
  if (minutes is num) return minutes.toInt() * 60;
  return 30 * 60;
});

/// What the lock is doing right now.
class SessionLockState {
  const SessionLockState({
    this.locked = false,
    this.warning = false,
    this.unsavedWork = false,
    this.idleLimit = const Duration(minutes: 30),
  });

  /// The screen is covered and the password is asked for.
  final bool locked;

  /// The lock is a minute away. Shown as a banner, not as a block: the person
  /// is still working and every key or tap puts the minute back.
  final bool warning;

  /// A screen holds work that has not been saved (an invoice with lines on it).
  /// The warning says so, because "the session will lock" reads very
  /// differently to someone halfway through an invoice.
  final bool unsavedWork;

  /// The company's idle limit. Zero means the lock is off.
  final Duration idleLimit;

  SessionLockState copyWith({
    bool? locked,
    bool? warning,
    bool? unsavedWork,
    Duration? idleLimit,
  }) {
    return SessionLockState(
      locked: locked ?? this.locked,
      warning: warning ?? this.warning,
      unsavedWork: unsavedWork ?? this.unsavedWork,
      idleLimit: idleLimit ?? this.idleLimit,
    );
  }
}

/// Watches the session for idleness and locks it.
///
/// The lock is an overlay, never a rebuild of the app: the screen underneath
/// keeps its state, so an invoice half-typed behind the lock screen is exactly
/// where it was after the password. That is the whole point - a lock that
/// costs the cashier an invoice is a lock the shop will switch off.
class SessionLockController extends Notifier<SessionLockState> {
  DateTime _lastActivity = DateTime.now();

  /// A minute before the limit, the banner appears.
  static const _warningWindow = Duration(minutes: 1);

  /// How often the layer on screen looks at the clock. Short enough to be on
  /// time, long enough not to wake a sleeping machine every second.
  static const tick = Duration(seconds: 15);

  @override
  SessionLockState build() {
    final seconds = ref.watch(sessionIdleSecondsProvider).value ?? 30 * 60;
    _lastActivity = DateTime.now();
    return SessionLockState(idleLimit: Duration(seconds: seconds));
  }

  /// How long the layer waits before it looks at the clock again.
  ///
  /// The ordinary beat is fifteen seconds, which is invisible against a
  /// half-hour limit. A company can set a much shorter one - and the installed
  /// proof cannot sit still for half an hour - and then the first look would
  /// land after the limit had already passed: the program would lock without
  /// ever showing the notice that says it is about to. Below two beats the
  /// clock follows the limit instead of the other way round.
  Duration get pollInterval {
    final limit = state.idleLimit;
    if (limit <= Duration.zero || limit >= tick * 2) return tick;
    final quarter = Duration(milliseconds: limit.inMilliseconds ~/ 4);
    return quarter < _quickestPoll ? _quickestPoll : quarter;
  }

  static const _quickestPoll = Duration(milliseconds: 200);

  /// Something happened: a tap, a key, a scroll. The countdown starts again.
  void noteActivity() {
    _lastActivity = DateTime.now();
    if (state.locked) return;
    if (state.warning) state = state.copyWith(warning: false);
  }

  /// A screen says whether it is holding work that is not saved yet.
  ///
  /// A closing screen reports this after the frame, and the whole program may
  /// be gone by then (a test tears its container down, a sign-out disposes it),
  /// so a disposed lock simply keeps quiet instead of throwing.
  void markUnsavedWork(bool value) {
    if (!ref.mounted) return;
    if (state.unsavedWork == value) return;
    state = state.copyWith(unsavedWork: value);
  }

  /// Looks at the clock once. Called by the layer on screen, which owns the
  /// timer: a provider has no lifetime a widget can cancel, and a timer left
  /// running behind a closed screen is a leak.
  void check() {
    if (state.locked || state.idleLimit <= Duration.zero) return;
    final idle = DateTime.now().difference(_lastActivity);
    final untilLock = state.idleLimit - idle;
    if (untilLock <= Duration.zero) {
      state = state.copyWith(locked: true, warning: false);
      return;
    }
    final shouldWarn = untilLock <= _warningWindow;
    if (shouldWarn != state.warning) {
      state = state.copyWith(warning: shouldWarn);
    }
  }

  /// The password was accepted. The screen underneath never moved.
  void unlock() {
    _lastActivity = DateTime.now();
    state = state.copyWith(locked: false, warning: false);
  }

  /// Moves the idle clock, for a test that cannot sit still for half an hour.
  @visibleForTesting
  void debugSetLastActivity(DateTime at) {
    _lastActivity = at;
  }

  /// Locks now, for a person who wants to leave the machine.
  void lockNow() {
    if (state.idleLimit <= Duration.zero) return;
    state = state.copyWith(locked: true, warning: false);
  }
}

final sessionLockProvider =
    NotifierProvider<SessionLockController, SessionLockState>(
      SessionLockController.new,
    );
