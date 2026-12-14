import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../app/router/app_router.dart';
import '../../../../app/theme/design_tokens.dart';
import '../../../../core/app/build_info.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/page_header.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../auth/presentation/widgets/user_photo.dart';
import '../providers/company_providers.dart';
import '../providers/locale_provider.dart';
import '../widgets/lan_access_card.dart';
import '../widgets/document_settings_card.dart';
import '../widgets/input_vat_accounts_card.dart';
import '../widgets/reorder_settings_card.dart';
import '../widgets/smart_alerts_settings_card.dart';
import '../widgets/customer_classification_settings_card.dart';
import '../widgets/party_offset_settings_card.dart';
import '../widgets/cash_invoice_settings_card.dart';
import '../widgets/sale_price_suggestion_settings_card.dart';
import '../widgets/whatsapp_settings_card.dart';
import '../widgets/daily_summary_settings_card.dart';
import '../widgets/search_index_card.dart';
import '../widgets/text_scale_card.dart';
import '../widgets/appearance_card.dart';

final _runtimeBuildInfoProvider = FutureProvider.autoDispose<Map<String, dynamic>>(
  (ref) => ref.read(apiClientProvider).get('/health'),
);

String _shortCommit(String commit) =>
    commit.length >= 12 ? commit.substring(0, 12) : commit;

/// Application settings.
///
/// Currently exposes locale selection and session information. Nothing here
/// mutates financial data.
class SettingsScreen extends ConsumerWidget {
  const SettingsScreen({super.key});

