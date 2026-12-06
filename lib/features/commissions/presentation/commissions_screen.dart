import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../app/theme/design_tokens.dart';
import '../../../core/json/amount_format.dart';
import '../../../core/json/json_utils.dart';
import '../../../shared/widgets/form_sheet.dart';
import '../../../shared/widgets/records_table.dart';
import '../../../shared/widgets/state_views.dart';
import '../../auth/presentation/providers/auth_providers.dart';
import '../../common/presentation/providers/resource_providers.dart';
import '../../common/presentation/screens/module_scaffold.dart';
import '../../../shared/widgets/table_stripes.dart';

/// Sales-rep commissions, in two sections the way the business asked for them:
/// the settings (each rep's monthly target and the achievement bands) and the
/// commission itself (what each rep earned in a month, and paying it out).
final commissionRepsProvider =
    AsyncNotifierProvider<CommissionRepsController, List<Json>>(
      CommissionRepsController.new,
    );
final commissionTiersProvider =
    AsyncNotifierProvider<CommissionTiersController, List<Json>>(
      CommissionTiersController.new,
    );
final commissionPayoutsProvider =
    AsyncNotifierProvider<CommissionPayoutsController, List<Json>>(
      CommissionPayoutsController.new,
    );
final commissionUnassignedProvider =
    AsyncNotifierProvider<CommissionUnassignedController, List<Json>>(
      CommissionUnassignedController.new,
    );

/// One month's earnings, straight from the server: the target, the sales before
/// VAT, how much of the target that is, the band's rate and the commission.
final commissionSummaryProvider = FutureProvider.autoDispose
    .family<Json, String>((ref, month) {
      return ref
          .read(apiClientProvider)
          .get('/commissions/summary?month=$month');
    });

class CommissionRepsController extends JsonListController {
  @override
  String get resourcePath => '/commissions/reps';
}

class CommissionTiersController extends JsonListController {
  @override
  String get resourcePath => '/commissions/tiers';
}

class CommissionPayoutsController extends JsonListController {
  @override
  String get resourcePath => '/commissions/payouts';
}

class CommissionUnassignedController extends JsonListController {
  @override
  String get resourcePath => '/commissions/unassigned';
}

/// A percentage as a reader says it: 62, 0.5, 1.25.
String percentText(Object? value) {
  final n = value is num ? value.toDouble() : double.tryParse('$value');
  if (n == null) return '—';
  final text = n.toStringAsFixed(4);
  return '${text.replaceFirst(RegExp(r'\.?0+$'), '')}%';
}

String moneyText(Object? value) => formatAmount(asString(value));

String _monthKey(DateTime month) =>
    '${month.year}-${month.month.toString().padLeft(2, '0')}';
String _monthFirst(DateTime month) => '${_monthKey(month)}-01';
String _monthLast(DateTime month) =>
    '${_monthKey(month)}-${DateTime(month.year, month.month + 1, 0).day.toString().padLeft(2, '0')}';

/// A date the way a reader says it: 3 فبراير 2026, or 3 February 2026.
String _dateLabel(BuildContext context, String raw) {
  final parsed = DateTime.tryParse(raw);
  if (parsed == null) return raw;
  return DateFormat.yMMMMd(Localizations.localeOf(context).toLanguageTag())
      .format(parsed);
}

class CommissionsScreen extends ConsumerStatefulWidget {
  const CommissionsScreen({super.key});

  @override
  ConsumerState<CommissionsScreen> createState() => _CommissionsScreenState();
}

class _CommissionsScreenState extends ConsumerState<CommissionsScreen> {
  /// 0 is the settings, 1 is the commission.
  int _section = 0;
  DateTime _month = DateTime(DateTime.now().year, DateTime.now().month);

  bool get _arabic => Localizations.localeOf(context).languageCode == 'ar';

  String _name(Json r, {String en = 'nameEn', String ar = 'nameAr'}) => _arabic
      ? text(r, ar, fallback: text(r, en))
      : text(r, en, fallback: text(r, ar));

  bool get _canManage =>
      ref.watch(currentUserProvider)?.can('commissions.manage') ?? false;

  void _reloadAll() {
    ref.invalidate(commissionRepsProvider);
    ref.invalidate(commissionTiersProvider);
    ref.invalidate(commissionPayoutsProvider);
    ref.invalidate(commissionUnassignedProvider);
    ref.invalidate(commissionSummaryProvider);
  }

