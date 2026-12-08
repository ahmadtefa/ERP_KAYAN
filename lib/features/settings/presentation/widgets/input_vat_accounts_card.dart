import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/error/failure.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/field_option.dart';
import '../../../../shared/widgets/form_sheet.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import 'document_settings_card.dart';

/// Where the input VAT of each rate lands.
///
/// Input VAT is deductible in principle and not in fact: a passenger car, a
/// hospitality bill, a private expense run through the company. Posting all of
/// it to the VAT receivable account overstates what the company may claim back
/// and understates what the purchase actually cost. Each rate can name the
/// account for the part that may be claimed and the account for the part that
/// may not; with nothing configured the whole amount goes to the mapped VAT
/// receivable account, exactly as before.
final _postableAccountsProvider = FutureProvider.autoDispose<List<Json>>((ref) async {
  final accounts = await ref.read(apiClientProvider).getList('/accounting/chart-of-accounts');
  return [
    for (final account in accounts)
      if (flag(account, 'isPostable') && flag(account, 'isActive')) account,
  ];
});

class InputVatAccountsCard extends ConsumerWidget {
  const InputVatAccountsCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final settings = ref.watch(companySettingsProvider).asData?.value;
    final accounts = ref.watch(_postableAccountsProvider).asData?.value ?? const <Json>[];
    final configs = settings == null ? const <Json>[] : listOf(settings['inputVatAccounts']);

    String accountLabel(String id) {
      if (id.isEmpty) return arabic ? 'الحساب الافتراضي' : 'The default account';
      for (final account in accounts) {
        if (text(account, 'id') != id) continue;
        final name = arabic
            ? text(account, 'nameAr', fallback: text(account, 'nameEn'))
            : text(account, 'nameEn', fallback: text(account, 'nameAr'));
        return '${text(account, 'code')} — $name';
      }
      return id;
    }

    Future<void> edit({Json? existing}) async {
      final options = <FieldOption>[
        for (final account in accounts)
          FieldOption(
            text(account, 'id'),
            '${text(account, 'code')} — '
                '${arabic ? text(account, 'nameAr', fallback: text(account, 'nameEn')) : text(account, 'nameEn', fallback: text(account, 'nameAr'))}',
          ),
      ];
      final defaultOption = FieldOption('', arabic ? 'بدون (الافتراضي)' : 'None (the default)');
      final saved = await showFormSheet(
        context,
        title: arabic ? 'حسابات ضريبة المشتريات' : 'Input VAT accounts',
        submitLabel: l10n.save,
        initial: existing ??
            <String, dynamic>{
              'rate': text(settings ?? const <String, dynamic>{}, 'taxRate', fallback: '14'),
              'deductiblePercent': '100',
            },
        fields: [
          FieldSpec('rate', arabic ? 'نسبة الضريبة %' : 'Tax rate %', kind: FieldKind.decimal, required: true),
          FieldSpec(
            'deductiblePercent',
            arabic ? 'نسبة الضريبة القابلة للخصم %' : 'Deductible share %',
            kind: FieldKind.decimal,
            required: true,
            helper: arabic
                ? 'الباقي بيتحمّل على تكلفة الشراء، مش على ضريبة مستحقة.'
                : 'The rest is carried as part of the purchase cost, not as tax receivable.',
          ),
          FieldSpec(
            'deductibleAccountId',
            arabic ? 'حساب الضريبة القابلة للخصم' : 'Deductible VAT account',
            kind: FieldKind.select,
            searchable: true,
            options: [defaultOption, ...options],
          ),
          FieldSpec(
            'nonDeductibleAccountId',
            arabic ? 'حساب الضريبة غير القابلة للخصم (مصروف/تكلفة)' : 'Non-deductible VAT account (expense/cost)',
            kind: FieldKind.select,
            searchable: true,
            options: [defaultOption, ...options],
          ),
        ],
        onSubmit: (values) async {
          final rate = text(values, 'rate').trim();
          final entry = <String, dynamic>{
            'rate': rate,
            'deductiblePercent': text(values, 'deductiblePercent').trim(),
            'deductibleAccountId': text(values, 'deductibleAccountId').trim(),
            'nonDeductibleAccountId': text(values, 'nonDeductibleAccountId').trim(),
          };
          final next = [
            for (final config in configs)
              if (text(config, 'rate') != text(existing ?? const <String, dynamic>{}, 'rate', fallback: rate)) config,
            entry,
          ];
          await ref.read(apiClientProvider).patch('/accounting/settings', body: {'inputVatAccounts': next});
          ref.invalidate(companySettingsProvider);
        },
      );
      if (saved != null && context.mounted) {
        showMessage(context, l10n.settingsSaved);
      }
    }

    Future<void> remove(Json config) async {
      final next = [
        for (final other in configs)
          if (text(other, 'rate') != text(config, 'rate')) other,
      ];
      try {
        await ref.read(apiClientProvider).patch('/accounting/settings', body: {'inputVatAccounts': next});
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
                Icon(Icons.receipt_long_outlined, color: theme.colorScheme.primary),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    arabic ? 'حسابات ضريبة المشتريات' : 'Input VAT accounts',
                    style: theme.textTheme.titleMedium,
                  ),
                ),
                TextButton.icon(
                  onPressed: () => edit(),
                  icon: const Icon(Icons.add, size: 18),
                  label: Text(arabic ? 'إضافة نسبة' : 'Add a rate'),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.xs),
            Text(
              arabic
                  ? 'لكل نسبة ضريبة حسابين: الجزء القابل للخصم بيتحط على حساب ضريبة المشتريات، والجزء غير القابل للخصم بيتحمّل على تكلفة الشراء. لو مفيش نسبة مضافة، كل الضريبة بتتحط على حساب ضريبة المشتريات زي الأول.'
                  : 'Each rate has two accounts: the deductible part goes to the input VAT account, and the part that may not be deducted is carried as part of the purchase cost. With no rate configured, all of it goes to the input VAT account, as before.',
              style: theme.textTheme.bodySmall,
            ),
            const SizedBox(height: AppSpacing.sm),
            if (configs.isEmpty)
              Text(
                arabic ? 'مفيش نسب مضافة.' : 'No rates configured.',
                style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline),
              )
            else
              for (final config in configs)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 2),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          '${text(config, 'rate')}% · '
                          '${arabic ? 'قابل للخصم' : 'deductible'} ${text(config, 'deductiblePercent')}% → '
                          '${accountLabel(text(config, 'deductibleAccountId'))} · '
                          '${arabic ? 'غير قابل للخصم' : 'not deductible'} → '
                          '${accountLabel(text(config, 'nonDeductibleAccountId'))}',
                          style: theme.textTheme.bodyMedium,
                        ),
                      ),
                      IconButton(
                        tooltip: arabic ? 'تعديل' : 'Edit',
                        icon: const Icon(Icons.edit_outlined, size: 18),
                        onPressed: () => edit(existing: config),
                      ),
                      IconButton(
                        tooltip: arabic ? 'حذف' : 'Remove',
                        icon: const Icon(Icons.delete_outline, size: 18),
                        onPressed: () => remove(config),
                      ),
                    ],
                  ),
                ),
          ],
        ),
      ),
    );
  }
}
