import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/json/json_utils.dart';
import '../../features/common/presentation/providers/resource_providers.dart';
import 'data_dialog.dart';
import 'resizable_table.dart';
import 'state_views.dart';

/// Picks a customer for a document an add-on writes.
///
/// The add-on never sees the customer list: it asks for one customer by id when
/// it writes the document, so the picker here is the same list the program's own
/// invoice screen shows, filtered the same way and behind the same permission.
/// A person without `parties.customers.read` is told so instead of being shown
/// an empty list.
Future<Json?> showCustomerPicker(BuildContext context, {String? title}) {
  return showDataDialog<Json>(
    context,
    storageKey: 'customer-picker',
    title: title,
    icon: Icons.people_outline,
    initialSize: const Size(760, 560),
    child: const CustomerPickerDialog(),
  );
}

class CustomerPickerDialog extends ConsumerStatefulWidget {
  const CustomerPickerDialog({super.key});

  @override
  ConsumerState<CustomerPickerDialog> createState() => _CustomerPickerDialogState();
}

class _CustomerPickerDialogState extends ConsumerState<CustomerPickerDialog> {
  final _search = TextEditingController();
  String _query = '';

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  List<Json> _filter(List<Json> rows) {
    final active = rows
        .where((row) => flag(row, 'isActive', fallback: true))
        .toList(growable: false);
    if (_query.isEmpty) return active;
    final query = _query.toLowerCase();
    return active
        .where((row) {
          final name = text(row, 'nameAr').isNotEmpty
              ? text(row, 'nameAr')
              : text(row, 'nameEn');
          return text(row, 'code').toLowerCase().contains(query) ||
              name.toLowerCase().contains(query) ||
              text(row, 'phone').toLowerCase().contains(query);
        })
        .toList(growable: false);
  }

  @override
  Widget build(BuildContext context) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final customers = ref.watch(activeCustomersProvider);
    return Padding(
      padding: const EdgeInsets.all(12),
      child: Column(
        children: [
          TextField(
            controller: _search,
            autofocus: true,
            decoration: InputDecoration(
              labelText: arabic ? 'بحث بالاسم أو الكود أو التليفون' : 'Search by name, code or phone',
              prefixIcon: const Icon(Icons.search),
              border: const OutlineInputBorder(),
              isDense: true,
            ),
            onChanged: (value) => setState(() => _query = value.trim()),
          ),
          const SizedBox(height: 8),
          Expanded(
            child: AsyncStateView<List<Json>>(
              value: customers,
              onRetry: () => ref.invalidate(activeCustomersProvider),
              isEmpty: (rows) => _filter(rows).isEmpty,
              emptyMessage: arabic ? 'مفيش عملاء مطابقين' : 'No matching customers',
              data: (rows) => ResizableTable(
                storageKey: 'customer-picker',
                rows: _filter(rows),
                onTap: (row) => Navigator.of(context).pop(row),
                columns: [
                  ResizableColumn(
                    arabic ? 'الكود' : 'Code',
                    width: 110,
                    value: (row) => text(row, 'code'),
                  ),
                  ResizableColumn(
                    arabic ? 'الاسم' : 'Name',
                    width: 300,
                    value: (row) => arabic && text(row, 'nameAr').isNotEmpty
                        ? text(row, 'nameAr')
                        : text(row, 'nameEn', fallback: text(row, 'nameAr')),
                  ),
                  ResizableColumn(
                    arabic ? 'التليفون' : 'Phone',
                    width: 150,
                    value: (row) => text(row, 'phone'),
                  ),
                ],
                actions: (row) => [
                  Flexible(
                    child: TextButton(
                      onPressed: () => Navigator.of(context).pop(row),
                      child: Text(
                        arabic ? 'اختيار' : 'Select',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