  void _reloadCommission() {
    ref.invalidate(commissionUnassignedProvider);
    ref.invalidate(commissionSummaryProvider);
  }

  void _shiftMonth(int months) {
    setState(() => _month = DateTime(_month.year, _month.month + months));
  }

  @override
  Widget build(BuildContext context) {
    return ModuleScaffold(
      title: _arabic ? 'عمولات المندوبين' : 'Sales-rep commissions',
      eyebrow: _arabic ? 'المبيعات' : 'Sales',
      trailing: Wrap(
        spacing: 8,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          if (_canManage && _section == 0)
            FilledButton.icon(
              key: const ValueKey('commission-new-rep'),
              onPressed: () => _repForm(null),
              icon: const Icon(Icons.person_add_alt_outlined, size: 18),
              label: Text(_arabic ? 'مندوب جديد' : 'New rep'),
            ),
          if (_canManage && _section == 1)
            OutlinedButton.icon(
              key: const ValueKey('commission-unassigned'),
              onPressed: _showUnassigned,
              icon: const Icon(Icons.receipt_long_outlined, size: 18),
              label: Text(
                _arabic ? 'فواتير بلا مندوب' : 'Invoices without a rep',
              ),
            ),
          if (_section == 1)
            OutlinedButton.icon(
              key: const ValueKey('commission-payouts'),
              onPressed: _showPayouts,
              icon: const Icon(Icons.history, size: 18),
              label: Text(_arabic ? 'سجل الصرف' : 'Paid out'),
            ),
          IconButton(
            tooltip: _arabic ? 'تحديث' : 'Refresh',
            icon: const Icon(Icons.refresh),
            onPressed: _reloadAll,
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
            child: Row(
              children: [
                for (final entry in [
                  (0, _arabic ? 'الإعدادات' : 'Settings', Icons.tune),
                  (
                    1,
                    _arabic ? 'العمولة' : 'Commission',
                    Icons.payments_outlined,
                  ),
                ])
                  Padding(
                    padding: const EdgeInsetsDirectional.only(end: 8),
                    child: ChoiceChip(
                      key: ValueKey('commission-section-${entry.$1}'),
                      avatar: Icon(entry.$3, size: 18),
                      label: Text(entry.$2),
                      selected: _section == entry.$1,
                      onSelected: (_) => setState(() => _section = entry.$1),
                    ),
                  ),
              ],
            ),
          ),
          Expanded(child: _section == 0 ? _settings() : _commission()),
        ],
      ),
    );
  }

  // ------------------------------------------------------------- settings

  Widget _settings() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Expanded(flex: 3, child: _reps()),
        const Divider(height: 1),
        Expanded(flex: 3, child: _tiers()),
      ],
    );
  }

  Widget _sectionHeader(String title, String subtitle, {Widget? action}) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: Theme.of(context).textTheme.titleMedium),
                if (subtitle.isNotEmpty)
                  Text(subtitle, style: Theme.of(context).textTheme.bodySmall),
              ],
            ),
          ),
          ?action,
        ],
      ),
    );
  }

  Widget _reps() {
    final async = ref.watch(commissionRepsProvider);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _sectionHeader(
          _arabic ? 'المندوبون والمستهدف' : 'Reps and their target',
          _arabic
              ? 'المستهدف الشهري لكل مندوب، وعدد العملاء المرتبطين به. بلا مستهدف تُطبق النسبة الثابتة.'
              : 'Each rep\'s monthly target and how many customers buy through them. With no target the flat rate applies.',
        ),
        Expanded(
          child: AsyncStateView<List<Json>>(
            value: async,
            onRetry: () => ref.read(commissionRepsProvider.notifier).reload(),
            isEmpty: (rows) => rows.isEmpty,
            emptyMessage: _arabic
                ? 'لا يوجد مندوبون. أضف مندوبًا بمستهدفه الشهري.'
                : 'No reps yet. Add a rep with their monthly target.',
            data: (rows) => RecordsTable(
              rows: rows,
              columns: [
                ColumnSpec(
                  _arabic ? 'المندوب' : 'Rep',
                  value: _name,
                  emphasise: true,
                ),
                ColumnSpec(
                  _arabic ? 'المستهدف الشهري' : 'Monthly target',
                  value: (r) => moneyText(r['monthlyTarget']),
                  numeric: true,
                ),
                ColumnSpec(
                  _arabic ? 'العملاء' : 'Customers',
                  value: (r) => '${r['customerCount'] ?? 0}',
                  numeric: true,
                ),
                ColumnSpec(
                  _arabic ? 'النسبة الثابتة' : 'Flat rate',
                  value: (r) => percentText(r['ratePercent']),
                  numeric: true,
                ),
                ColumnSpec(
                  _arabic ? 'الحالة' : 'Status',
                  value: (r) => r['active'] == false
                      ? (_arabic ? 'متوقف' : 'Inactive')
                      : (_arabic ? 'يعمل' : 'Active'),
                  tone: (r) =>
                      r['active'] == false ? AppTone.neutral : AppTone.success,
                ),
              ],
              actions: (row) => [
                if (_canManage)
                  IconButton(
                    key: ValueKey('rep-edit-${text(row, 'id')}'),
                    tooltip: _arabic ? 'تعديل' : 'Edit',
                    icon: const Icon(Icons.edit_outlined, size: 20),
                    onPressed: () => _repForm(row),
                  ),
              ],
            ),
          ),
        ),
      ],
    );
  }

  Widget _tiers() {
    final async = ref.watch(commissionTiersProvider);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _sectionHeader(
          _arabic ? 'شرائح العمولة' : 'Commission bands',
          _arabic
              ? 'نسبة تحقيق المستهدف ← نسبة العمولة. النسبة المقابلة للشريحة تُطبق على كل مبيعات الشهر.'
              : 'Achievement of the target -> commission rate. The rate of the band reached applies to all the month\'s sales.',
          action: _canManage
              ? TextButton.icon(
                  key: const ValueKey('commission-new-tier'),
                  onPressed: _tierForm,
                  icon: const Icon(Icons.add, size: 18),
                  label: Text(_arabic ? 'شريحة' : 'Band'),
                )
              : null,
        ),
        Expanded(
          child: AsyncStateView<List<Json>>(
            value: async,
            onRetry: () => ref.read(commissionTiersProvider.notifier).reload(),
            isEmpty: (rows) => rows.isEmpty,
            emptyMessage: _arabic
                ? 'لا توجد شرائح. أضف شريحة مثل 50% ← 1%.'
                : 'No bands yet. Add one such as 50% -> 1%.',
            data: (rows) => RecordsTable(
              rows: rows,
              columns: [
                ColumnSpec(
                  _arabic ? 'عند تحقيق' : 'At achievement',
                  value: (r) => percentText(r['fromPercent']),
                  numeric: true,
                  emphasise: true,
                ),
                ColumnSpec(
                  _arabic ? 'العمولة' : 'Commission',
                  value: (r) => percentText(r['ratePercent']),
                  numeric: true,
                ),
              ],
              actions: (row) => [
                if (_canManage)
                  IconButton(
                    key: ValueKey('tier-edit-${text(row, 'id')}'),
                    tooltip: _arabic ? 'تعديل' : 'Edit',
                    icon: const Icon(Icons.edit_outlined, size: 20),
                    onPressed: () => _tierForm(row),
                  ),
                if (_canManage)
                  IconButton(
                    key: ValueKey('tier-delete-${text(row, 'id')}'),
                    tooltip: _arabic ? 'حذف' : 'Delete',
                    icon: const Icon(Icons.delete_outline, size: 20),
                    onPressed: () => _deleteTier(row),
                  ),
              ],
            ),
          ),
        ),
      ],
    );
  }

  // ----------------------------------------------------------- commission

  Widget _commission() {
    final month = _monthKey(_month);
    final async = ref.watch(commissionSummaryProvider(month));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
          child: Row(
            children: [
              IconButton(
                key: const ValueKey('commission-month-prev'),
                tooltip: _arabic ? 'الشهر السابق' : 'Previous month',
                icon: const Icon(Icons.chevron_left),
                onPressed: () => _shiftMonth(-1),
              ),
              Text(
                DateFormat.yMMMM(
                  Localizations.localeOf(context).toLanguageTag(),
                ).format(_month),
                style: Theme.of(context).textTheme.titleMedium,
              ),
              IconButton(
                key: const ValueKey('commission-month-next'),
                tooltip: _arabic ? 'الشهر التالي' : 'Next month',
                icon: const Icon(Icons.chevron_right),
                onPressed: () => _shiftMonth(1),
              ),
              const Spacer(),
              if (async.value != null)
                Text(
                  _arabic
                      ? 'المستحق: ${moneyText(async.value!['totals']?['due'])}'
                      : 'Due: ${moneyText(async.value!['totals']?['due'])}',
                  style: Theme.of(context).textTheme.bodyMedium,
                ),
            ],
          ),
        ),
        Expanded(
          child: AsyncStateView<Json>(
            value: async,
            onRetry: () => ref.invalidate(commissionSummaryProvider(month)),
            data: (data) {
              final rows = (data['items'] as List? ?? const []).cast<Json>();
              if (rows.isEmpty) {
                return Center(
                  child: Text(
                    _arabic ? 'لا يوجد مندوبون بعد.' : 'No reps yet.',
                  ),
                );
              }
              return RecordsTable(
                rows: rows,
                columns: [
                  ColumnSpec(
                    _arabic ? 'المندوب' : 'Rep',
                    value: _name,
                    emphasise: true,
                  ),
                  ColumnSpec(
                    _arabic ? 'المستهدف' : 'Target',
                    value: (r) => moneyText(r['monthlyTarget']),
                    numeric: true,
                  ),
                  ColumnSpec(
                    _arabic ? 'المبيعات قبل الضريبة' : 'Sales before VAT',
                    value: (r) => moneyText(r['basis']),
                    numeric: true,
                  ),
                  ColumnSpec(
                    _arabic ? 'التحقيق' : 'Achieved',
                    value: (r) => r['achievementPercent'] == null
                        ? (_arabic ? 'بلا مستهدف' : 'No target')
                        : percentText(r['achievementPercent']),
                    numeric: true,
                  ),
                  ColumnSpec(
                    _arabic ? 'نسبة العمولة' : 'Rate',
                    value: (r) => percentText(r['ratePercent']),
                    numeric: true,
                  ),
                  ColumnSpec(
                    _arabic ? 'العمولة' : 'Commission',
                    value: (r) => moneyText(r['commission']),
                    numeric: true,
                  ),
                  ColumnSpec(
                    _arabic ? 'المستحق' : 'Due',
                    value: (r) => moneyText(r['due']),
                    numeric: true,
                    tone: (r) => (r['due'] is num && (r['due'] as num) > 0)
                        ? AppTone.success
                        : AppTone.neutral,
                  ),
                ],
                actions: (row) => [
                  IconButton(
                    key: ValueKey('commission-documents-${text(row, 'repId')}'),
                    tooltip: _arabic ? 'المستندات' : 'Documents',
                    icon: const Icon(Icons.receipt_long_outlined, size: 20),
                    onPressed: () => _showRepDocuments(row),
                  ),
                  if (_canManage &&
                      row['due'] is num &&
                      (row['due'] as num) > 0)
                    IconButton(
                      key: ValueKey('commission-pay-${text(row, 'repId')}'),
                      tooltip: _arabic ? 'صرف العمولة' : 'Pay the commission',
                      icon: const Icon(Icons.payments_outlined, size: 20),
                      onPressed: () => _payout(row),
                    ),
                ],
              );
            },
          ),
        ),
      ],
    );
  }

  // --------------------------------------------------------------- forms

  Future<void> _repForm(Json? rep) async {
    final editing = rep != null;
    final saved = await showFormSheet(
      context,
      title: editing
          ? (_arabic ? 'تعديل المندوب' : 'Edit the rep')
          : (_arabic ? 'مندوب جديد' : 'New rep'),
      submitLabel: _arabic ? 'حفظ' : 'Save',
      initial: rep == null
          ? const <String, dynamic>{}
          : <String, dynamic>{
              'nameEn': text(rep, 'nameEn'),
              'nameAr': text(rep, 'nameAr'),
              'ratePercent': '${rep['ratePercent']}',
              'monthlyTarget': '${rep['monthlyTarget'] ?? 0}',
              'active': rep['active'] != false,
            },
      fields: [
        FieldSpec(
          'nameEn',
          _arabic ? 'الاسم بالإنجليزية' : 'Name in English',
          required: true,
          maxLength: 120,
        ),
        FieldSpec(
          'nameAr',
          _arabic ? 'الاسم بالعربية' : 'Name in Arabic',
          required: true,
          maxLength: 120,
        ),
        FieldSpec(
          'monthlyTarget',
          _arabic ? 'المستهدف الشهري' : 'Monthly target',
          kind: FieldKind.decimal,
          helper: _arabic
              ? 'مبيعات الشهر قبل الضريبة التي يقاس عليها تحقيق المستهدف. صفر يعني بلا مستهدف.'
              : 'The month\'s sales before VAT the achievement is measured against. Zero means no target.',
        ),
        FieldSpec(
          'ratePercent',
          _arabic ? 'النسبة الثابتة %' : 'Flat rate %',
          kind: FieldKind.decimal,
          required: true,
          helper: _arabic
              ? 'تُستخدم فقط إذا لم يُحدَّد مستهدف. مع المستهدف تحدد النسبة شريحة التحقيق.'
              : 'Used only when no target is set. With a target, the band sets the rate.',
        ),
        if (editing)
          FieldSpec(
            'active',
            _arabic ? 'يعمل' : 'Active',
            kind: FieldKind.toggle,
          ),
      ],
      onSubmit: (values) async {
        final body = {
          'nameEn': text(values, 'nameEn').trim(),
          'nameAr': text(values, 'nameAr').trim(),
          'ratePercent': text(values, 'ratePercent').trim(),
          'monthlyTarget': text(values, 'monthlyTarget').trim().isEmpty
              ? '0'
              : text(values, 'monthlyTarget').trim(),
          if (editing) 'active': values['active'] == true,
        };
        final api = ref.read(apiClientProvider);
        if (editing) {
          await api.put('/commissions/reps/${text(rep, 'id')}', body: body);
        } else {
          await api.post('/commissions/reps', body: body);
        }
      },
    );
    if (saved != null && mounted) {
      showMessage(context, _arabic ? 'تم الحفظ.' : 'Saved.');
      ref.invalidate(commissionRepsProvider);
      _reloadCommission();
    }
  }

  Future<void> _tierForm([Json? tier]) async {
    final editing = tier != null;
    final saved = await showFormSheet(
      context,
      title: editing
          ? (_arabic ? 'تعديل الشريحة' : 'Edit the band')
          : (_arabic ? 'شريحة جديدة' : 'New band'),
      submitLabel: _arabic ? 'حفظ' : 'Save',
      initial: tier == null
          ? const <String, dynamic>{}
          : <String, dynamic>{
              'fromPercent': '${tier['fromPercent']}',
              'ratePercent': '${tier['ratePercent']}',
            },
      fields: [
        FieldSpec(
          'fromPercent',
          _arabic
              ? 'عند تحقيق % من المستهدف'
              : 'At achievement % of the target',
          kind: FieldKind.decimal,
          required: true,
          helper: _arabic
              ? 'مثال: 50 يعني نصف المستهدف. يمكن أن يزيد على 100.'
              : 'For example 50 is half the target. It can go above 100.',
        ),
        FieldSpec(
          'ratePercent',
          _arabic ? 'نسبة العمولة %' : 'Commission rate %',
          kind: FieldKind.decimal,
          required: true,
          helper: _arabic
              ? 'تُطبق على كل مبيعات الشهر عند بلوغ هذه الشريحة.'
              : 'Applied to all the month\'s sales once this band is reached.',
        ),
      ],
      onSubmit: (values) async {
        final body = {
          'fromPercent': text(values, 'fromPercent').trim(),
          'ratePercent': text(values, 'ratePercent').trim(),
        };
        final api = ref.read(apiClientProvider);
        if (editing) {
          await api.put('/commissions/tiers/${text(tier, 'id')}', body: body);
        } else {
          await api.post('/commissions/tiers', body: body);
        }
      },
    );
    if (saved != null && mounted) {
      showMessage(context, _arabic ? 'تم الحفظ.' : 'Saved.');
      ref.invalidate(commissionTiersProvider);
      _reloadCommission();
    }
  }

  Future<void> _deleteTier(Json tier) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(_arabic ? 'حذف الشريحة؟' : 'Delete the band?'),
        content: Text(
          _arabic
              ? 'تُحذف شريحة ${percentText(tier['fromPercent'])}، وتُعاد تسعير العمولات غير المصروفة على الشرائح الباقية.'
              : 'The ${percentText(tier['fromPercent'])} band is removed and unpaid commissions are re-priced on the bands that remain.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(_arabic ? 'إلغاء' : 'Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(_arabic ? 'حذف' : 'Delete'),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    try {
      await ref
          .read(apiClientProvider)
          .delete('/commissions/tiers/${text(tier, 'id')}');
      if (!mounted) return;
      showMessage(context, _arabic ? 'تم الحذف.' : 'Deleted.');
      ref.invalidate(commissionTiersProvider);
      _reloadCommission();
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
    }
  }

  Future<void> _showRepDocuments(Json rep) async {
    final repId = text(rep, 'repId');
    List<Json> entries;
    try {
      entries = await ref
          .read(apiClientProvider)
          .getList(
            '/commissions/entries',
            query: {
              'repId': repId,
              'from': _monthFirst(_month),
              'to': _monthLast(_month),
            },
          );
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
      return;
    }
    if (!mounted) return;
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(
          _arabic ? 'مستندات ${_name(rep)}' : '${_name(rep)} documents',
        ),
        content: SizedBox(
          width: 720,
          height: 420,
          child: entries.isEmpty
              ? Center(
                  child: Text(
                    _arabic
                        ? 'لا توجد مستندات في هذا الشهر.'
                        : 'No documents this month.',
                  ),
                )
              : SingleChildScrollView(
                  child: DataTable(
                    columns: [
                      DataColumn(label: Text(_arabic ? 'المستند' : 'Document')),
                      DataColumn(label: Text(_arabic ? 'التاريخ' : 'Date')),
                      DataColumn(
                        label: Text(_arabic ? 'قبل الضريبة' : 'Before VAT'),
                        numeric: true,
                      ),
                      DataColumn(
                        label: Text(_arabic ? 'النسبة' : 'Rate'),
                        numeric: true,
                      ),
                      DataColumn(
                        label: Text(_arabic ? 'العمولة' : 'Commission'),
                        numeric: true,
                      ),
                      DataColumn(label: Text(_arabic ? 'الحالة' : 'Status')),
                    ],
                    rows: TableRowTint.rows(context, [
                      for (final e in entries)
                        DataRow(
                          cells: [
                            DataCell(Text(text(e, 'invoiceNumber'))),
                            DataCell(
                              Text(
                                _dateLabel(context, text(e, 'documentDate')),
                              ),
                            ),
                            DataCell(Text(moneyText(e['basis']))),
                            DataCell(Text(percentText(e['ratePercent']))),
                            DataCell(Text(moneyText(e['amount']))),
                            DataCell(
                              Text(
                                text(e, 'status') == 'PAID'
                                    ? (_arabic ? 'مصروفة' : 'Paid')
                                    : (_arabic ? 'مستحقة' : 'Due'),
                              ),
                            ),
                          ],
                        ),
                    ]),
                  ),
                ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(),
            child: Text(_arabic ? 'إغلاق' : 'Close'),
          ),
        ],
      ),
    );
  }

  Future<void> _showUnassigned() async {
    List<Json> rows;
    try {
      rows = await ref
          .read(apiClientProvider)
          .getList('/commissions/unassigned');
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
      return;
    }
    if (!mounted) return;
    List<FieldOption> reps;
    try {
      reps = await _repOptions();
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
      return;
    }
    if (!mounted) return;
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(_arabic ? 'فواتير بلا مندوب' : 'Invoices without a rep'),
        content: SizedBox(
          width: 760,
          height: 440,
          child: rows.isEmpty
              ? Center(
                  child: Text(
                    _arabic
                        ? 'كل المستندات المرحّلة لها مندوب.'
                        : 'Every posted document has a rep.',
                  ),
                )
              : SingleChildScrollView(
                  child: DataTable(
                    columns: [
                      DataColumn(label: Text(_arabic ? 'المستند' : 'Document')),
                      DataColumn(label: Text(_arabic ? 'التاريخ' : 'Date')),
                      DataColumn(label: Text(_arabic ? 'العميل' : 'Customer')),
                      DataColumn(
                        label: Text(_arabic ? 'قبل الضريبة' : 'Before VAT'),
                        numeric: true,
                      ),
                      DataColumn(label: Text('')),
                    ],
                    rows: TableRowTint.rows(context, [
                      for (final row in rows)
                        DataRow(
                          cells: [
                            DataCell(Text(text(row, 'invoiceNumber'))),
                            DataCell(
                              Text(
                                _dateLabel(context, text(row, 'invoiceDate')),
                              ),
                            ),
                            DataCell(
                              Text(
                                _name(row, en: 'customerEn', ar: 'customerAr'),
                              ),
                            ),
                            DataCell(Text(moneyText(row['basis']))),
                            DataCell(
                              IconButton(
                                key: ValueKey(
                                  'commission-assign-${text(row, 'id')}',
                                ),
                                tooltip:
                                    text(row, 'documentType') == 'CREDIT_NOTE'
                                    ? (_arabic
                                          ? 'خصم من مندوب الفاتورة'
                                          : 'Take back from the invoice rep')
                                    : (_arabic
                                          ? 'ربط بمندوب'
                                          : 'Put under a rep'),
                                icon: const Icon(
                                  Icons.person_add_alt_outlined,
                                  size: 20,
                                ),
                                onPressed: () async {
                                  Navigator.of(dialogContext).pop();
                                  await _assign(row, reps);
                                },
                              ),
                            ),
                          ],
                        ),
                    ]),
                  ),
                ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(),
            child: Text(_arabic ? 'إغلاق' : 'Close'),
          ),
        ],
      ),
    );
  }

  Future<void> _showPayouts() async {
    List<Json> rows;
    try {
      rows = await ref.read(apiClientProvider).getList('/commissions/payouts');
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
      return;
    }
    if (!mounted) return;
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(_arabic ? 'سجل صرف العمولات' : 'Commission payouts'),
        content: SizedBox(
          width: 760,
          height: 420,
          child: rows.isEmpty
              ? Center(
                  child: Text(
                    _arabic
                        ? 'لم تُصرف عمولات بعد.'
                        : 'Nothing has been paid out yet.',
                  ),
                )
              : SingleChildScrollView(
                  child: DataTable(
                    columns: [
                      DataColumn(label: Text(_arabic ? 'المندوب' : 'Rep')),
                      DataColumn(label: Text(_arabic ? 'من' : 'From')),
                      DataColumn(label: Text(_arabic ? 'إلى' : 'To')),
                      DataColumn(
                        label: Text(_arabic ? 'المبلغ' : 'Amount'),
                        numeric: true,
                      ),
                      DataColumn(
                        label: Text(_arabic ? 'المستندات' : 'Documents'),
                        numeric: true,
                      ),
                      DataColumn(label: Text(_arabic ? 'ملاحظة' : 'Note')),
                    ],
                    rows: TableRowTint.rows(context, [
                      for (final r in rows)
                        DataRow(
                          cells: [
                            DataCell(Text(_name(r, en: 'repEn', ar: 'repAr'))),
                            DataCell(Text(text(r, 'from'))),
                            DataCell(Text(text(r, 'to'))),
                            DataCell(Text(moneyText(r['amount']))),
                            DataCell(Text('${r['entryCount']}')),
                            DataCell(Text(text(r, 'note'))),
                          ],
                        ),
                    ]),
                  ),
                ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(),
            child: Text(_arabic ? 'إغلاق' : 'Close'),
          ),
        ],
      ),
    );
  }

  Future<List<FieldOption>> _repOptions({bool activeOnly = true}) async {
    final reps = await ref.read(apiClientProvider).getList('/commissions/reps');
    return [
      for (final r in reps)
        if (!activeOnly || r['active'] != false)
          FieldOption(text(r, 'id'), _name(r)),
    ];
  }

  Future<void> _assign(Json row, List<FieldOption> reps) async {
    final isReturn = text(row, 'documentType') == 'CREDIT_NOTE';
    if (isReturn) {
      try {
        await ref
            .read(apiClientProvider)
            .post(
              '/commissions/assign',
              body: {'salesInvoiceId': text(row, 'id')},
            );
        if (!mounted) return;
        showMessage(
          context,
          _arabic ? 'تم خصم العمولة.' : 'The commission was taken back.',
        );
        _reloadCommission();
      } catch (error) {
        if (mounted) showMessage(context, error, error: true);
      }
      return;
    }
    if (reps.isEmpty) {
      if (mounted) {
        showMessage(
          context,
          _arabic
              ? 'أضف مندوبًا أولًا من «الإعدادات».'
              : 'Add a rep first, in Settings.',
          error: true,
        );
      }
      return;
    }
    final saved = await showFormSheet(
      context,
      title: _arabic
          ? 'ربط ${text(row, 'invoiceNumber')} بمندوب'
          : 'Put ${text(row, 'invoiceNumber')} under a rep',
      submitLabel: _arabic ? 'تأكيد' : 'Confirm',
      fields: [
        FieldSpec(
          'repId',
          _arabic ? 'المندوب' : 'Rep',
          kind: FieldKind.select,
          required: true,
          options: reps,
        ),
      ],
      onSubmit: (values) async {
        await ref
            .read(apiClientProvider)
            .post(
              '/commissions/assign',
              body: {
                'salesInvoiceId': text(row, 'id'),
                'repId': text(values, 'repId'),
              },
            );
      },
    );
    if (saved != null && mounted) {
      showMessage(
        context,
        _arabic ? 'تم تسجيل العمولة.' : 'The commission was recorded.',
      );
      _reloadCommission();
    }
  }

  Future<void> _payout(Json rep) async {
    List<Json> accounts;
    try {
      accounts = await ref
          .read(apiClientProvider)
          .getList('/accounting/chart-of-accounts');
    } catch (error) {
      if (mounted) showMessage(context, error, error: true);
      return;
    }
    if (!mounted) return;
    List<FieldOption> accountOptions(Set<String> types) => [
      for (final a in accounts)
        if (flag(a, 'isPostable') &&
            flag(a, 'isActive') &&
            types.contains(text(a, 'type')))
          FieldOption(
            text(a, 'id'),
            '${text(a, 'code')} — ${_arabic ? text(a, 'nameAr') : text(a, 'nameEn')}',
          ),
    ];
    final saved = await showFormSheet(
      context,
      title: _arabic ? 'صرف عمولة ${_name(rep)}' : 'Pay ${_name(rep)}',
      submitLabel: _arabic ? 'صرف' : 'Pay out',
      initial: {'from': _monthFirst(_month), 'to': _monthLast(_month)},
      fields: [
        FieldSpec(
          'from',
          _arabic ? 'من تاريخ' : 'From',
          kind: FieldKind.date,
          required: true,
        ),
        FieldSpec(
          'to',
          _arabic ? 'إلى تاريخ' : 'To',
          kind: FieldKind.date,
          required: true,
          helper: _arabic
              ? 'يُصرف المستحق في الفترة بعد خصم المرتجعات. المستحق في الشهر: ${moneyText(rep['due'])}. يُسجَّل قيد يومية تلقائيًا بتاريخ اليوم.'
              : 'Pays what is due in the period, net of returns. Due this month: ${moneyText(rep['due'])}. A journal entry is posted automatically, dated today.',
        ),
        FieldSpec(
          'expenseAccountId',
          _arabic
              ? 'حساب مصروف العمولات (مدين)'
              : 'Commission expense account (debit)',
          kind: FieldKind.select,
          required: true,
          options: accountOptions({'EXPENSE'}),
        ),
        FieldSpec(
          'fundingAccountId',
          _arabic
              ? 'حساب الصرف: صندوق أو بنك أو دائنون (دائن)'
              : 'Paid from: cash, bank or payable (credit)',
          kind: FieldKind.select,
          required: true,
          options: accountOptions({'ASSET', 'LIABILITY'}),
        ),
        FieldSpec('note', _arabic ? 'ملاحظة' : 'Note', maxLength: 240),
      ],
      onSubmit: (values) async {
        await ref
            .read(apiClientProvider)
            .post(
              '/commissions/payouts',
              body: {
                'repId': text(rep, 'repId'),
                'from': text(values, 'from'),
                'to': text(values, 'to'),
                'expenseAccountId': text(values, 'expenseAccountId'),
                'fundingAccountId': text(values, 'fundingAccountId'),
                if (text(values, 'note').trim().isNotEmpty)
                  'note': text(values, 'note').trim(),
              },
            );
      },
    );
    if (saved != null && mounted) {
      showMessage(
        context,
        _arabic ? 'تم تسجيل الصرف.' : 'The payout was recorded.',
      );
      _reloadCommission();
    }
  }
}
