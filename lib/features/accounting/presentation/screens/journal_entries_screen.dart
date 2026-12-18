import 'dart:convert';

import 'package:decimal/decimal.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../../operations/ops_auto_create.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/router/draft_exit_guard.dart';
import '../../../../core/error/failure.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/widgets/status_pill.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/utils/account_name.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/records_table.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../dashboard/presentation/providers/dashboard_providers.dart';
import '../../../common/presentation/providers/resource_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../providers/chart_of_accounts_providers.dart';
import '../providers/cost_center_providers.dart';
import '../../../data/presentation/widgets/list_export_actions.dart';
import '../../../../shared/widgets/load_more_bar.dart';
import '../../../data/presentation/widgets/document_export_actions.dart';

/// A date the way a reader says it: 5 يناير 2026, or 5 January 2026.
String _dateLabel(BuildContext context, String raw) {
  final parsed = DateTime.tryParse(raw);
  if (parsed == null) return raw;
  return DateFormat.yMMMMd(
    Localizations.localeOf(context).toLanguageTag(),
  ).format(parsed);
}

class JournalEntriesController extends JsonListController {
  @override
  bool get paged => true;

  @override
  String get resourcePath => '/accounting/journal-entries';
}

final journalEntriesProvider =
    AsyncNotifierProvider<JsonListController, List<Json>>(
      JournalEntriesController.new,
    );

/// Manual journal entries: things the documents do not cover — accruals,
/// corrections, opening balances.
///
/// An entry is created as a draft, checked for balance here and again on the
/// server, and only then posted. A posted entry is corrected by reversing it,
/// never by editing it.
class JournalEntriesScreen extends ConsumerStatefulWidget {
  const JournalEntriesScreen({super.key, this.navigationKey});
  final ValueKey<String>? navigationKey;

  @override
  ConsumerState<JournalEntriesScreen> createState() =>
      _JournalEntriesScreenState();
}

class _JournalEntriesScreenState extends ConsumerState<JournalEntriesScreen> {
  bool _busy = false;
  final _exitRelay = DraftExitRelay();
  late final DraftExitGuard _exitGuard;

  @override
  void initState() {
    super.initState();
    opsRunAutoCreate(this, _openEditor);
    _exitGuard = ref.read(draftExitGuardProvider);
    final key = widget.navigationKey;
    if (key != null) _exitGuard.register(key, _exitRelay.canLeave);
  }

  @override
  void dispose() {
    final key = widget.navigationKey;
    if (key != null) _exitGuard.unregister(key, _exitRelay.canLeave);
    super.dispose();
  }