  static const appVersion = AppBuildInfo.version;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final user = ref.watch(currentUserProvider);
    final locale = ref.watch(localeControllerProvider).value;
    final companyAsync = ref.watch(companyProfileProvider);
    final company = companyAsync.asData?.value;
    final runtimeBuild = ref.watch(_runtimeBuildInfoProvider).asData?.value;
    final apiCommit = runtimeBuild?['sourceCommit'] is String
        ? runtimeBuild!['sourceCommit'] as String
        : 'unknown';
    final appCommit = AppBuildInfo.sourceCommit;
    final commitMismatch = appCommit != 'unknown' &&
        apiCommit != 'unknown' &&
        appCommit != apiCommit;
    final isArabic = Localizations.localeOf(context).languageCode == 'ar';
    // The branch is shown by name; the internal id is never shown when the name is known.
    final branchesAsync = ref.watch(branchesProvider);
    final branches = branchesAsync.asData?.value ?? const <Map<String, dynamic>>[];
    // While the list loads nothing is shown; if the name cannot be found the id is the last fallback.
    String branchDisplay = branchesAsync.isLoading
        ? l10n.notAvailable
        : ((user?.branchId?.isNotEmpty ?? false) ? user!.branchId! : l10n.notAvailable);
    for (final b in branches) {
      if ('${b['id']}' == user?.branchId) {
        final ar = '${b['nameAr'] ?? ''}'.trim();
        final en = '${b['nameEn'] ?? ''}'.trim();
        final name = isArabic ? (ar.isNotEmpty ? ar : en) : (en.isNotEmpty ? en : ar);
        if (name.isNotEmpty) {
          branchDisplay = name;
          break;
        }
      }
    }
    final dirtyLabel = AppBuildInfo.sourceDirty == 'true'
        ? ' · ${l10n.aboutUncommittedBuild}'
        : '';
    final apiStateLabel = runtimeBuild == null
        ? (isArabic ? ' · غير متصل' : ' · unavailable')
        : '';
    final nameAr = (company?['nameAr'] as String?)?.trim() ?? '';
    final nameEn = (company?['nameEn'] as String?)?.trim() ?? '';
    final companyName = isArabic
        ? (nameAr.isNotEmpty ? nameAr : nameEn)
        : (nameEn.isNotEmpty ? nameEn : nameAr);
    final companyDisplay = companyName.isNotEmpty
        ? companyName
        : ((user?.companyId.isNotEmpty ?? false)
            ? user!.companyId
            : l10n.notAvailable);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        PageHeader(title: l10n.settings, subtitle: l10n.aboutDescription),
        Container(
          height: 1,
          color: Theme.of(context).colorScheme.outlineVariant,
        ),
        Expanded(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(AppSpacing.xxl),
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 920),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
        Text(
          isArabic ? 'حسابك' : 'Your account',
          style: Theme.of(context).textTheme.titleMedium,
        ),
        const SizedBox(height: 8),
        Card(
          child: Column(
            children: [
              ListTile(
                leading: const Icon(Icons.person_outline),
                title: Text(l10n.signedInAs),
                subtitle: Text(user?.fullName ?? l10n.notAvailable),
              ),
              ListTile(
                leading: const Icon(Icons.business_outlined),
                title: Text(l10n.company),
                subtitle: Text(companyDisplay),
              ),
              ListTile(
                leading: const Icon(Icons.location_on_outlined),
                title: Text(l10n.branch),
                subtitle: Text(branchDisplay),
              ),
            ],
          ),
        ),
        const SizedBox(height: 16),
        const UserPhotoCard(),
        const SizedBox(height: 16),
        const AppearanceCard(),
        const SizedBox(height:16),
        const TextScaleCard(),
        const SizedBox(height: 16),
        const LanAccessCard(),
        const SizedBox(height: 16),
        const DocumentSettingsCard(),
        const InputVatAccountsCard(),
        const ReorderSettingsCard(),
        const SmartAlertsSettingsCard(),
        const DailySummarySettingsCard(),
        const CustomerClassificationSettingsCard(),
        const PartyOffsetSettingsCard(),
        const CashInvoiceSettingsCard(),
        const SalePriceSuggestionSettingsCard(),
        const WhatsappSettingsCard(),
        const SearchIndexCard(),
        const SizedBox(height: 16),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  l10n.language,
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                const SizedBox(height: 12),
                SegmentedButton<String>(
                  segments: [
                    ButtonSegment(
                      value: 'system',
                      label: Text(l10n.systemDefault),
                    ),
                    ButtonSegment(value: 'en', label: Text(l10n.english)),
                    ButtonSegment(value: 'ar', label: Text(l10n.arabic)),
                  ],
                  selected: {locale?.languageCode ?? 'system'},
                  onSelectionChanged: (selection) {
                    final value = selection.first;
                    ref
                        .read(localeControllerProvider.notifier)
                        .setLocale(value == 'system' ? null : Locale(value));
                  },
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 16),
        // The licence screen: state, the activation code, and the one place a
        // key is entered. Visible to everyone, because the person at the
        // machine is often the one who has to read the code out.
        Card(
          child: ListTile(
            leading: const Icon(Icons.verified_user_outlined),
            title: Text(l10n.licence),
            subtitle: Text(l10n.licenceSettingsSubtitle),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => context.go(AppRoutes.licence),
          ),
        ),
        // Add-ons: the screen that shows the company id and takes the add-on key.
        // Installing an add-on is the owner's decision, but turning one on is
        // the decision of the administrator of the company it runs in - and a
        // company created after the first has its own administrator, who is not
        // the program's owner. Offering the card to the owner alone left those
        // companies with no way to enter a key.
        if ((user?.isSuperAdmin ?? false) ||
            (user?.can('admin.company.manage') ?? false)) ...[
          const SizedBox(height: 16),
          Card(
            child: ListTile(
              leading: const Icon(Icons.extension_outlined),
              title: Text(l10n.addons),
              subtitle: Text(l10n.addonsSettingsSubtitle),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => context.go(AppRoutes.addons),
            ),
          ),
        ],
        // Configuring an approval chain is a different power from deciding one.
        // The card appears only for people who may read the policies, and the
        // screen itself respects the same permission, so a link that would be
        // refused is never offered.
        if (user?.can('admin.approvals.read') ?? false) ...[
          const SizedBox(height: 16),
          Card(
            child: ListTile(
              leading: const Icon(Icons.rule_outlined),
              title: Text(isArabic ? 'سياسات الموافقات' : 'Approval policies'),
              subtitle: Text(
                isArabic
                    ? 'من يجب أن يعتمد ماذا، وبأي ترتيب وشروط'
                    : 'Who must approve what, in order and under what conditions',
              ),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => context.go(AppRoutes.approvalPolicies),
            ),
          ),
        ],
        const SizedBox(height: 16),
        Card(
          child: Column(
            children: [
              ListTile(
                leading: const Icon(Icons.info_outline),
                title: Text(l10n.about),
                subtitle: Text('${l10n.aboutDescription}\n\n${l10n.aboutBody}'),
                isThreeLine: true,
              ),
              ExpansionTile(
                leading: const Icon(Icons.build_circle_outlined),
                title: Text(l10n.aboutTechnicalDetails),
                childrenPadding: const EdgeInsetsDirectional.fromSTEB(72, 0, 16, 12),
                expandedCrossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    [
                      '${l10n.version}: $appVersion',
                      '${isArabic ? 'بناء الواجهة' : 'Client build'}: '
                          '${_shortCommit(appCommit)}$dirtyLabel',
                      '${isArabic ? 'بناء الخادم' : 'API build'}: '
                          '${_shortCommit(apiCommit)}$apiStateLabel',
                      if (commitMismatch)
                        isArabic
                            ? 'تنبيه: الواجهة والخادم مبنيان من نسختين مختلفتين من المصدر.'
                            : 'Notice: client and server were built from different source commits.',
                    ].join('\n'),
                    style: commitMismatch
                        ? TextStyle(color: Theme.of(context).colorScheme.error)
                        : null,
                  ),
                ],
              ),
            ],
          ),
        ),
                    const SizedBox(height: AppSpacing.xxl),
                    Align(
                      alignment: AlignmentDirectional.centerStart,
                      child: FilledButton.tonalIcon(
                        onPressed: () =>
                            ref.read(authControllerProvider.notifier).signOut(),
                        icon: const Icon(Icons.logout, size: 18),
                        label: Text(l10n.signOut),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }
}
