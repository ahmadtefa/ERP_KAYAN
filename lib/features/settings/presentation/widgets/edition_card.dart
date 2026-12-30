import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../providers/edition_provider.dart';

/// The company-level switch between the editions of the same program.
///
/// One program, one database: the edition only decides which screens the
/// company keeps (and the server refuses the rest). It can be turned back at
/// any time, and nothing is deleted either way.
class EditionCard extends ConsumerStatefulWidget {
  const EditionCard({super.key});

  @override
  ConsumerState<EditionCard> createState() => _EditionCardState();
}

class _EditionCardState extends ConsumerState<EditionCard> {
  bool _saving = false;

  bool get _ar => Localizations.localeOf(context).languageCode == 'ar';

  String _code(EditionMode mode) => switch (mode) {
        EditionMode.warehouseOnly => 'WAREHOUSE_ONLY',
        EditionMode.contractingOnly => 'CONTRACTING_ONLY',
        EditionMode.agricultureOnly => 'AGRICULTURE_ONLY',
        EditionMode.full => 'FULL',
      };

  String _title(EditionMode mode) {
    final ar = _ar;
    return switch (mode) {
      EditionMode.full => ar ? 'النسخة الكاملة' : 'Full program',
      EditionMode.warehouseOnly => ar ? 'نسخة المخازن فقط' : 'Warehouse-only edition',
      EditionMode.contractingOnly => ar ? 'نسخة المقاولات' : 'Contracting edition',
      EditionMode.agricultureOnly => ar ? 'نسخة الزراعة' : 'Farming edition',
    };
  }

  String _subtitle(EditionMode mode) {
    final ar = _ar;
    return switch (mode) {
      EditionMode.full => ar
          ? 'كل الشاشات، بحسب صلاحيات كل مستخدم.'
          : 'Every screen, according to each user’s permissions.',
      EditionMode.warehouseOnly => ar
          ? 'المخازن والأصناف والجرد والتحويلات فقط، وتخفي المبيعات والمشتريات والمحاسبة.'
          : 'Only items, warehouses, counts and transfers; sales, purchasing and accounting are hidden.',
      EditionMode.contractingOnly => ar
          ? 'العقود والمستخلصات والمخزن والموردين والعملاء والمحاسبة الأساسية والخزينة والبنوك والمشتريات والتقارير، وتخفي فواتير البيع وعروض الأسعار والرواتب والأقساط ونقاط البيع.'
          : 'Contracts and claims, the store, suppliers and customers, the accounting core, cash and banks, purchases and reports. Sales invoices, quotations, payroll, installments and the POS are hidden.',
      EditionMode.agricultureOnly => ar
          ? 'الأراضي والدورات الزراعية ومصروفاتها والحصاد والمستلزمات، والمخزن والموردين والعملاء وفواتير البيع والخزينة والمحاسبة والتقارير. وتخفي نقاط البيع والرواتب والأقساط والعمولات والمقاولات والأصول الثابتة.'
          : 'Land, crop cycles and their expenses, harvest and supplies, the store, suppliers and customers, sales invoices, cash, the accounting core and reports. The POS, payroll, installments, commissions, contracting and fixed assets are hidden.',
    };
  }

  Future<void> _change(EditionMode mode) async {
    final ar = _ar;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(_title(mode)),
        content: Text(
          ar
              ? '${_subtitle(mode)} تبقى كل البيانات كما هي ويمكنك تغيير النسخة في أي وقت. هل تريد المتابعة؟'
              : '${_subtitle(mode)} All data stays as it is and the edition can be changed at any time. Continue?',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(ar ? 'إلغاء' : 'Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(ar ? 'متابعة' : 'Continue'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() => _saving = true);
    try {
      await ref.read(apiClientProvider).patch(
        '/accounting/settings',
        body: {'editionMode': _code(mode)},
      );
      ref.invalidate(editionInfoProvider);
    } catch (error) {
      if (mounted) showAppError(context, error);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ar = _ar;
    // A build that is one edition carries only that edition's screens, so the
    // switch would offer doors that do not open. The card is not drawn at all.
    if (ref.watch(editionLockedProvider)) return const SizedBox.shrink();
    final canEdit = ref.watch(currentUserProvider)?.isSuperAdmin == true;
    final mode = ref.watch(editionModeProvider).value ?? EditionMode.full;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              ar ? 'نسخة البرنامج' : 'Program edition',
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: 8),
            for (final option in EditionMode.values)
              ListTile(
                key: ValueKey('edition-${_code(option)}'),
                contentPadding: EdgeInsets.zero,
                leading: Icon(
                  option == mode
                      ? Icons.radio_button_checked
                      : Icons.radio_button_unchecked,
                  color: option == mode ? Theme.of(context).colorScheme.primary : null,
                ),
                title: Text(_title(option)),
                subtitle: Text(_subtitle(option)),
                onTap: canEdit && !_saving && option != mode ? () => _change(option) : null,
              ),
            if (!canEdit)
              Text(
                ar
                    ? 'يغيّر هذا الخيار المدير العام وحده.'
                    : 'Only the super administrator can change this.',
                style: Theme.of(context).textTheme.bodySmall,
              ),
          ],
        ),
      ),
    );
  }
}
