import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/error/failure.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/form_sheet.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import 'document_settings_card.dart';

/// The four smart alerts and the company's own idea of "unusual" and "slow".
///
/// Every one of them compares numbers the company already holds, so nothing
/// here calls anything outside the machine. Each switch closes its own alert;
/// the master switch closes all four without losing the numbers.
class SmartAlertsSettingsCard extends ConsumerWidget {
  const SmartAlertsSettingsCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final settings = ref.watch(companySettingsProvider).asData?.value;
    bool on(String key) => settings == null || settings[key] != false;
    int number(String key, int fallback) =>
        int.tryParse(text(settings ?? const <String, dynamic>{}, key, fallback: '$fallback')) ?? fallback;

    Future<void> save(Map<String, dynamic> body) async {
      try {
        await ref.read(apiClientProvider).patch('/accounting/settings', body: body);
        ref.invalidate(companySettingsProvider);
        if (context.mounted) showMessage(context, l10n.settingsSaved);
      } on Failure catch (error) {
        if (context.mounted) showMessage(context, error, error: true);
      }
    }

    Future<void> editThresholds() async {
      await showFormSheet(
        context,
        title: arabic ? 'حدود التنبيهات' : 'Alert limits',
        submitLabel: l10n.save,
        initial: <String, dynamic>{
          'unusualDiscountPercent': '${number('unusualDiscountPercent', 10)}',
          'salePriceGapPercent': '${number('salePriceGapPercent', 10)}',
          'stagnantStockDays': '${number('stagnantStockDays', 90)}',
        },
        fields: [
          FieldSpec(
            'unusualDiscountPercent',
            arabic ? 'حد الخصم غير الطبيعي %' : 'Unusual discount limit %',
            kind: FieldKind.integer,
            required: true,
            helper: arabic
                ? 'نسبة الخصم على الفاتورة من إجماليها قبل الخصم. من 1 لـ 100.'
                : 'The invoice discount against the total before discount. 1 to 100.',
          ),
          FieldSpec(
            'salePriceGapPercent',
            arabic ? 'حد فرق سعر البيع عن المتوسط %' : 'Sale price gap limit %',
            kind: FieldKind.integer,
            required: true,
            helper: arabic
                ? 'لما سعر البيع يبقى أقل من متوسط سعر الصنف بالنسبة دي أو أكتر. من 1 لـ 100.'
                : 'When the sale price is this far or further below the item average. 1 to 100.',
          ),
          FieldSpec(
            'stagnantStockDays',
            arabic ? 'مدة الركود (أيام)' : 'Stagnant days',
            kind: FieldKind.integer,
            required: true,
            helper: arabic
                ? 'عمر الرصيد اللي بعده الصنف يتعتبر وقف عن الحركة. من 7 لـ 730 يوم.'
                : 'How old a balance gets before the item counts as stopped. 7 to 730 days.',
          ),
        ],
        onSubmit: (values) async {
          await save(<String, dynamic>{
            'unusualDiscountPercent': text(values, 'unusualDiscountPercent').trim(),
            'salePriceGapPercent': text(values, 'salePriceGapPercent').trim(),
            'stagnantStockDays': text(values, 'stagnantStockDays').trim(),
          });
        },
      );
    }

    Widget toggle(String key, String title, String subtitle) => SwitchListTile(
          contentPadding: EdgeInsets.zero,
          dense: true,
          title: Text(title),
          subtitle: Text(subtitle, style: theme.textTheme.bodySmall),
          value: on(key),
          onChanged: (value) => save(<String, dynamic>{key: value}),
        );

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.notifications_active_outlined, color: theme.colorScheme.primary),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    arabic ? 'التنبيهات الذكية' : 'Smart alerts',
                    style: theme.textTheme.titleMedium,
                  ),
                ),
                TextButton.icon(
                  onPressed: editThresholds,
                  icon: const Icon(Icons.tune, size: 18),
                  label: Text(arabic ? 'الحدود' : 'Limits'),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.xs),
            Text(
              arabic
                  ? 'أربع مقارنات من أرقام الكيان نفسه: سعر شراء أعلى من آخر مرة، خصم غير طبيعي، رصيد سالب، وصنف وقف عن الحركة. كلها بتظهر في مركز التنبيهات، ومفيش أي حاجة بتخرج من الجهاز.'
                  : 'Four comparisons over the company\'s own numbers: a purchase price above the last one, an unusual discount, a negative balance, and an item that stopped moving. They all land in the notification centre, and nothing leaves this machine.',
              style: theme.textTheme.bodySmall,
            ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(arabic ? 'تفعيل التنبيهات الذكية' : 'Smart alerts on'),
              subtitle: Text(
                arabic
                    ? 'المفتاح الرئيسي بيقفل الأربعة من غير ما تضيع الحدود.'
                    : 'The master switch closes all four without losing the limits.',
                style: theme.textTheme.bodySmall,
              ),
              value: on('smartAlertsEnabled'),
              onChanged: (value) => save(<String, dynamic>{'smartAlertsEnabled': value}),
            ),
            toggle(
              'purchasePriceAlertEnabled',
              arabic ? 'سعر شراء أعلى من آخر مرة' : 'Purchase price above the last one',
              arabic
                  ? 'مقارنة بسعر آخر فاتورة شراء لنفس الصنف من نفس المورد.'
                  : 'Against the last purchase invoice for the same item from the same supplier.',
            ),
            toggle(
              'negativeBalanceAlertEnabled',
              arabic ? 'رصيد سالب' : 'Negative balance',
              arabic
                  ? 'الرصيد بيتعرض بالسالب زي ما هو، والبيع مش بيتوقف.'
                  : 'The balance is shown with its sign; selling is not blocked.',
            ),
            toggle(
              'stagnantStockAlertEnabled',
              arabic ? 'صنف وقف عن الحركة' : 'Item stopped moving',
              arabic
                  ? 'لما عمر الرصيد يوصل مدة الركود من غير حركة.'
                  : 'When the balance is as old as the stagnant days without a movement.',
            ),
            Text(
              '${arabic ? 'حد الخصم' : 'Discount limit'}: '
              '${number('unusualDiscountPercent', 10)}% · '
              '${arabic ? 'حد فرق السعر' : 'Price gap'}: '
              '${number('salePriceGapPercent', 10)}% · '
              '${arabic ? 'مدة الركود' : 'Stagnant days'}: '
              '${number('stagnantStockDays', 90)}',
              style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline),
            ),
          ],
        ),
      ),
    );
  }
}
