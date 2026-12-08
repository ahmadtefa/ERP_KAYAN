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

/// The daily summary: whether it exists, whether it follows a closed shift,
/// and how many items and customers it names.
class DailySummarySettingsCard extends ConsumerWidget {
  const DailySummarySettingsCard({super.key});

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

    Future<void> editCounts() async {
      await showFormSheet(
        context,
        title: arabic ? 'الملخص اليومي' : 'Daily summary',
        submitLabel: l10n.save,
        initial: <String, dynamic>{
          'dailySummaryTopItems': '${number('dailySummaryTopItems', 5)}',
          'dailySummaryTopDebtors': '${number('dailySummaryTopDebtors', 1)}',
        },
        fields: [
          FieldSpec(
            'dailySummaryTopItems',
            arabic ? 'عدد الأصناف في الملخص' : 'Items in the summary',
            kind: FieldKind.integer,
            required: true,
            helper: arabic ? 'من 1 لـ 20.' : '1 to 20.',
          ),
          FieldSpec(
            'dailySummaryTopDebtors',
            arabic ? 'عدد العملاء في قائمة المديونية' : 'Customers in the balance list',
            kind: FieldKind.integer,
            required: true,
            helper: arabic ? 'من 1 لـ 20.' : '1 to 20.',
          ),
        ],
        onSubmit: (values) async {
          await save(<String, dynamic>{
            'dailySummaryTopItems': text(values, 'dailySummaryTopItems').trim(),
            'dailySummaryTopDebtors': text(values, 'dailySummaryTopDebtors').trim(),
          });
        },
      );
    }

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.summarize_outlined, color: theme.colorScheme.primary),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    arabic ? 'الملخص اليومي' : 'Daily summary',
                    style: theme.textTheme.titleMedium,
                  ),
                ),
                TextButton.icon(
                  onPressed: editCounts,
                  icon: const Icon(Icons.tune, size: 18),
                  label: Text(arabic ? 'الأعداد' : 'Counts'),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.xs),
            Text(
              arabic
                  ? 'ملخص اليوم في نص عربي قصير وبعده جدول: المبيعات والمرتجعات والخصومات، والمشتريات، وأعلى الأصناف، وأكبر مديونية. بيتجمع من فواتير اليوم والأرصدة الموجودة.'
                  : 'The day in a short paragraph and a table: sales, returns and discounts, purchases, the top items and the largest balance. Read from the day\'s invoices and the balances.',
              style: theme.textTheme.bodySmall,
            ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(arabic ? 'تفعيل الملخص اليومي' : 'Daily summary on'),
              value: on('dailySummaryEnabled'),
              onChanged: (value) => save(<String, dynamic>{'dailySummaryEnabled': value}),
            ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              dense: true,
              title: Text(arabic ? 'إظهاره بعد قفل الوردية' : 'Show it after a shift closes'),
              subtitle: Text(
                arabic
                    ? 'لو مقفول، الملخص بيظهر في شاشة التقارير بس.'
                    : 'Off means it appears in the reports screen only.',
                style: theme.textTheme.bodySmall,
              ),
              value: on('dailySummaryAfterShiftClose'),
              onChanged: (value) => save(<String, dynamic>{'dailySummaryAfterShiftClose': value}),
            ),
            Text(
              '${arabic ? 'أصناف' : 'Items'}: ${number('dailySummaryTopItems', 5)} · '
              '${arabic ? 'عملاء' : 'Customers'}: ${number('dailySummaryTopDebtors', 1)}',
              style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline),
            ),
          ],
        ),
      ),
    );
  }
}
