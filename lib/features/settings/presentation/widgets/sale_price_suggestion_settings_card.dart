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

/// The margin the shop wants to earn, and how the price it produces is
/// rounded. The price itself is never stored: it is worked out from the
/// average cost the stock already carries, so changing the margin restates
/// every suggestion at once.
class SalePriceSuggestionSettingsCard extends ConsumerWidget {
  const SalePriceSuggestionSettingsCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final settings = ref.watch(companySettingsProvider).asData?.value;
    bool on(String key) => settings == null || settings[key] != false;
    String margin() => text(settings ?? const <String, dynamic>{}, 'salePriceTargetMargin');
    String rounding() {
      final raw = text(settings ?? const <String, dynamic>{}, 'salePriceRounding', fallback: '0.50');
      return raw.isEmpty ? '0.50' : raw;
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

    Future<void> editMargin() async {
      await showFormSheet(
        context,
        title: arabic ? 'الهامش والتقريب' : 'Margin and rounding',
        submitLabel: l10n.save,
        initial: <String, dynamic>{
          'salePriceTargetMargin': margin(),
          'salePriceRounding': rounding(),
        },
        fields: [
          FieldSpec(
            'salePriceTargetMargin',
            arabic ? 'الهامش المستهدف %' : 'Target margin %',
            kind: FieldKind.decimal,
            nullWhenEmpty: true,
            helper: arabic
                ? 'نسبة على التكلفة، مش على سعر البيع. من 1% لـ 300%. سيبه فاضي لو مش محدد.'
                : 'A percentage on the cost, not on the sale price. 1 to 300. Leave it empty when it is not set.',
          ),
          FieldSpec(
            'salePriceRounding',
            arabic ? 'تقريب السعر المقترح' : 'Suggested price rounding',
            kind: FieldKind.select,
            options: const [
              FieldOption('0.50', '0.50'),
              FieldOption('0.25', '0.25'),
              FieldOption('1.00', '1.00'),
              FieldOption('0', '0'),
            ],
          ),
        ],
        onSubmit: (values) async {
          await save(<String, dynamic>{
            'salePriceTargetMargin': text(values, 'salePriceTargetMargin').trim(),
            'salePriceRounding': text(values, 'salePriceRounding').trim(),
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
                Icon(Icons.price_change_outlined, color: theme.colorScheme.primary),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    arabic ? 'اقتراح سعر البيع' : 'Sale price suggestion',
                    style: theme.textTheme.titleMedium,
                  ),
                ),
                TextButton.icon(
                  onPressed: editMargin,
                  icon: const Icon(Icons.tune, size: 18),
                  label: Text(arabic ? 'الهامش' : 'Margin'),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.xs),
            Text(
              arabic
                  ? 'سعر مقترح لكل صنف من متوسط تكلفة الوحدة والهامش اللي تحدده. الاقتراح ما بيغيّرش أي سعر لوحده: التطبيق محتاج صلاحية تسعير وبيتسجل في سجل التدقيق.'
                  : 'A suggested price for each item, from its average unit cost and the margin you set. The suggestion never changes a price by itself: applying it needs the pricing permission and is written to the audit log.',
              style: theme.textTheme.bodySmall,
            ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(arabic ? 'تفعيل اقتراح سعر البيع' : 'Sale price suggestion on'),
              subtitle: Text(
                arabic
                    ? 'بيشتغل لوحده لما الهامش المستهدف يتحدد، والمفتاح ده بيوقفه.'
                    : 'It runs by itself once a target margin is set; this switch stops it.',
                style: theme.textTheme.bodySmall,
              ),
              value: on('salePriceSuggestionEnabled'),
              onChanged: (value) => save(<String, dynamic>{'salePriceSuggestionEnabled': value}),
            ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(arabic ? 'إظهار الهامش الفعلي' : 'Show the actual margin'),
              subtitle: Text(
                arabic
                    ? 'بيظهر جنب سعر البيع الحالي في شاشة الصنف.'
                    : 'It appears beside the current price on the item screen.',
                style: theme.textTheme.bodySmall,
              ),
              value: on('salePriceShowActualMargin'),
              onChanged: (value) => save(<String, dynamic>{'salePriceShowActualMargin': value}),
            ),
            Text(
              '${arabic ? 'الهامش المستهدف' : 'Target margin'}: '
              '${margin().isEmpty ? (arabic ? 'غير محدد' : 'not set') : '${margin()}%'} · '
              '${arabic ? 'التقريب' : 'Rounding'}: ${rounding()}',
              style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline),
            ),
          ],
        ),
      ),
    );
  }
}
