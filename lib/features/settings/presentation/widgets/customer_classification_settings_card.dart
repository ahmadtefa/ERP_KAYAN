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

/// The customer classification, and the two periods that decide it.
///
/// The rules themselves live on the server: a customer is late when the money
/// is past due by more than the late period, and stopped buying when nothing
/// has been sold to them for the stopped period. These numbers are the only
/// knobs, so the state on the screen always matches the setting beside it.
class CustomerClassificationSettingsCard extends ConsumerWidget {
  const CustomerClassificationSettingsCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final settings = ref.watch(companySettingsProvider).asData?.value;
    bool on(String key) => settings == null || settings[key] != false;
    int number(String key, int fallback) =>
        asNum((settings ?? const <String, dynamic>{})[key])?.toInt() ?? fallback;

    Future<void> save(Map<String, dynamic> body) async {
      try {
        await ref.read(apiClientProvider).patch('/accounting/settings', body: body);
        ref.invalidate(companySettingsProvider);
        if (context.mounted) showMessage(context, l10n.settingsSaved);
      } on Failure catch (error) {
        if (context.mounted) showMessage(context, error, error: true);
      }
    }

    Future<void> editPeriods() async {
      await showFormSheet(
        context,
        title: arabic ? 'مدد تصنيف العملاء' : 'Classification periods',
        submitLabel: l10n.save,
        initial: <String, dynamic>{
          'customerOverdueDays': '${number('customerOverdueDays', 30)}',
          'customerDormantDays': '${number('customerDormantDays', 90)}',
        },
        fields: [
          FieldSpec(
            'customerOverdueDays',
            arabic ? 'مدة التأخر (بالأيام)' : 'Late period (days)',
            kind: FieldKind.integer,
            required: true,
            helper: arabic
                ? '«متأخر» يعني فات أكثر من المدة دي على تاريخ الاستحقاق. من 1 لـ 365.'
                : 'Overdue means more than this many days past the due date. 1 to 365.',
          ),
          FieldSpec(
            'customerDormantDays',
            arabic ? 'مدة الوقف عن الشراء (بالأيام)' : 'Stopped-buying period (days)',
            kind: FieldKind.integer,
            required: true,
            helper: arabic
                ? '«وقف عن الشراء» يعني مفيش بيع بقاله المدة دي أو أكتر. من 7 لـ 730.'
                : 'Stopped buying means no sale for this many days or more. 7 to 730.',
          ),
        ],
        onSubmit: (values) async {
          await save(<String, dynamic>{
            'customerOverdueDays': text(values, 'customerOverdueDays').trim(),
            'customerDormantDays': text(values, 'customerDormantDays').trim(),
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
                Icon(Icons.groups_outlined, color: theme.colorScheme.primary),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    arabic ? 'تصنيف العملاء' : 'Customer classification',
                    style: theme.textTheme.titleMedium,
                  ),
                ),
                TextButton.icon(
                  onPressed: editPeriods,
                  icon: const Icon(Icons.tune, size: 18),
                  label: Text(arabic ? 'المدد' : 'Periods'),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.xs),
            Text(
              arabic
                  ? 'كل عميل بيتصنّف من فواتيره وأرصده: منتظم، متأخر، وقف عن الشراء، أو من غير تصنيف. السبب بيتكتب بالأرقام اللي اتصنّف عليها، ومفيش أي حكم مخفي.'
                  : 'Every customer is placed from their own invoices and balances: regular, late, stopped buying, or unclassified. The reason is written with the numbers it was built from, so nothing is hidden.',
              style: theme.textTheme.bodySmall,
            ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(arabic ? 'تفعيل تصنيف العملاء' : 'Classification on'),
              subtitle: Text(
                arabic
                    ? 'لو مقفول، مفيش تصنيف بيظهر في أي شاشة.'
                    : 'Switched off, no classification appears on any screen.',
                style: theme.textTheme.bodySmall,
              ),
              value: on('customerClassificationEnabled'),
              onChanged: (value) =>
                  save(<String, dynamic>{'customerClassificationEnabled': value}),
            ),
            toggle(
              'customerClassificationReason',
              arabic ? 'إظهار سبب التصنيف' : 'Show the reason',
              arabic
                  ? 'لو مقفول، التصنيف بيظهر لوحده من غير الجملة اللي جنبه.'
                  : 'Switched off, the state shows without the sentence beside it.',
            ),
            Text(
              '${arabic ? 'مدة التأخر' : 'Late period'}: '
              '${number('customerOverdueDays', 30)} · '
              '${arabic ? 'مدة الوقف' : 'Stopped period'}: '
              '${number('customerDormantDays', 90)}',
              style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline),
            ),
          ],
        ),
      ),
    );
  }
}