  Future<void> _openEditor() async {
    await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => _JournalEditorScreen(exitRelay: _exitRelay),
      ),
    );
  }

  String _label(String ar, String en) =>
      Localizations.localeOf(context).languageCode == 'ar' ? ar : en;

  Future<void> _transition(Json row, String action) async {
    if (_busy) return;
    final l10n = context.l10n;
    final title = switch (action) {
      'post' => l10n.post,
      'reverse' => l10n.reverse,
      'submit' => _label('إرسال للاعتماد', 'Submit for approval'),
      'approve' => _label('اعتماد القيد', 'Approve entry'),
      _ => _label('إلغاء القيد', 'Cancel entry'),
    };
    final message = switch (action) {
      'post' => l10n.confirmPost,
      'reverse' => l10n.confirmReverse,
      'submit' => _label(
        'هل تريد إرسال القيد للاعتماد؟',
        'Submit this entry for approval?',
      ),
      'approve' => _label('هل تريد اعتماد هذا القيد؟', 'Approve this entry?'),
      _ => _label('هل تريد إلغاء هذا القيد؟', 'Cancel this entry?'),
    };
    final success = switch (action) {
      'post' => l10n.entryPosted,
      'reverse' => l10n.entryReversed,
      'submit' => _label(
        'أُرسل القيد للاعتماد',
        'Entry submitted for approval',
      ),
      'approve' => _label('تم اعتماد القيد', 'Entry approved'),
      _ => _label('تم إلغاء القيد', 'Entry cancelled'),
    };
    // Claim before opening the confirmation: repeated taps cannot queue
    // several transitions while the first dialog is still open.
    setState(() => _busy = true);
    try {
      final ok = await confirmAction(
        context,
        title: title,
        message: message,
        confirmLabel: title,
        destructive: action == 'reverse' || action == 'cancel',
      );
      if (!ok || !mounted) return;
      Object? body;
      if (action == 'reverse') {
        // The reversal is dated by the user: today by default, any earlier day back to the
        // entry date. A closed period at today's date is passed by choosing an open day.
        final now = DateTime.now();
        final today = DateTime(now.year, now.month, now.day);
        final entryDay = DateTime.tryParse(text(row, 'entryDate'));
        final first = entryDay == null || entryDay.isAfter(today)
            ? today
            : DateTime(entryDay.year, entryDay.month, entryDay.day);
        final picked = await showDatePicker(
          context: context,
          initialDate: today,
          firstDate: first,
          lastDate: today,
          helpText: _label('تاريخ قيد العكس', 'Reversal date'),
        );
        if (picked == null || !mounted) return;
        body = {'date': DateFormat('yyyy-MM-dd', 'en').format(picked)};
      }
      await _run(
        () => ref
            .read(apiClientProvider)
            .post('/accounting/journal-entries/${row['id']}/$action', body: body),
        success,
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _run(Future<void> Function() action, String success) async {
    setState(() => _busy = true);
    try {
      await action();
      await ref.read(journalEntriesProvider.notifier).reload();
      if (mounted) showMessage(context, success);
    } catch (error) {
      if (mounted) {
        // A response can fail after the ledger action has committed.
        ref.invalidate(journalEntriesProvider);
        showAppError(context, error);
      }
    } finally {
      if (mounted) {
        invalidateDashboardAndReports(ref);
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final async = ref.watch(journalEntriesProvider);
    final user = ref.watch(currentUserProvider);
    bool can(String permission) => user?.can(permission) ?? false;

    final shownRows = async.value?.length;
    final totalRows = ref.read(journalEntriesProvider.notifier).total;

    return ModuleScaffold(
      title: l10n.journalEntries,
      denseHeader: true,
      actions: const [ListExportActions(list: 'journal-entries')],
      trailing: Wrap(
        spacing: 8,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          IconButton(
            tooltip: l10n.refresh,
            onPressed: _busy || async.isLoading
                ? null
                : () => ref.read(journalEntriesProvider.notifier).reload(),
            icon: const Icon(Icons.refresh),
          ),
          // How many entries the table holds, in the header it belongs to
          // rather than on a line of its own.
          Text(
            totalRows == null
                ? _label(
                    'القيود: ${shownRows ?? '—'}',
                    'Entries: ${shownRows ?? '—'}',
                  )
                : _label(
                    'المعروض: ${shownRows ?? '—'} · الإجمالي: $totalRows',
                    'Shown: ${shownRows ?? '—'} · Total: $totalRows',
                  ),
            style: Theme.of(context).textTheme.labelMedium?.copyWith(
              color: Theme.of(context).colorScheme.onSurfaceVariant,
            ),
          ),
          if (can('accounting.journal.create'))
            FilledButton.icon(
              onPressed: _busy ? null : _openEditor,
              icon: const Icon(Icons.add),
              label: Text(l10n.newJournalEntry),
            ),
        ],
      ),
      body: AsyncStateView<List<Json>>(
        value: async,
        onRetry: () => ref.read(journalEntriesProvider.notifier).reload(),
        isEmpty: (rows) => rows.isEmpty,
        emptyMessage: _label(
          'لا توجد قيود يومية بعد. اضغط «قيد جديد» لتسجيل أول قيد.',
          'No journal entries yet. Choose "New journal entry" to record the first one.',
        ),
        data: (rows) => _withMore(
          rows,
          RecordsTable(
          rows: rows,
          columns: [
            ColumnSpec(
              l10n.entryNumber,
              value: (r) => text(r, 'entryNumber'),
              emphasise: true,
            ),
            ColumnSpec(
              l10n.invoiceDate,
              value: (r) => _dateLabel(context, text(r, 'entryDate')),
            ),
            ColumnSpec(l10n.description, value: (r) => text(r, 'description')),
            ColumnSpec(
              l10n.debit,
              numeric: true,
              value: (r) => formatAmount(asString(r['totalDebit'])),
            ),
            ColumnSpec(
              l10n.credit,
              numeric: true,
              value: (r) => formatAmount(asString(r['totalCredit'])),
            ),
            ColumnSpec(
              l10n.status,
              value: (r) => switch (text(r, 'status').toLowerCase()) {
                'draft' => l10n.draft,
                'posted' => l10n.posted,
                'reversed' => l10n.reversed,
                'pending_approval' => _label(
                  'بانتظار الاعتماد',
                  'Pending approval',
                ),
                'approved' => _label('معتمد', 'Approved'),
                'cancelled' => _label('ملغي', 'Cancelled'),
                _ => text(r, 'status'),
              },
              tone: (r) => toneForStatus(text(r, 'status')),
            ),
          ],
          actions: (row) {
            final status = text(row, 'status').toLowerCase();
            return [
              IconButton(
                tooltip: Localizations.localeOf(context).languageCode == 'ar'
                    ? 'طباعة وتنزيل المستند'
                    : 'Print and download document',
                icon: const Icon(Icons.print_outlined, size: 20),
                onPressed: () => showDialog<void>(
                  context: context,
                  builder: (dialogContext) => AlertDialog(
                    title: Text(
                      '${l10n.entryNumber}: ${text(row, 'entryNumber')}',
                    ),
                    content: DocumentExportActions(
                      kind: 'journal-entry',
                      id: text(row, 'id'),
                    ),
                    actions: [
                      TextButton(
                        onPressed: () => Navigator.of(dialogContext).pop(),
                        child: Text(l10n.close),
                      ),
                    ],
                  ),
                ),
              ),
              if ((status == 'draft' || status == 'approved') &&
                  can('accounting.journal.post'))
                IconButton(
                  tooltip: l10n.post,
                  icon: const Icon(Icons.check_circle_outline, size: 20),
                  onPressed: _busy ? null : () => _transition(row, 'post'),
                ),
              if (status == 'draft' && can('accounting.journal.create'))
                IconButton(
                  tooltip: _label('إرسال للاعتماد', 'Submit for approval'),
                  icon: const Icon(Icons.send_outlined, size: 20),
                  onPressed: _busy ? null : () => _transition(row, 'submit'),
                ),
              if (status == 'pending_approval' &&
                  can('accounting.journal.approve'))
                IconButton(
                  tooltip: _label('اعتماد القيد', 'Approve entry'),
                  icon: const Icon(Icons.verified_outlined, size: 20),
                  onPressed: _busy ? null : () => _transition(row, 'approve'),
                ),
              if (['draft', 'pending_approval', 'approved'].contains(status) &&
                  can('accounting.journal.create'))
                IconButton(
                  tooltip: _label('إلغاء القيد', 'Cancel entry'),
                  icon: const Icon(Icons.cancel_outlined, size: 20),
                  onPressed: _busy ? null : () => _transition(row, 'cancel'),
                ),
              if (status == 'posted' && can('accounting.journal.post'))
                IconButton(
                  tooltip: l10n.reverse,
                  icon: const Icon(Icons.undo_outlined, size: 20),
                  onPressed: _busy ? null : () => _transition(row, 'reverse'),
                ),
            ];
          },
        ),
        ),
      ),
    );
  }

  /// The table, with the "show more" line under it when the server holds more entries.
  Widget _withMore(List<Json> rows, Widget table) {
    final notifier = ref.read(journalEntriesProvider.notifier);
    if (!notifier.hasMore) return table;
    return Column(
      children: [
        Expanded(child: table),
        LoadMoreBar(
          shown: rows.length,
          total: notifier.total,
          arabic: Localizations.localeOf(context).languageCode == 'ar',
          onLoadMore: notifier.loadMore,
        ),
      ],
    );
  }
}

class _AllocationDraft {
  _AllocationDraft({this.costCenterId, String amount = ''})
    : amount = TextEditingController(text: amount);

  String? costCenterId;
  final TextEditingController amount;

  void dispose() => amount.dispose();
}

class _EntryLineDraft {
  _EntryLineDraft()
    : accountId = null,
      costCenterId = null,
      debit = TextEditingController(),
      credit = TextEditingController(),
      description = TextEditingController();

  String? accountId;

  /// Why a field of this line was refused, by `accountId` / `debit` / `credit`.
  final Map<String, String> errors = {};
  final GlobalKey anchor = GlobalKey();

  /// The centre this line belongs to, when the cost is somebody's. Optional:
  /// a balance-sheet line usually has no owner. Ignored while [allocations] is
  /// non-empty: a line is either one centre or a controlled split, never both.
  String? costCenterId;
  final TextEditingController debit;
  final TextEditingController credit;
  final TextEditingController description;

  /// A split of this line across several centres. The server checks that the
  /// parts add up to the line amount exactly; the screen shows the same check
  /// before saving so nobody has to guess why it was refused.
  final List<_AllocationDraft> allocations = [];

  void dispose() {
    debit.dispose();
    credit.dispose();
    description.dispose();
    for (final allocation in allocations) {
      allocation.dispose();
    }
  }
}

class _JournalEditorScreen extends ConsumerStatefulWidget {
  const _JournalEditorScreen({required this.exitRelay});
  final DraftExitRelay exitRelay;

  @override
  ConsumerState<_JournalEditorScreen> createState() =>
      _JournalEditorScreenState();
}

class _JournalEditorScreenState extends ConsumerState<_JournalEditorScreen> {
  final _lines = <_EntryLineDraft>[_EntryLineDraft(), _EntryLineDraft()];
  final _description = TextEditingController();
  late String _entryDate;
  late String _initialSnapshot;
  bool _saving = false, _saved = false, _confirmingExit = false;

  String _snapshot() => jsonEncode({
    'date': _entryDate,
    'description': _description.text,
    'lines': [
      for (final line in _lines)
        {
          'account': line.accountId,
          'center': line.costCenterId,
          'debit': line.debit.text,
          'credit': line.credit.text,
          'description': line.description.text,
          'allocations': [
            for (final allocation in line.allocations)
              [allocation.costCenterId, allocation.amount.text],
          ],
        },
    ],
  });

  Future<bool> _canLeave() async {
    if (_saved) return true;
    if (_saving || _confirmingExit) return false;
    if (_snapshot() == _initialSnapshot) return true;
    _confirmingExit = true;
    try {
      final ar = Localizations.localeOf(context).languageCode == 'ar';
      return await confirmAction(
        context,
        title: ar ? 'تغييرات غير محفوظة' : 'Unsaved changes',
        message: ar
            ? 'الخروج دون حفظ القيد؟'
            : 'Leave without saving the journal entry?',
        confirmLabel: ar ? 'خروج' : 'Discard',
        destructive: true,
      );
    } finally {
      _confirmingExit = false;
    }
  }

  Future<void> _close() async {
    if (await _canLeave() && mounted) Navigator.of(context).pop(false);
  }

  @override
  void initState() {
    super.initState();
    final now = DateTime.now();
    _entryDate =
        '${now.year.toString().padLeft(4, '0')}-'
        '${now.month.toString().padLeft(2, '0')}-'
        '${now.day.toString().padLeft(2, '0')}';
    _initialSnapshot = _snapshot();
    widget.exitRelay.attach(_canLeave);
  }

  @override
  void dispose() {
    widget.exitRelay.detach(_canLeave);
    _description.dispose();
    for (final line in _lines) {
      line.dispose();
    }
    super.dispose();
  }

  Decimal get _totalDebit => _lines.fold(
    Decimal.zero,
    (sum, l) => sum + (Decimal.tryParse(l.debit.text.trim()) ?? Decimal.zero),
  );

  Decimal get _totalCredit => _lines.fold(
    Decimal.zero,
    (sum, l) => sum + (Decimal.tryParse(l.credit.text.trim()) ?? Decimal.zero),
  );

  bool get _balanced =>
      _totalDebit == _totalCredit && _totalDebit > Decimal.zero;

  Future<void> _save() async {
    final l10n = context.l10n;
    if (!_balanced) {
      showMessage(context, l10n.entryUnbalanced, error: true);
      return;
    }
    setState(() {
      for (final draft in _lines) {
        draft.errors.clear();
      }
    });
    final lines = <Json>[];
    final included = <_EntryLineDraft>[];
    for (final line in _lines) {
      final debit = line.debit.text.trim();
      final credit = line.credit.text.trim();
      if (line.accountId == null) {
        // An amount with no account used to be dropped without a word.
        final hasAmount = (debit.isNotEmpty && debit != '0') ||
            (credit.isNotEmpty && credit != '0');
        if (hasAmount) {
          _flag(line, 'accountId', l10n.accountRequired);
          return;
        }
        continue;
      }
      if (debit.isEmpty && credit.isEmpty) continue;
      included.add(line);
      final lineAmount = Decimal.tryParse(
        debit.isNotEmpty && debit != '0' ? debit : credit,
      );
      if (line.allocations.isNotEmpty) {
        var allocated = Decimal.zero;
        final seen = <String>{};
        final allocations = <Json>[];
        for (final allocation in line.allocations) {
          final centre = allocation.costCenterId;
          final value = Decimal.tryParse(allocation.amount.text.trim());
          if (centre == null || value == null || value <= Decimal.zero) {
            showMessage(context, l10n.allocationMustReconcile, error: true);
            return;
          }
          if (!seen.add(centre)) {
            showMessage(context, l10n.duplicateCostCenter, error: true);
            return;
          }
          allocated += value;
          allocations.add({
            'costCenterId': centre,
            'amount': allocation.amount.text.trim(),
          });
        }
        if (lineAmount == null || allocated != lineAmount) {
          showMessage(context, l10n.allocationMustReconcile, error: true);
          return;
        }
        lines.add({
          'accountId': line.accountId,
          if (debit.isNotEmpty && debit != '0') 'debit': debit,
          if (credit.isNotEmpty && credit != '0') 'credit': credit,
          if (line.description.text.trim().isNotEmpty)
            'description': line.description.text.trim(),
          'allocations': allocations,
        });
        continue;
      }
      lines.add({
        'accountId': line.accountId,
        if (debit.isNotEmpty && debit != '0') 'debit': debit,
        if (credit.isNotEmpty && credit != '0') 'credit': credit,
        if (line.description.text.trim().isNotEmpty)
          'description': line.description.text.trim(),
        if (line.costCenterId != null) 'costCenterId': line.costCenterId,
      });
    }
    if (lines.length < 2) {
      showMessage(context, l10n.entryNeedsTwoLines, error: true);
      return;
    }

    setState(() => _saving = true);
    try {
      await ref
          .read(apiClientProvider)
          .post(
            '/accounting/journal-entries',
            body: {
              'entryDate': _entryDate,
              if (_description.text.trim().isNotEmpty)
                'description': _description.text.trim(),
              'lines': lines,
            },
          );
      await ref.read(journalEntriesProvider.notifier).reload();
      if (mounted) {
        _saved = true;
        Navigator.of(context).pop(true);
        showMessage(context, l10n.createdSuccessfully);
      }
    } catch (error) {
      if (mounted) {
        ref.invalidate(journalEntriesProvider);
        _showServerError(error, included);
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  void _flag(_EntryLineDraft line, String field, String reason) {
    setState(() => line.errors[field] = reason);
    showMessage(context, reason, error: true);
    _scrollTo(line);
  }

  void _scrollTo(_EntryLineDraft line) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final target = line.anchor.currentContext;
      if (target != null && target.mounted) Scrollable.ensureVisible(target);
    });
  }

  /// Puts the server's per-field reasons beside the line fields they name;
  /// anything it cannot place goes to the dialog, so nothing is lost.
  void _showServerError(Object error, List<_EntryLineDraft> included) {
    if (error is! ApiFailure || error.fieldErrors.isEmpty) {
      showAppError(context, error);
      return;
    }
    final pattern = RegExp(r'^lines\.(\d+)\.(accountId|debit|credit)$');
    final rest = <String, String>{};
    _EntryLineDraft? first;
    setState(() {
      for (final entry in error.fieldErrors.entries) {
        final match = pattern.firstMatch(entry.key);
        final index = match == null ? -1 : int.parse(match.group(1)!);
        if (index >= 0 && index < included.length) {
          included[index].errors[match!.group(2)!] = entry.value;
          first ??= included[index];
        } else {
          rest[entry.key] = entry.value;
        }
      }
    });
    if (first != null) _scrollTo(first!);
    if (rest.isNotEmpty) {
      showAppError(
        context,
        ApiFailure(
          error.message,
          statusCode: error.statusCode,
          fieldErrors: rest,
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final accounts = ref.watch(chartOfAccountsProvider);
    final postable = (accounts.value ?? const [])
        .where((account) => account.isPostable && account.isActive)
        .toList(growable: false);
    final costCenters =
        ref.watch(activeCostCentersProvider).value ?? const <Json>[];
    final language = Localizations.localeOf(context).languageCode;

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _close();
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(l10n.newJournalEntry),
          actions: [
            Padding(
              padding: const EdgeInsetsDirectional.only(end: 16),
              child: FilledButton.icon(
                onPressed: _saving || !_balanced ? null : _save,
                icon: const Icon(Icons.save_outlined),
                label: Text(l10n.save),
              ),
            ),
          ],
        ),
        body: IgnorePointer(
          ignoring: _saving,
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Row(
                    children: [
                      Expanded(
                        child: InkWell(
                          onTap: () async {
                            final now = DateTime.now();
                            final picked = await showDatePicker(
                              context: context,
                              initialDate: DateTime.tryParse(_entryDate) ?? now,
                              firstDate: DateTime(now.year - 5),
                              lastDate: DateTime(now.year + 5),
                            );
                            if (picked == null) return;
                            setState(() {
                              _entryDate =
                                  '${picked.year.toString().padLeft(4, '0')}-'
                                  '${picked.month.toString().padLeft(2, '0')}-'
                                  '${picked.day.toString().padLeft(2, '0')}';
                            });
                          },
                          child: InputDecorator(
                            decoration: InputDecoration(
                              labelText: l10n.invoiceDate,
                              border: const OutlineInputBorder(),
                              suffixIcon: const Icon(
                                Icons.calendar_today_outlined,
                              ),
                            ),
                            child: Text(_entryDate),
                          ),
                        ),
                      ),
                      const SizedBox(width: 16),
                      Expanded(
                        flex: 2,
                        child: TextField(
                          controller: _description,
                          decoration: InputDecoration(
                            labelText: l10n.description,
                            border: const OutlineInputBorder(),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 16),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(8),
                  child: Column(
                    children: [
                      for (var index = 0; index < _lines.length; index++)
                        Padding(
                          key: ValueKey(_lines[index]),
                          padding: const EdgeInsets.symmetric(vertical: 6),
                          child: Column(
                            key: _lines[index].anchor,
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              Row(
                                children: [
                                  Expanded(
                                    flex: 4,
                                    child: DropdownButtonFormField<String>(
                                      initialValue: _lines[index].accountId,
                                      isExpanded: true,
                                      decoration: InputDecoration(
                                        labelText: l10n.account,
                                        errorText:
                                            _lines[index].errors['accountId'],
                                        isDense: true,
                                        border: const OutlineInputBorder(),
                                      ),
                                      items: [
                                        if (_lines[index].accountId != null &&
                                            !postable.any(
                                              (account) =>
                                                  account.id ==
                                                  _lines[index].accountId,
                                            ))
                                          DropdownMenuItem(
                                            value: _lines[index].accountId,
                                            enabled: false,
                                            child: Text(
                                              language == 'ar'
                                                  ? 'الحساب المحدد غير متاح'
                                                  : 'Selected account unavailable',
                                            ),
                                          ),
                                        for (final account in postable)
                                          DropdownMenuItem(
                                            value: account.id,
                                            child: Text(
                                              accountLabel(
                                                account,
                                                Localizations.localeOf(context)
                                                    .languageCode,
                                              ),
                                              overflow: TextOverflow.ellipsis,
                                            ),
                                          ),
                                      ],
                                      onChanged: (value) => setState(
                                        () {
                                          _lines[index].errors.remove('accountId');
                                          _lines[index].accountId = value;
                                        },
                                      ),
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  // Offered only when the company actually keeps cost
                                  // centres; a company that does not use the dimension
                                  // sees the form it always saw.
                                  if (costCenters.isNotEmpty) ...[
                                    if (_lines[index].allocations.isNotEmpty)
                                      Expanded(
                                        flex: 3,
                                        child: InputDecorator(
                                          decoration: InputDecoration(
                                            labelText: l10n.costCenter,
                                            isDense: true,
                                            border: const OutlineInputBorder(),
                                          ),
                                          child: Text(
                                            '${l10n.splitAcrossCenters} '
                                            '(${_lines[index].allocations.length})',
                                            overflow: TextOverflow.ellipsis,
                                          ),
                                        ),
                                      )
                                    else
                                      Expanded(
                                        flex: 3,
                                        child: DropdownButtonFormField<String>(
                                          initialValue:
                                              _lines[index].costCenterId,
                                          isExpanded: true,
                                          decoration: InputDecoration(
                                            labelText: l10n.costCenter,
                                            isDense: true,
                                            border: const OutlineInputBorder(),
                                          ),
                                          items: [
                                            DropdownMenuItem(
                                              value: '',
                                              child: Text(
                                                l10n.noAllocation,
                                                overflow: TextOverflow.ellipsis,
                                              ),
                                            ),
                                            for (final center in costCenters)
                                              DropdownMenuItem(
                                                value: text(center, 'id'),
                                                child: Text(
                                                  costCenterLabel(
                                                    center,
                                                    language,
                                                  ),
                                                  overflow:
                                                      TextOverflow.ellipsis,
                                                ),
                                              ),
                                          ],
                                          onChanged: (value) => setState(
                                            () => _lines[index].costCenterId =
                                                value == null || value.isEmpty
                                                ? null
                                                : value,
                                          ),
                                        ),
                                      ),
                                    const SizedBox(width: 4),
                                    IconButton(
                                      tooltip: l10n.splitAcrossCenters,
                                      visualDensity: VisualDensity.compact,
                                      icon: Icon(
                                        _lines[index].allocations.isEmpty
                                            ? Icons.call_split
                                            : Icons.merge_type,
                                        size: 18,
                                      ),
                                      onPressed: () => setState(() {
                                        final line = _lines[index];
                                        if (line.allocations.isNotEmpty) {
                                          for (final allocation
                                              in line.allocations) {
                                            allocation.dispose();
                                          }
                                          line.allocations.clear();
                                          return;
                                        }
                                        final amount =
                                            line.debit.text.trim().isNotEmpty
                                            ? line.debit.text.trim()
                                            : line.credit.text.trim();
                                        line.allocations.add(
                                          _AllocationDraft(
                                            costCenterId: line.costCenterId,
                                            amount: amount,
                                          ),
                                        );
                                      }),
                                    ),
                                    const SizedBox(width: 4),
                                  ],
                                  Expanded(
                                    flex: 2,
                                    child: TextField(
                                      controller: _lines[index].debit,
                                      keyboardType:
                                          const TextInputType.numberWithOptions(
                                            decimal: true,
                                          ),
                                      decoration: InputDecoration(
                                        labelText: l10n.debit,
                                        errorText: _lines[index].errors['debit'],
                                        isDense: true,
                                        border: const OutlineInputBorder(),
                                      ),
                                      onChanged: (_) => setState(() {
                                        _lines[index].errors.remove('debit');
                                      }),
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  Expanded(
                                    flex: 2,
                                    child: TextField(
                                      controller: _lines[index].credit,
                                      keyboardType:
                                          const TextInputType.numberWithOptions(
                                            decimal: true,
                                          ),
                                      decoration: InputDecoration(
                                        labelText: l10n.credit,
                                        errorText: _lines[index].errors['credit'],
                                        isDense: true,
                                        border: const OutlineInputBorder(),
                                      ),
                                      onChanged: (_) => setState(() {
                                        _lines[index].errors.remove('credit');
                                      }),
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  Expanded(
                                    flex: 3,
                                    child: TextField(
                                      controller: _lines[index].description,
                                      decoration: InputDecoration(
                                        labelText: l10n.lineDescription,
                                        isDense: true,
                                        border: const OutlineInputBorder(),
                                      ),
                                    ),
                                  ),
                                  IconButton(
                                    icon: const Icon(Icons.delete_outline),
                                    onPressed: _lines.length <= 2
                                        ? null
                                        : () => setState(
                                            () => _lines
                                                .removeAt(index)
                                                .dispose(),
                                          ),
                                  ),
                                ],
                              ),
                              if (_lines[index].allocations.isNotEmpty)
                                _allocationEditor(index, costCenters, language),
                            ],
                          ),
                        ),
                      const SizedBox(height: 8),
                      Align(
                        alignment: AlignmentDirectional.centerStart,
                        child: TextButton.icon(
                          onPressed: () =>
                              setState(() => _lines.add(_EntryLineDraft())),
                          icon: const Icon(Icons.add),
                          label: Text(l10n.addLine),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 16),
              Card(
                color: _balanced
                    ? Theme.of(context).colorScheme.surfaceContainerHighest
                    : Theme.of(context).colorScheme.errorContainer,
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Row(
                    children: [
                      Icon(
                        _balanced
                            ? Icons.verified_outlined
                            : Icons.error_outline,
                      ),
                      const SizedBox(width: 8),
                      Text(_balanced ? l10n.balanced : l10n.entryUnbalanced),
                      const Spacer(),
                      Text(
                        '${l10n.debit}: ${formatAmount(_totalDebit.toString())}',
                      ),
                      const SizedBox(width: 20),
                      Text(
                        '${l10n.credit}: ${formatAmount(_totalCredit.toString())}',
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  /// The controlled split of one line: amounts per centre, the total, and what
  /// is still unallocated. Duplicate centres and an inexact total are refused
  /// here and again by the server.
  Widget _allocationEditor(int index, List<Json> costCenters, String language) {
    final l10n = context.l10n;
    final line = _lines[index];
    final lineAmount =
        Decimal.tryParse(
          line.debit.text.trim().isNotEmpty
              ? line.debit.text.trim()
              : line.credit.text.trim(),
        ) ??
        Decimal.zero;
    final allocated = line.allocations.fold(
      Decimal.zero,
      (sum, allocation) =>
          sum +
          (Decimal.tryParse(allocation.amount.text.trim()) ?? Decimal.zero),
    );
    final remaining = lineAmount - allocated;
    return Padding(
      padding: const EdgeInsetsDirectional.only(start: 24, top: 4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (var position = 0; position < line.allocations.length; position++)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Row(
                children: [
                  Expanded(
                    flex: 3,
                    child: DropdownButtonFormField<String>(
                      key: ValueKey('allocation-$index-$position'),
                      initialValue: _allocationChoice(
                        costCenters,
                        line.allocations[position].costCenterId,
                      ),
                      isExpanded: true,
                      decoration: InputDecoration(
                        labelText: l10n.costCenter,
                        isDense: true,
                        border: const OutlineInputBorder(),
                      ),
                      items: [
                        for (final center in costCenters)
                          DropdownMenuItem(
                            value: text(center, 'id'),
                            child: Text(
                              costCenterLabel(center, language),
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                      ],
                      onChanged: (value) => setState(
                        () => line.allocations[position].costCenterId = value,
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  SizedBox(
                    width: 160,
                    child: TextField(
                      controller: line.allocations[position].amount,
                      keyboardType: const TextInputType.numberWithOptions(
                        decimal: true,
                      ),
                      decoration: InputDecoration(
                        labelText: l10n.amount,
                        isDense: true,
                        border: const OutlineInputBorder(),
                      ),
                      onChanged: (_) => setState(() {}),
                    ),
                  ),
                  IconButton(
                    tooltip: l10n.remove,
                    icon: const Icon(Icons.delete_outline, size: 18),
                    onPressed: line.allocations.length == 1
                        ? null
                        : () => setState(
                            () => line.allocations.removeAt(position).dispose(),
                          ),
                  ),
                ],
              ),
            ),
          Row(
            children: [
              TextButton.icon(
                onPressed: () =>
                    setState(() => line.allocations.add(_AllocationDraft())),
                icon: const Icon(Icons.add, size: 18),
                label: Text(l10n.addAllocation),
              ),
              const SizedBox(width: 16),
              Text(
                '${l10n.allocationTotal}: ${formatAmount(allocated.toString())}'
                '  ·  ${l10n.remainingToAllocate}: '
                '${formatAmount(remaining.toString())}',
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const Spacer(),
              if (remaining != Decimal.zero)
                Text(
                  l10n.allocationMustReconcile,
                  style: TextStyle(
                    color: Theme.of(context).colorScheme.error,
                    fontSize: 12,
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }

  String? _allocationChoice(List<Json> centres, String? id) {
    if (id == null || id.isEmpty) return null;
    return centres.any((center) => text(center, 'id') == id) ? id : null;
  }
}
