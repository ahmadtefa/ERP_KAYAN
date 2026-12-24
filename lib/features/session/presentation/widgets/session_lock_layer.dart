import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../core/error/failure.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../providers/session_lock_provider.dart';

/// The lock, and the minute's notice before it.
///
/// The lock is drawn over the program rather than in place of it: the screen
/// underneath is still built and still holds its state, so nothing typed before
/// the lock is lost. The notice is a banner, not a dialog, because a dialog in
/// front of a person who stepped away is a dialog they will dismiss without
/// reading - and one that would steal the keyboard from the field they were in.
class SessionLockLayer extends ConsumerStatefulWidget {
  const SessionLockLayer({super.key});

  @override
  ConsumerState<SessionLockLayer> createState() => _SessionLockLayerState();
}

class _SessionLockLayerState extends ConsumerState<SessionLockLayer> {
  final _password = TextEditingController();
  final _focus = FocusNode();
  bool _busy = false;
  String? _error;
  Timer? _ticker;

  @override
  void initState() {
    super.initState();
    // The clock and the keyboard live here, not in the provider: this widget is
    // on screen exactly while the program is, so the timer starts and stops
    // with it and a closed program leaves neither behind.
    _schedule();
    HardwareKeyboard.instance.addHandler(_onKey);
  }

  /// One look at the clock, then the next one is booked. The lock says how
  /// long to wait: against a half-hour limit that is the ordinary beat, and
  /// against a limit shorter than two beats it is a quarter of the limit, so
  /// the notice is seen before the lock lands rather than after it.
  void _schedule() {
    _ticker?.cancel();
    if (!mounted) return;
    _ticker = Timer(ref.read(sessionLockProvider.notifier).pollInterval, () {
      if (!mounted) return;
      ref.read(sessionLockProvider.notifier).check();
      _schedule();
    });
  }

  bool _onKey(KeyEvent event) {
    // A person typing into a field moves no pointer; without this the program
    // would lock in the middle of a sentence.
    ref.read(sessionLockProvider.notifier).noteActivity();
    return false;
  }

  @override
  void dispose() {
    _ticker?.cancel();
    HardwareKeyboard.instance.removeHandler(_onKey);
    _password.dispose();
    _focus.dispose();
    super.dispose();
  }

  Future<void> _unlock() async {
    if (_busy) return;
    final password = _password.text;
    if (password.isEmpty) {
      setState(() => _error = context.l10n.sessionLockPasswordRequired);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(apiClientProvider).post(
        '/auth/verify-password',
        body: {'password': password},
      );
      _password.clear();
      if (!mounted) return;
      ref.read(sessionLockProvider.notifier).unlock();
    } catch (error) {
      if (!mounted) return;
      // The server's own sentence here is the useful one - it says the password
      // is wrong and that the program is still locked - so it is shown as it
      // came instead of being flattened into the generic line.
      final refusal = error is AuthFailure && error.message.trim().isNotEmpty
          ? error.message.trim()
          : presentErrorText(context, error);
      setState(() => _error = refusal);
      _focus.requestFocus();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    // The company's limit arrives after the first frame, and a limit shorter
    // than the ordinary beat has to be picked up at once: until it is, the
    // clock is still beating at the long interval and the first look could
    // already be past the limit.
    ref.listen(sessionLockProvider.select((state) => state.idleLimit), (_, _) => _schedule());
    final state = ref.watch(sessionLockProvider);
    if (!state.locked && !state.warning) return const SizedBox.shrink();
    if (state.locked) return _locked(context, state);
    return _warning(context, state);
  }

  Widget _warning(BuildContext context, SessionLockState state) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final unsaved = state.unsavedWork;
    return Positioned(
      top: 8,
      left: 0,
      right: 0,
      child: IgnorePointer(
        // The banner never takes a tap: the person is working, and the tap they
        // were making has to reach the field they were making it on.
        child: Center(
          child: Container(
            margin: const EdgeInsets.symmetric(horizontal: 16),
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
            decoration: BoxDecoration(
              color: const Color(0xFF7C2D12),
              borderRadius: BorderRadius.circular(10),
              boxShadow: const [
                BoxShadow(color: Color(0x33000000), blurRadius: 12),
              ],
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.lock_clock_outlined, color: Colors.white, size: 18),
                const SizedBox(width: 10),
                Flexible(
                  child: Text(
                    unsaved
                        ? l10n.sessionLockWarningUnsaved
                        : l10n.sessionLockWarning,
                    style: theme.textTheme.bodyMedium?.copyWith(
                      color: Colors.white,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _locked(BuildContext context, SessionLockState state) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    return Positioned.fill(
      child: ColoredBox(
        color: AppColors.sidebarBackground,
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Card(
                elevation: 8,
                child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Icon(
                        Icons.lock_outline,
                        size: 40,
                        color: theme.colorScheme.primary,
                      ),
                      const SizedBox(height: 12),
                      Text(
                        l10n.sessionLockTitle,
                        textAlign: TextAlign.center,
                        style: theme.textTheme.titleLarge,
                      ),
                      const SizedBox(height: 6),
                      Text(
                        // The one sentence that matters to a cashier: nothing
                        // was thrown away.
                        state.unsavedWork
                            ? l10n.sessionLockBodyUnsaved
                            : l10n.sessionLockBody,
                        textAlign: TextAlign.center,
                        style: theme.textTheme.bodySmall,
                      ),
                      const SizedBox(height: 18),
                      TextField(
                        key: const ValueKey('session-lock-password'),
                        controller: _password,
                        focusNode: _focus,
                        autofocus: true,
                        obscureText: true,
                        enabled: !_busy,
                        textInputAction: TextInputAction.done,
                        onSubmitted: (_) => _unlock(),
                        decoration: InputDecoration(
                          labelText: l10n.password,
                          errorText: _error,
                          prefixIcon: const Icon(Icons.key_outlined),
                        ),
                      ),
                      const SizedBox(height: 14),
                      FilledButton.icon(
                        key: const ValueKey('session-lock-unlock'),
                        onPressed: _busy ? null : _unlock,
                        icon: _busy
                            ? const SizedBox(
                                width: 16,
                                height: 16,
                                child: CircularProgressIndicator(strokeWidth: 2),
                              )
                            : const Icon(Icons.lock_open_outlined),
                        label: Text(l10n.sessionUnlock),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
