import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/error/failure.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../cash/presentation/providers/cash_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import 'document_settings_card.dart';

/// The box a «كاش» invoice settles into when the invoice form did not name one.
///
/// Set once here and the invoice form never asks again: whoever ticks «كاش»
/// gets this box, and the settlement is written into the invoice's own journal
/// entry. The server reads the same setting, so a form that leaves the box
/// empty still settles into the shop's own cash box rather than nowhere.
class CashInvoiceSettingsCard extends ConsumerWidget {
  const CashInvoiceSettingsCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final settings = ref.watch(companySettingsProvider).asData?.value;
    final chosen = settings == null ? null : asString(settings['defaultCashAccountId']);
    final boxes = (ref.watch(cashAccountsProvider).value ?? const <Json>[])
        .where((box) => box['isActive'] != false)
        .toList();

    Future<void> save(String? value) async {
      try {
        await ref.read(apiClientProvider).patch(
          '/accounting/settings',
          body: {'defaultCashAccountId': value},
        );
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
                Icon(Icons.payments_outlined, color: theme.colorScheme.primary),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    arabic ? 'الفاتورة كاش' : 'Cash invoices',
                    style: theme.textTheme.titleMedium,
                  ),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.xs),
            Text(
              arabic
                  ? 'لما تحدد «كاش» في فاتورة بيع أو شراء، البرنامج بيسددها في نفس القيد: الخزينة أو البنك بيتحرك، والعميل أو المورد بيتقفل، ومحتاجش سند قبض أو صرف بعدها. الخزينة الافتراضية اللي هنا هي اللي بتتستخدم لو الفاتورة مسمّتش خزينة.'
                  : 'Ticking «cash» on a sales or purchase invoice settles it in the same entry: the box or bank moves, the customer or supplier closes, and no receipt or payment voucher is needed afterwards. The default set here is the box used when the invoice does not name one.',
              style: theme.textTheme.bodySmall,
            ),
            const SizedBox(height: AppSpacing.sm),
            SizedBox(
              width: 360,
              child: DropdownButtonFormField<String>(
                key: const ValueKey('default-cash-account'),
                initialValue: chosen == null || chosen.isEmpty ? '' : chosen,
                isExpanded: true,
                decoration: InputDecoration(
                  labelText: arabic ? 'الخزينة الافتراضية' : 'Default cash box',
                  helperText: arabic
                      ? 'لو سيبتها فاضية، الفاتورة الكاش لازم تحدد خزينتها بنفسها'
                      : 'Left empty, a cash invoice has to name its own box',
                  helperMaxLines: 2,
                  border: const OutlineInputBorder(),
                ),
                items: [
                  DropdownMenuItem(
                    value: '',
                    child: Text(arabic ? 'بدون افتراضي' : 'No default'),
                  ),
                  for (final box in boxes)
                    DropdownMenuItem(
                      value: text(box, 'id'),
                      child: Text(
                        '${text(box, 'code')} — ${localizedRecordName(box, arabic: arabic)}',
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                ],
                onChanged: (value) => save(value == null || value.isEmpty ? null : value),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
