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

/// How the reorder suggestion reads the company's own buying habits.
///
/// Nothing here leaves the building: the suggestion is arithmetic over the
/// balance, the sales of the window and how long a supplier takes. The switch
/// is on by default, and the days are the company's: how far back to look for
/// sales, how much cover to keep on top of the lead time, and the lead time to
/// assume when neither the item nor its supplier has one written down.
class ReorderSettingsCard extends ConsumerWidget {
  const ReorderSettingsCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final settings = ref.watch(companySettingsProvider).asData?.value;
    final enabled = settings == null || settings['reorderEnabled'] != false;
    int days(String key, int fallback) {
      final value = int.tryParse(text(settings ?? const <String, dynamic>{}, key, fallback: '$fallback'));
      return value ?? fallback;
    }

    Future<void> save(Map<String, dynamic> body) async {
      try {
        await ref.read(apiClientProvider).patch('/accounting/settings', body: body);
        ref.invalidate(companySettingsProvider);
        if (context.mounted) showMessage(context, l10n.settingsSaved);
      } on Failure catch (error) {
        if (context.mounted) showMessage(context, error, error: true);
      }
    }

    Future<void> edit() async {
      final saved = await showFormSheet(
        context,
        title: arabic ? 'اقتراح إعادة الطلب' : 'Reorder suggestion',
        submitLabel: l10n.save,
        initial: <String, dynamic>{
          'reorderDefaultLeadDays': '${days('reorderDefaultLeadDays', 7)}',
          'reorderWindowDays': '${days('reorderWindowDays', 30)}',
          'reorderSafetyDays': '${days('reorderSafetyDays', 7)}',
          'reorderMinLeadDays': '${days('reorderMinLeadDays', 1)}',
        },
        fields: [
          FieldSpec(
            'reorderWindowDays',
            arabic ? 'مدة مراجعة المبيعات (أيام)' : 'Sales window (days)',
            kind: FieldKind.integer,
            required: true,
            helper: arabic
                ? 'معدل البيع اليومي بيتحسب على الفترة دي. من 7 لـ 365 يوم.'
                : 'The daily selling rate is read over this window. 7 to 365 days.',
          ),
          FieldSpec(
            'reorderSafetyDays',
            arabic ? 'أيام الأمان (تغطية إضافية)' : 'Safety days (extra cover)',
            kind: FieldKind.integer,
            required: true,
            helper: arabic
                ? 'بتتضاف على مدة التوريد عشان الطلب ييجي قبل ما المخزون يخلص. من 0 لـ 60 يوم.'
                : 'Added on top of the lead time so the order lands before the shelf empties. 0 to 60 days.',
          ),
          FieldSpec(
            'reorderDefaultLeadDays',
            arabic ? 'مدة التوريد الافتراضية (أيام)' : 'Default lead time (days)',
            kind: FieldKind.integer,
            required: true,
            helper: arabic
                ? 'بتستخدم لما الصنف والمورد مكتوبلهمش مدة توريد. من 1 لـ 180 يوم.'
                : 'Used when neither the item nor its supplier has a lead time. 1 to 180 days.',
          ),
          FieldSpec(
            'reorderMinLeadDays',
            arabic ? 'أقل مدة توريد مقبولة (أيام)' : 'Minimum lead time (days)',
            kind: FieldKind.integer,
            required: true,
            helper: arabic
                ? 'لو المدة المكتوبة أقل من كده، الحساب بيستخدم الرقم ده. من 1 لـ 180 يوم.'
                : 'A shorter lead time written down is raised to this. 1 to 180 days.',
          ),
        ],
        onSubmit: (values) async {
          await save(<String, dynamic>{
            'reorderWindowDays': text(values, 'reorderWindowDays').trim(),
            'reorderSafetyDays': text(values, 'reorderSafetyDays').trim(),
            'reorderDefaultLeadDays': text(values, 'reorderDefaultLeadDays').trim(),
            'reorderMinLeadDays': text(values, 'reorderMinLeadDays').trim(),
          });
        },
      );
      if (saved == null) return;
    }

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.shopping_cart_outlined, color: theme.colorScheme.primary),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    arabic ? 'اقتراح إعادة الطلب' : 'Reorder suggestion',
                    style: theme.textTheme.titleMedium,
                  ),
                ),
                TextButton.icon(
                  onPressed: edit,
                  icon: const Icon(Icons.tune, size: 18),
                  label: Text(arabic ? 'الأيام' : 'The days'),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.xs),
            Text(
              arabic
                  ? 'بيقرا الرصيد ومبيعات الفترة ومدة توريد المورد، ويقول الكمية المقترحة وتاريخ الطلب لكل صنف في كل فرع. مفيش أي حاجة بتخرج من الجهاز.'
                  : 'Reads the balance, the sales of the window and the supplier lead time, and says how much to order and when, per item per branch. Nothing leaves this machine.',
              style: theme.textTheme.bodySmall,
            ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              dense: true,
              title: Text(arabic ? 'ظهور التقرير' : 'Show the report'),
              subtitle: Text(
                arabic
                    ? 'مقفول يعني التقرير بيرجع فاضي وبيقول إنه مقفول.'
                    : 'Off means the report comes back empty and says it is off.',
                style: theme.textTheme.bodySmall,
              ),
              value: enabled,
              onChanged: (value) => save(<String, dynamic>{'reorderEnabled': value}),
            ),
            Text(
              '${arabic ? 'مراجعة المبيعات' : 'Sales window'}: '
              '${days('reorderWindowDays', 30)} ${arabic ? 'يوم' : 'days'} · '
              '${arabic ? 'أيام الأمان' : 'Safety'}: '
              '${days('reorderSafetyDays', 7)} ${arabic ? 'يوم' : 'days'} · '
              '${arabic ? 'مدة التوريد الافتراضية' : 'Default lead'}: '
              '${days('reorderDefaultLeadDays', 7)} ${arabic ? 'يوم' : 'days'} · '
              '${arabic ? 'أقل مدة' : 'Minimum lead'}: '
              '${days('reorderMinLeadDays', 1)} ${arabic ? 'يوم' : 'days'}',
              style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline),
            ),
          ],
        ),
      ),
    );
  }
}
