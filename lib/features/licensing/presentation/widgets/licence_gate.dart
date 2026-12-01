import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../app/router/app_router.dart';
import '../../../../app/theme/design_tokens.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../data/licence_data_source.dart';
import '../providers/licence_providers.dart';

/// Stands between a business screen and a licence that has stopped working.
///
/// The server is the authority: every business endpoint already answers 403
/// when the licence is expired, so this widget is not what protects the books.
/// It is what stops the program from looking broken - a dozen screens failing
/// one by one - and puts the explanation and the key entry in their place.
///
/// Three rules:
///  * only a server that says `blocked: true` blocks anything; an unreachable
///    server never does;
///  * the licence screen, the backup screen and settings stay reachable, so an
///    expired licence can never make the data unsaveable;
///  * the block is a widget, not a redirect, so signing out and back in still
///    lands where the person was.
class LicenceGate extends ConsumerWidget {
  const LicenceGate({
    super.key,
    required this.currentPath,
    required this.child,
  });

  final String currentPath;
  final Widget child;

  /// Screens that must keep working while the licence is expired.
  static const alwaysOpen = <String>{
    AppRoutes.licence,
    AppRoutes.settings,
    AppRoutes.backup,
  };

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (alwaysOpen.contains(currentPath)) return child;

    final status = ref.watch(licenceStatusProvider).value;
    if (status == null || !status.blocked) return child;

    // An expired licence stops writing, not reading: the screen stays open for
    // viewing, printing and exporting, under a banner that says so. Any other
    // blocked state still replaces the screen.
    if (status.state == 'EXPIRED') {
      final arabic = Localizations.localeOf(context).languageCode == 'ar';
      return Column(
        children: [
          Material(
            color: Theme.of(context).colorScheme.errorContainer,
            child: ListTile(
              dense: true,
              leading: const Icon(Icons.lock_clock),
              title: Text(arabic
                  ? 'انتهى الترخيص، فالعرض والطباعة والتصدير متاحة، أما الحفظ والتعديل فمتوقفان. أدخل مفتاح تجديد من شاشة الترخيص لاستئناف العمل.'
                  : 'The licence has expired: viewing, printing and exporting still work, but saving and editing are stopped. Enter a renewal key on the licence screen to resume work.'),
              trailing: TextButton(
                onPressed: () => context.go(AppRoutes.licence),
                child: Text(context.l10n.licenceOpenLicence),
              ),
            ),
          ),
          Expanded(child: child),
        ],
      );
    }

    return _BlockedView(status: status);
  }
}

class _BlockedView extends ConsumerWidget {
  const _BlockedView({required this.status});

  final LicenceStatus status;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // The backup screen needs admin.backup. A storekeeper without it would be
    // sent to a screen that refuses them, so the button is shown only to
    // someone who can use it.
    final canBackup = ref.watch(currentUserProvider)?.can('admin.backup') ?? false;
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final suspended = status.state == 'SUSPENDED';

    return SingleChildScrollView(
      padding: AppSpacing.pagePadding,
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 720),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const SizedBox(height: AppSpacing.xxl),
              Icon(
                suspended ? Icons.access_time : Icons.lock_clock,
                size: 56,
                color: theme.colorScheme.error,
              ),
              const SizedBox(height: AppSpacing.lg),
              Text(
                l10n.licenceBlockedTitle,
                textAlign: TextAlign.center,
                style: theme.textTheme.headlineSmall,
              ),
              const SizedBox(height: AppSpacing.md),
              Text(
                status.state == 'REVOKED' || status.state == 'INVALID_STATUS'
                    ? (Localizations.localeOf(context).languageCode == 'ar'
                        ? 'الترخيص ملغى أو حالته غير صالحة. البيانات محفوظة؛ تواصل مع المورّد.'
                        : 'The licence is revoked or its status is invalid. Preserve the data and contact the supplier.')
                    : status.state == 'NOT_YET_VALID'
                        ? (Localizations.localeOf(context).languageCode == 'ar'
                            ? 'لم يبدأ سريان الترخيص بعد. تحقق من تاريخ الجهاز وتواصل مع المورّد.'
                            : 'This licence is not yet valid. Check the system date and contact the supplier.')
                    : status.state == 'WRONG_MACHINE'
                    ? l10n.licenceWrongMachineBody
                    : suspended
                        ? l10n.licenceSuspendedBody
                        : l10n.licenceBlockedBody,
                textAlign: TextAlign.center,
                style: theme.textTheme.bodyLarge,
              ),
              const SizedBox(height: AppSpacing.xl),
              FilledButton.icon(
                onPressed: () => context.go(AppRoutes.licence),
                icon: const Icon(Icons.vpn_key_outlined),
                label: Text(l10n.licenceOpenLicence),
              ),
              if (canBackup) ...[
                const SizedBox(height: AppSpacing.md),
                OutlinedButton.icon(
                  onPressed: () => context.go(AppRoutes.backup),
                  icon: const Icon(Icons.backup_outlined),
                  label: Text(l10n.licenceOpenBackup),
                ),
                const SizedBox(height: AppSpacing.sm),
                Text(
                  l10n.licenceBackupStillAvailable,
                  textAlign: TextAlign.center,
                  style: theme.textTheme.bodySmall,
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
