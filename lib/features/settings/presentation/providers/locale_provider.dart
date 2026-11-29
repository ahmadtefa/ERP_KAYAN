import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../auth/presentation/providers/auth_providers.dart';

/// Owns the active locale and persists the user's choice.
///
/// `null` means "follow the operating system locale".
class LocaleController extends AsyncNotifier<Locale?> {
  @override
  Future<Locale?> build() async {
    final saved = await ref.read(tokenStoreProvider).readLocale();
    if (saved == null || saved.isEmpty) return null;
    return Locale(saved);
  }

  Future<void> setLocale(Locale? locale) async {
    // The choice applies at once. Saving it can fail (a locked or read-only
    // settings file); that must never leave the screen unchanged or throw
    // from a button press, so the choice then lasts for this session only.
    state = AsyncValue.data(locale);
    try {
      await ref.read(tokenStoreProvider).saveLocale(locale?.languageCode ?? '');
    } catch (_) {}
  }
}

final localeControllerProvider =
    AsyncNotifierProvider<LocaleController, Locale?>(LocaleController.new);
