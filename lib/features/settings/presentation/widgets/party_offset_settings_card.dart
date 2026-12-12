import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/error/failure.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import 'document_settings_card.dart';

/// The switch behind the settlement screen.
///
/// A settlement writes into both subledgers at once, so a shop that never
/// settles a firm against itself can keep the screen out of the way. The server
/// refuses to post while this is off, which is why the switch says so: the
/// screen is not hidden, it is stopped.
class PartyOffsetSettingsCard extends ConsumerWidget {
  const PartyOffsetSettingsCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final settings = ref.watch(companySettingsProvider).asData?.value;
    final on = settings == null || settings['partyOffsetEnabled'] != false;

    Future<void> save(bool value) async {
      try {
        await ref
            .read(apiClientProvider)
            .patch('/accounting/settings', body: {'partyOffsetEnabled': value});
        ref.invalidate(companySettingsProvider);
        if (context.mounted) showMessage(context, l10n.settingsSaved);
      } on Failure catch (error) {
        if (context.mounted) showMessage(context, error, error: true);
      }
    }

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.compare_arrows, color: theme.colorScheme.primary),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    arabic ? 'مقاصة الأطراف' : 'Party settlements',
                    style: theme.textTheme.titleMedium,
                  ),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.xs),
            Text(
              arabic
                  ? 'الطرف اللي بنبيع له وبنشتري منه في نفس الوقت: بنسوّي اللي ليه باللي عليه بقيد واحد، والفواتير على الناحيتين بتتقفل من الأقدم. السند المرحّل مبيتعدّلش — بيتلغي بعكس، والعكس بيظهر في كشف الحساب.'
                  : 'A firm we both sell to and buy from: one entry settles what it owes against what we owe it, closing the oldest invoices on both sides. A posted settlement is never edited - cancelling it mirrors the entry, and the statement shows both lines.',
              style: theme.textTheme.bodySmall,
            ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(arabic ? 'تفعيل المقاصة' : 'Settling on'),
              subtitle: Text(
                arabic
                    ? 'لو مقفول، البرنامج بيرفض ترحيل أي مقاصة ويقول للموظف يفعّلها من هنا.'
                    : 'Switched off, the server refuses to post any settlement and tells the user to turn it on here.',
                style: theme.textTheme.bodySmall,
              ),
              value: on,
              onChanged: save,
            ),
          ],
        ),
      ),
    );
  }
}
