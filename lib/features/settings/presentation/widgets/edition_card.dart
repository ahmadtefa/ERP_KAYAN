import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../providers/edition_provider.dart';

/// The company-level switch between the full program and the warehouse-only
/// edition. Same program and same data: the switch only hides sales,
/// purchasing and accounting (and the server refuses them). It can be turned
/// back at any time, and nothing is deleted either way.
class EditionCard extends ConsumerStatefulWidget {
  const EditionCard({super.key});

  @override
  ConsumerState<EditionCard> createState() => _EditionCardState();
}

class _EditionCardState extends ConsumerState<EditionCard> {
  bool _saving = false;

  bool get _ar => Localizations.localeOf(context).languageCode == 'ar';

  Future<void> _change(bool warehouseOnly) async {
    final ar = _ar;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(
          warehouseOnly
              ? (ar ? 'تفعيل نسخة المخازن فقط' : 'Switch to the warehouse-only edition')
              : (ar ? 'العودة إلى النسخة الكاملة' : 'Switch back to the full edition'),
        ),
        content: Text(
          warehouseOnly
              ? (ar
                  ? 'ستُخفى شاشات المبيعات والمشتريات والمحاسبة والنقدية وغيرها، ويرفض الخادم فتحها. تبقى كل البيانات كما هي ويمكنك العودة في أي وقت. هل تريد المتابعة؟'
                  : 'Sales, purchasing, accounting, cash and the other screens will be hidden and the server will refuse them. All data stays as it is and you can switch back at any time. Continue?')
              : (ar
                  ? 'ستظهر كل الشاشات من جديد بحسب صلاحيات كل مستخدم. هل تريد المتابعة؟'
                  : 'All screens return, according to each user’s permissions. Continue?'),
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
        body: {'editionMode': warehouseOnly ? 'WAREHOUSE_ONLY' : 'FULL'},
      );
      ref.invalidate(editionModeProvider);
    } catch (error) {
      if (mounted) showAppError(context, error);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ar = _ar;
    final canEdit = ref.watch(currentUserProvider)?.isSuperAdmin == true;
    final mode = ref.watch(editionModeProvider).value ?? EditionMode.full;
    final warehouseOnly = mode == EditionMode.warehouseOnly;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(ar ? 'نسخة المخازن فقط' : 'Warehouse-only edition'),
              subtitle: Text(
                ar
                    ? 'تُظهر شاشات المخازن والأصناف والجرد والتحويلات فقط، وتخفي المبيعات والمشتريات والمحاسبة. البيانات لا تُحذف، ويمكن إلغاء التفعيل في أي وقت.'
                    : 'Shows only items, warehouses, counts and transfers, and hides sales, purchasing and accounting. No data is deleted and it can be turned off at any time.',
              ),
              value: warehouseOnly,
              onChanged: canEdit && !_saving ? _change : null,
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
