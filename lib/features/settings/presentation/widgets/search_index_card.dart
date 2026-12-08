import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../auth/presentation/providers/auth_providers.dart';

/// Whether this installation's own database has the trigram indexes that make
/// the search boxes fast.
///
/// The indexes are created by a migration that needs the `pg_trgm` extension,
/// which belongs to PostgreSQL's contrib modules. A server without contrib
/// installs and runs perfectly - and then every search reads whole tables. That
/// is not something a person should have to discover from a stopwatch, so the
/// status is read from the database catalogue and shown here.
final searchIndexStatusProvider = FutureProvider.autoDispose<Json>((ref) async {
  return ref.read(apiClientProvider).getObject('/search/index-status');
});

class SearchIndexCard extends ConsumerWidget {
  const SearchIndexCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final status = ref.watch(searchIndexStatusProvider);

    final data = status.asData?.value;
    final ready = data == null ? null : flag(data, 'ready');
    final indexes = data == null ? 0 : (asNum(data['indexes']) ?? 0).toInt();
    final trigram = data == null ? false : flag(data, 'trigram');

    final statusText = ready == null
        ? (arabic ? 'غير معروف' : 'Unknown')
        : ready
            ? (arabic ? 'مفعّلة ($indexes فهرس)' : 'Enabled ($indexes indexes)')
            : (arabic ? 'غير مفعّلة' : 'Not enabled');
    final detail = ready == null
        ? (arabic
            ? 'مقدرناش نقرا حالة الفهارس من قاعدة البيانات.'
            : 'The index status could not be read from the database.')
        : ready
            ? (arabic
                ? 'البحث في الأصناف والعملاء والموردين وأرقام المستندات بيستخدم فهارس trigram، فمش بيقرا الجداول كلها.'
                : 'Searches over items, customers, suppliers and document numbers use trigram indexes instead of reading whole tables.')
            : trigram
                ? (arabic
                    ? 'الـpg_trgm متسطّب، بس الفهارس مش موجودة. شغّل تحديث قاعدة البيانات (الـmigrations) وهي بتعملها. لحد ساعتها البحث شغال لكن أبطأ.'
                    : 'pg_trgm is installed but the indexes are missing. Run the database migrations, which create them. Until then search works but reads whole tables.')
                : (arabic
                    ? 'نسخة PostgreSQL دي مفيهاش pg_trgm (حزم contrib)، فالفهارس ما اتعملتش. البحث شغال لكنه بيقرا الجداول كلها. ثبّت contrib على السيرفر وبعدها شغّل الـmigrations.'
                    : 'This PostgreSQL has no pg_trgm extension (contrib modules), so the indexes were not created. Search works but reads whole tables. Install contrib on the server, then run the migrations.');

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.bolt_rounded, color: theme.colorScheme.primary),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    arabic ? 'فهارس البحث السريع' : 'Fast search indexes',
                    style: theme.textTheme.titleMedium,
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: AppSpacing.sm, vertical: 2),
                  decoration: BoxDecoration(
                    color: (ready == true
                            ? Colors.green
                            : ready == false
                                ? theme.colorScheme.error
                                : theme.colorScheme.outline)
                        .withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(AppRadii.pill),
                  ),
                  child: Text(
                    statusText,
                    style: theme.textTheme.labelMedium?.copyWith(
                      color: ready == true
                          ? Colors.green.shade800
                          : ready == false
                              ? theme.colorScheme.error
                              : theme.colorScheme.outline,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                IconButton(
                  tooltip: l10n.refresh,
                  icon: const Icon(Icons.refresh_rounded, size: 20),
                  onPressed: () => ref.invalidate(searchIndexStatusProvider),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.xs),
            Text(detail, style: theme.textTheme.bodySmall),
            if (status.hasError) ...[
              const SizedBox(height: AppSpacing.xs),
              Text(
                arabic ? 'تعذر قراءة الحالة من السيرفر.' : 'The status could not be read from the server.',
                style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.error),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
