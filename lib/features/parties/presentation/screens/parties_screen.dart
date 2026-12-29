import 'dart:async';

import 'package:flutter/material.dart';

import '../../../../l10n/generated/app_localizations.dart';

import '../../../operations/ops_auto_create.dart';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../../app/router/draft_exit_guard.dart';
import '../../../../app/theme/design_tokens.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../core/error/failure.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/form_sheet.dart';
import '../../../../shared/widgets/load_more_bar.dart';
import '../../../../shared/widgets/records_table.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/providers/resource_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../../../data/presentation/widgets/list_export_actions.dart';
import '../../../data/presentation/widgets/master_data_backup_actions.dart';
import '../../presentation/widgets/party_statement_dialog.dart';
import '../customer_terms.dart';
import '../providers/customer_classification_provider.dart';
import '../providers/party_providers.dart';
import '../../../../core/text/search_text.dart';

/// Which of the two party lists a screen is showing.
enum PartyKind { customer, supplier }

/// Customers and suppliers, which differ only in the label and in whether a
/// credit limit applies.
class PartiesScreen extends ConsumerStatefulWidget {
  const PartiesScreen({super.key, required this.kind, this.navigationKey});

  final PartyKind kind;
  final ValueKey<String>? navigationKey;

  @override
  ConsumerState<PartiesScreen> createState() => _PartiesScreenState();
}

class _PartiesScreenState extends ConsumerState<PartiesScreen> {
  String _query = '';
  /// Which classification the customer list is narrowed to; null is all of
  /// them. Only customers have one.
  String? _classFilter;
  /// Whether the classification report has been asked for yet. It is a report
  /// read of its own, so it is asked for after the list has painted: opening
  /// the customer list never waits for it.
  bool _classificationRequested = false;
  Timer? _searchTimer;
  bool _busy = false;

  /// Which columns this person chose to see on this list. Null until the
  /// stored choice has been read, so the first paint does not flash a wrong
  /// set of columns.
  Set<String>? _visibleColumns;

  /// Every column the list can show, in the order it draws them. The first
  /// five are what the screen opens with: the code, the Arabic name, the two
  /// sides and the balance - the financial position of the partner, which is
  /// what this screen is opened to read.
  static const _columnOrder = <String>[
    'code',
    'nameAr',
    'debit',
    'credit',
    'balance',
    'nameEn',
    'phone',
    'creditLimit',
    'classification',
    'daysOverdue',
    'status',
  ];

  static const _defaultColumns = <String>{
    'code',
    'nameAr',
    'debit',
    'credit',
    'balance',
  };
  final _exitRelay = DraftExitRelay();
  late final DraftExitGuard _exitGuard;

  @override
  void initState() {
    super.initState();
    opsRunAutoCreate(this, _save);
    _loadColumns();
    // After the first paint, not before it: the card and the picker appear a
    // moment later instead of holding up the list the screen exists for.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final allowed = _isCustomer &&
          (ref.read(currentUserProvider)?.can('reports.customer-balances.read') ?? false);
      if (allowed) setState(() => _classificationRequested = true);
    });
    _exitGuard = ref.read(draftExitGuardProvider);
    final key = widget.navigationKey;
    if (key != null) _exitGuard.register(key, _exitRelay.canLeave);
  }

  @override
  void dispose() {
    _searchTimer?.cancel();
    final key = widget.navigationKey;
    if (key != null) _exitGuard.unregister(key, _exitRelay.canLeave);
    super.dispose();
  }

  bool get _isCustomer => widget.kind == PartyKind.customer;

  bool get _canCreate =>
      ref.watch(currentUserProvider)?.can(_isCustomer ? 'parties.customers.create' : 'parties.suppliers.create') ?? false;
  bool get _canUpdate =>
      ref.watch(currentUserProvider)?.can(_isCustomer ? 'parties.customers.update' : 'parties.suppliers.update') ?? false;

  String get _path => _isCustomer ? '/parties/customers' : '/parties/suppliers';

  AsyncNotifierProvider<JsonListController, List<Json>> get _provider =>
      _isCustomer ? customersListProvider : suppliersListProvider;

  Future<void> _save({Json? existing}) async {
    final l10n = context.l10n;
    final isEdit = existing != null;
    final isArabic = Localizations.localeOf(context).languageCode == 'ar';
    // A new customer starts with the payment-term method the company chose
    // last. If that cannot be read, the plain default is used.
    String? lastMethod;
    if (_isCustomer && !isEdit) {
      try {
        final defaults = await ref.read(apiClientProvider).get('$_path/term-defaults');
        lastMethod = defaults['paymentTermMethod']?.toString();
      } catch (_) {
        lastMethod = null;
      }
      if (!mounted) return;
    }
    // The rep a customer buys through, so their invoices earn the commission
    // without anyone assigning them. Hidden when the user cannot see reps.
    List<FieldOption> repOptions = const [];
    if (_isCustomer) {
      try {
        final reps = await ref.read(apiClientProvider).getList('/commissions/reps');
        repOptions = [
          for (final r in reps)
            if (r['active'] != false)
              FieldOption(
                text(r, 'id'),
                isArabic
                    ? text(r, 'nameAr', fallback: text(r, 'nameEn'))
                    : text(r, 'nameEn', fallback: text(r, 'nameAr')),
              ),
        ];
      } catch (_) {
        repOptions = const [];
      }
      if (!mounted) return;
    }
    final fields = <FieldSpec>[
      // The code opens the record, so it belongs under the same heading as the
      // names rather than standing above every heading on its own.
      if (!isEdit)
        FieldSpec('code', l10n.accountCode, maxLength: 30, required: true, section: isArabic ? 'البيانات الأساسية' : 'Basic details'),
      FieldSpec('nameEn', isArabic ? 'الاسم (إنجليزي)' : 'Name (English)', maxLength: 200, section: isEdit ? isArabic ? 'البيانات الأساسية' : 'Basic details' : null),
      FieldSpec('nameAr', 'الاسم (عربي)', maxLength: 200),
      // The description describes the party itself, so it sits with the names
      // instead of below the credit terms, where it read as a term of trade.
      FieldSpec(
        'notes',
        l10n.description,
        nullWhenEmpty: isEdit,
        maxLength: 1000,
        kind: FieldKind.multiline,
        maxLines: 2,
      ),
      FieldSpec('phone', l10n.phone, nullWhenEmpty: isEdit, maxLength: 40, section: isArabic ? 'بيانات الاتصال' : 'Contact'),
      FieldSpec(
        'email',
        l10n.email,
        nullWhenEmpty: isEdit,
        maxLength: 200,
        email: true,
      ),
      FieldSpec(
        'taxNumber',
        l10n.taxNumber,
        nullWhenEmpty: isEdit,
        maxLength: 60,
       section: isArabic ? 'البيانات الضريبية والعنوان' : 'Tax and address'),
      FieldSpec(
        'address',
        l10n.address,
        nullWhenEmpty: isEdit,
        maxLength: 500,
        kind: FieldKind.multiline,
        maxLines: 2,
      ),
      if (_isCustomer)
        FieldSpec(
          'creditLimit',
          l10n.creditLimit,
          kind: FieldKind.decimal,
          helper: l10n.creditLimitNote,
          // Everything from here down is how this customer is allowed to owe:
          // the limit, the rep who earns on the invoices, and the terms that
          // decide when the money is due. They had no heading of their own and
          // fell under «tax and address».
          // A supplier owes nothing to be collected: the same field is a
          // credit line we hold with them, so the heading drops "collection".
          section: _isCustomer
              ? (isArabic ? 'الائتمان والتحصيل' : 'Credit and collection')
              : (isArabic ? 'الائتمان' : 'Credit'),
        ),
      if (_isCustomer && repOptions.isNotEmpty)
        FieldSpec(
          'salesRepId',
          isArabic ? 'المندوب' : 'Sales rep',
          kind: FieldKind.select,
          options: [
            FieldOption('none', isArabic ? 'بدون مندوب' : 'No rep'),
            ...repOptions,
          ],
          helper: isArabic
              ? 'فواتير هذا العميل تُسجَّل عمولتها للمندوب تلقائيًا.'
              : "This customer's invoices earn the rep's commission automatically.",
        ),
      if (_isCustomer) ...customerTermFields(isArabic: isArabic),
    ];

    final values = await showFormSheet(
      context,
      exitRelay: _exitRelay,
      title: isEdit
          ? (_isCustomer ? l10n.editCustomer : l10n.editSupplier)
          : (_isCustomer ? l10n.newCustomer : l10n.newSupplier),
      fields: fields,
      initial: _isCustomer
          ? {
              ...?existing,
              ...termInitialFrom(existing, defaultMethod: lastMethod),
              'salesRepId': existing?['salesRepId'] ?? 'none',
            }
          : existing,
      onSubmit: (rawDraft) async {
        final draft = _isCustomer ? termDraftToBody(rawDraft, isArabic: isArabic) : rawDraft;
        if (_isCustomer && draft.containsKey('salesRepId')) {
          draft['salesRepId'] = draft['salesRepId'] == 'none' ? null : draft['salesRepId'];
        }
        final client = ref.read(apiClientProvider);
        try {
          if (isEdit) {
            await client.patch('$_path/${existing['id']}', body: draft);
          } else {
            await client.post(_path, body: draft);
          }
        } catch (error) {
          // The server may have committed before a transport failure. Re-read
          // the lists, while keeping the draft open for the user to inspect.
          if (mounted) {
            ref.invalidate(_provider);
            ref.invalidate(customersProvider);
            ref.invalidate(suppliersProvider);
          }
          throw UncertainFormSubmission(error);
        }
      },
    );
    if (values == null || !mounted) return;

    setState(() => _busy = true);
    try {
      await ref.read(_provider.notifier).reload();
      // The invoice and voucher pickers read these cached lists. Without
      // this a customer created here is missing from the invoice form until
      // the program is restarted - the bug that made new parties look
      // invisible.
      ref.invalidate(customersProvider);
      ref.invalidate(suppliersProvider);
      if (mounted) showMessage(context, l10n.createdSuccessfully);
    } on Failure catch (e) {
      if (mounted) showMessage(context, e, error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _toggleActive(Json row) async {
    final l10n = context.l10n;
    final isActive = flag(row, 'isActive', fallback: true);
    if (isActive) {
      final ok = await confirmAction(
        context,
        title: l10n.deactivate,
        message: l10n.confirmDeactivateParty,
        confirmLabel: l10n.deactivate,
        destructive: true,
      );
      if (!ok || !mounted) return;
    }
    setState(() => _busy = true);
    try {
      final client = ref.read(apiClientProvider);
      if (isActive) {
        await client.post('$_path/${row['id']}/deactivate');
      } else {
        await client.patch('$_path/${row['id']}', body: {'isActive': true});
      }
      await ref.read(_provider.notifier).reload();
      // The invoice and voucher pickers read these cached lists. Without
      // this a customer created here is missing from the invoice form until
      // the program is restarted - the bug that made new parties look
      // invisible.
      ref.invalidate(customersProvider);
      ref.invalidate(suppliersProvider);
      if (mounted) showMessage(context, l10n.partyStatusUpdated);
    } catch (error) {
      if (mounted) {
        // A timeout or unexpected error may follow a committed status change.
        ref.invalidate(_provider);
        ref.invalidate(customersProvider);
        ref.invalidate(suppliersProvider);
        await showAppError(context, error);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final async = ref.watch(_provider);
    final title = _isCustomer ? l10n.customers : l10n.suppliers;
    final isArabic = Localizations.localeOf(context).languageCode == 'ar';
    // The classification is a report permission, so it appears only for a
    // person the server would answer: no data means no filter and no column.
    // Asking for it without the grant would leave a refused read retrying
    // behind a screen that shows nothing either way.
    final mayReadClassification = _isCustomer &&
        (ref.watch(currentUserProvider)?.can('reports.customer-balances.read') ?? false);
    final classification = mayReadClassification && _classificationRequested
        ? ref.watch(customerClassificationProvider).asData?.value
        : null;
    // The two sides and the balance beside every name, in one read for the
    // whole list. A company with a thousand customers must not cost a thousand
    // queries, and a partner the server did not send has no movement at all.
    final balances = ref
        .watch(partyBalancesProvider(_isCustomer ? 'customer' : 'supplier'))
        .asData
        ?.value;

    return ModuleScaffold(
      title: title,
      // The controls keep one order across the lists: search, sort, export,
      // new, more. The export sat in the header's far corner here and beside
      // the new button on the items list, so the same three controls landed in
      // different places on two screens of the same program.
      actions: const [],
      trailing: Wrap(
        spacing: 12,
        runSpacing: 8,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          OutlinedButton.icon(
            key: const ValueKey('parties-columns'),
            onPressed: _busy ? null : _pickColumns,
            icon: const Icon(Icons.view_column_outlined, size: 18),
            label: Text(isArabic ? 'الأعمدة' : 'Columns'),
          ),
          SearchField(
            hint: l10n.searchParties,
            onChanged: (value) {
              final typed = value.trim();
              setState(() => _query = typed);
              // The server answers the search, so a company with a thousand
              // customers is not downloaded in full before the first row shows.
              _searchTimer?.cancel();
              _searchTimer = Timer(const Duration(milliseconds: 300), () {
                if (!mounted) return;
                ref
                    .read(_provider.notifier)
                    .applyFilters({if (typed.isNotEmpty) 'q': typed});
              });
            },
          ),
          ListExportActions(
            list: _isCustomer ? 'customers' : 'suppliers',
            filters: {if (_query.isNotEmpty) 'q': _query},
          ),
          if (_canCreate)
            FilledButton.icon(
              onPressed: _busy ? null : () => _save(),
              icon: const Icon(Icons.add),
              label: Text(_isCustomer ? l10n.newCustomer : l10n.newSupplier),
            ),
          MasterDataBackupActions(
            kind: _isCustomer ? 'customers' : 'suppliers',
            // Backup and restore behind one button, as on the items list: the
            // same arrangement everywhere the pair appears.
            compact: true,
            onRestored: () {
              ref.invalidate(_provider);
              ref.invalidate(customersProvider);
              ref.invalidate(suppliersProvider);
            },
          ),
        ],
      ),
      body: AsyncStateView<List<Json>>(
        value: async,
        onRetry: () => ref.read(_provider.notifier).reload(),
        isEmpty: (rows) => _filter(rows).isEmpty,
        emptyMessage: _isCustomer ? l10n.noCustomers : l10n.noSuppliers,
        data: (rows) {
          final specs = _allColumns(l10n, isArabic, classification, balances);
          return _body(
          rows,
          classification,
          balances?.totals,
          _withMore(rows, RecordsTable(
          rows: _sortedRows(_filter(rows), balances, specs),
          columns: _visibleColumnsFrom(specs),
          sortColumn: _sortColumn ?? 'debit',
          sortAscending: _sortAscending,
          onSort: _sortBy,
          actions: (row) => [
            IconButton(
              tooltip: l10n.statement,
              icon: const Icon(Icons.receipt_long_outlined, size: 20),
              onPressed: _busy
                  ? null
                  : () => showPartyStatementDialog(
                      context,
                      isCustomer: _isCustomer,
                      party: row,
                    ),
            ),
            if (_canUpdate)
            IconButton(
              tooltip: l10n.edit,
              icon: const Icon(Icons.edit_outlined, size: 20),
              onPressed: _busy ? null : () => _save(existing: row),
            ),
            if (_canUpdate)
            IconButton(
              tooltip: flag(row, 'isActive', fallback: true)
                  ? l10n.deactivate
                  : l10n.activate,
              icon: Icon(
                flag(row, 'isActive', fallback: true)
                    ? Icons.block_outlined
                    : Icons.check_circle_outline,
                size: 20,
              ),
              onPressed: _busy ? null : () => _toggleActive(row),
            ),
          ],
        )));
        },
      ),
    );
  }

  /// The customer list, with the classification card above it when the
  /// report answered. The card is the count of each state, and tapping one
  /// narrows the list to it - the same filter the picker offers.
  /// The columns this person chose, in the order the screen draws them.
  List<ColumnSpec> _visibleColumnsFrom(Map<String, ColumnSpec> all) {
    final visible = _visibleColumns ?? _defaultColumns;
    return [
      for (final id in _columnOrder)
        if (visible.contains(id) && all[id] != null) all[id]!,
    ];
  }

  /// Which column the list is sorted by, and which way. The screen owns the
  /// order; pressing a heading again turns it around.
  String? _sortColumn;
  bool _sortAscending = false;

  void _sortBy(String id) {
    setState(() {
      if (_sortColumn == id) {
        _sortAscending = !_sortAscending;
      } else {
        _sortColumn = id;
        _sortAscending = false;
      }
    });
  }

  int _compareBy(
    Json a,
    Json b,
    String id,
    ColumnSpec? spec,
    PartyBalances? balances,
  ) {
    if (id == 'debit' || id == 'credit' || id == 'balance') {
      double amount(Json row) {
        final entry = balances?.of(text(row, 'id'));
        if (entry == null) return double.negativeInfinity;
        return double.tryParse(asString(entry[id]) ?? '') ?? 0;
      }
      return amount(a).compareTo(amount(b));
    }
    final left = spec?.sortValue?.call(a);
    final right = spec?.sortValue?.call(b);
    if (left != null && right != null) return left.compareTo(right);
    return (spec?.value(a) ?? '').compareTo(spec?.value(b) ?? '');
  }

  /// Largest debit first until somebody chooses otherwise: the partner the
  /// company is owed the most by is the one the list is opened to find.
  /// Partners with no figures keep their own order underneath.
  List<Json> _sortedRows(
    List<Json> rows,
    PartyBalances? balances,
    Map<String, ColumnSpec> specs,
  ) {
    final id = _sortColumn ?? 'debit';
    final spec = specs[id];
    final sorted = [...rows]
      ..sort((a, b) {
        final byValue = _compareBy(a, b, id, spec, balances);
        return _sortAscending ? byValue : -byValue;
      });
    return sorted;
  }

  Map<String, ColumnSpec> _allColumns(
    AppLocalizations l10n,
    bool isArabic,
    CustomerClassification? classification,
    PartyBalances? balances,
  ) {
    return {
      'code': ColumnSpec(
        l10n.accountCode,
        id: 'code',
        value: (r) => text(r, 'code'),
        emphasise: true,
      ),
      'nameAr': ColumnSpec(
        l10n.nameArabic,
        id: 'nameAr',
        value: (r) => text(r, 'nameAr'),
      ),
      'debit': ColumnSpec(
        isArabic ? 'مدين' : 'Debit',
        id: 'debit',
        numeric: true,
        value: (r) => _balanceAmount(balances, r, 'debit'),
      ),
      'credit': ColumnSpec(
        isArabic ? 'دائن' : 'Credit',
        id: 'credit',
        numeric: true,
        value: (r) => _balanceAmount(balances, r, 'credit'),
      ),
      'balance': ColumnSpec(
        isArabic ? 'الرصيد' : 'Balance',
        id: 'balance',
        numeric: true,
        value: (r) => _balanceAmount(balances, r, 'balance'),
      ),
      'nameEn': ColumnSpec(
        l10n.nameEnglish,
        id: 'nameEn',
        value: (r) => text(r, 'nameEn'),
      ),
      'phone': ColumnSpec(
        l10n.phone,
        id: 'phone',
        value: (r) => text(r, 'phone'),
        textDirection: TextDirection.ltr,
      ),
      if (_isCustomer)
        'creditLimit': ColumnSpec(
          l10n.creditLimit,
          id: 'creditLimit',
          numeric: true,
          sortValue: (r) => double.tryParse(asString(r['creditLimit']) ?? '') ?? 0,
          value: (r) => formatAmount(asString(r['creditLimit'])),
        ),
      if (classification != null && !classification.isEmpty) ...{
        'classification': ColumnSpec(
          isArabic ? 'التصنيف' : 'Classification',
          value: (r) => customerClassLabel(
            classification.classOf(text(r, 'id')),
            isArabic,
          ),
          tone: (r) => switch (classification.classOf(text(r, 'id'))) {
            'OVERDUE' => AppTone.danger,
            'DORMANT' => AppTone.warning,
            'REGULAR' => AppTone.success,
            _ => AppTone.neutral,
          },
        ),
        'daysOverdue': ColumnSpec(
          isArabic ? 'أيام التأخر' : 'Days overdue',
          id: 'daysOverdue',
          numeric: true,
          sortValue: (r) => classification.daysOverdueOf(text(r, 'id')),
          value: (r) => '${classification.daysOverdueOf(text(r, 'id'))}',
        ),
      },
      'status': ColumnSpec(
        l10n.status,
        id: 'status',
        value: (r) =>
            flag(r, 'isActive', fallback: true) ? l10n.active : l10n.inactive,
        tone: (r) => flag(r, 'isActive', fallback: true)
            ? AppTone.success
            : AppTone.neutral,
      ),
    };
  }

  /// The stored choice belongs to one person on one list of one company: two
  /// people sharing a machine, or one person on both lists, each keep their own.
  String get _columnsKey {
    final user = ref.read(currentUserProvider);
    final who = user == null ? 'guest' : '${user.companyId}.${user.id}';
    return 'parties.columns.v1.$who.${_isCustomer ? 'customer' : 'supplier'}';
  }

  Future<void> _loadColumns() async {
    var visible = {..._defaultColumns};
    try {
      final prefs = await SharedPreferences.getInstance();
      final stored = prefs.getStringList(_columnsKey);
      if (stored != null) visible = stored.toSet();
    } catch (_) {
      // A machine with no preference store (a test harness, a locked profile)
      // still gets the list: it opens on the essential columns instead of
      // failing to open at all.
    }
    if (!mounted) return;
    setState(() => _visibleColumns = visible);
  }

  Future<void> _storeColumns(Set<String> visible) async {
    setState(() => _visibleColumns = {...visible});
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setStringList(
        _columnsKey,
        [for (final id in _columnOrder) if (visible.contains(id)) id],
      );
    } catch (_) {
      // The choice still applies to this session; it just will not be
      // remembered on this machine.
    }
  }

  /// The columns button: every column, with the ones on the screen ticked.
  Future<void> _pickColumns() async {
    final l10n = context.l10n;
    final isArabic = Localizations.localeOf(context).languageCode == 'ar';
    final classification = _isCustomer &&
            (ref.read(currentUserProvider)?.can('reports.customer-balances.read') ??
                false)
        ? ref.read(customerClassificationProvider).asData?.value
        : null;
    final balances = ref
        .read(partyBalancesProvider(_isCustomer ? 'customer' : 'supplier'))
        .asData
        ?.value;
    final all = _allColumns(l10n, isArabic, classification, balances);
    final visible = {...(_visibleColumns ?? _defaultColumns)};
    final chosen = await showDialog<Set<String>>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialog) => AlertDialog(
          title: Text(isArabic ? 'الأعمدة' : 'Columns'),
          content: SizedBox(
            width: 320,
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  for (final id in _columnOrder)
                    if (all[id] != null)
                      CheckboxListTile(
                        key: ValueKey('column-toggle-$id'),
                        dense: true,
                        value: visible.contains(id),
                        title: Text(all[id]!.label),
                        onChanged: (on) => setDialog(() {
                          if (on == true) {
                            visible.add(id);
                          } else {
                            visible.remove(id);
                          }
                        }),
                      ),
                ],
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(ctx).pop({..._defaultColumns}),
              child: Text(isArabic ? 'الأعمدة الأساسية' : 'Essential columns'),
            ),
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(),
              child: Text(l10n.cancel),
            ),
            FilledButton(
              onPressed: () => Navigator.of(ctx).pop(visible),
              child: Text(isArabic ? 'تم' : 'Done'),
            ),
          ],
        ),
      ),
    );
    if (chosen != null) await _storeColumns(chosen);
  }

  Widget _body(
    List<Json> rows,
    CustomerClassification? classification,
    Json? totals,
    Widget table,
  ) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final strip = _TotalsStrip(totals: totals, arabic: arabic);
    final hasClassification = classification != null && !classification.isEmpty;
    if (!hasClassification) {
      if (totals == null) return table;
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [strip, Expanded(child: table)],
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _ClassificationCard(
          classification: classification,
          selected: _classFilter,
          arabic: arabic,
          onPick: (value) => setState(() => _classFilter = value),
        ),
        if (totals != null) strip,
        Expanded(child: table),
      ],
    );
  }

  /// What the server sent for one partner, formatted the way the rest of the
  /// screen writes money. A partner with no row shows nothing, not a zero that
  /// looks like a settled account.
  String _balanceAmount(PartyBalances? balances, Json row, String key) {
    final entry = balances?.of(text(row, 'id'));
    if (entry == null) return '';
    return formatAmount(asString(entry[key]));
  }

  /// The table, with the "show more" line under it when the server holds more
  /// rows than the page on screen.
  Widget _withMore(List<Json> rows, Widget table) {
    final notifier = ref.read(_provider.notifier);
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

  List<Json> _filter(List<Json> rows) {
    final mayReadClassification = _isCustomer &&
        _classificationRequested &&
        (ref.read(currentUserProvider)?.can('reports.customer-balances.read') ?? false);
    final classification = mayReadClassification
        ? ref.read(customerClassificationProvider).asData?.value
        : null;
    final wanted = _classFilter;
    return rows
        .where((r) {
          if (wanted != null &&
              classification != null &&
              classification.classOf(text(r, 'id')) != wanted) {
            return false;
          }
          if (_query.isEmpty) return true;
          final needle = _query.toLowerCase();
          return text(r, 'code').containsSearch(needle) ||
              text(r, 'nameEn').containsSearch(needle) ||
              text(r, 'nameAr').contains(_query);
        })
        .toList(growable: false);
  }
}

/// The strip at the top of the customer list: one count per state, and the
/// rule the counts were made with.
///
/// It is one short row rather than a card with a title, a three-line
/// explanation and the chips underneath: the counts are a filter for the list,
/// and the list has to stay visible. The rule the counts were made with is
/// kept in the tooltip of the information button, so nothing was removed —
/// it moved one tap away instead of pushing the list down the screen.
class _ClassificationCard extends StatelessWidget {
  const _ClassificationCard({
    required this.classification,
    required this.selected,
    required this.arabic,
    required this.onPick,
  });

  final CustomerClassification classification;
  final String? selected;
  final bool arabic;
  final ValueChanged<String?> onPick;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final total = classification.counts.values.fold<int>(0, (a, b) => a + b);
    final rule = arabic
        ? 'متأخر: أكتر من ${classification.overdueDays} يوم على الاستحقاق مع رصيد. '
            'وقف عن الشراء: مفيش بيع بقاله ${classification.dormantDays} يوم أو أكتر. '
            'تاريخ التقرير ${classification.asOf}.'
        : 'Overdue: more than ${classification.overdueDays} days past due with a balance. '
            'Dormant: no sale for ${classification.dormantDays} days or more. '
            'Report date ${classification.asOf}.';
    final chipLabel = theme.textTheme.labelMedium?.copyWith(fontSize: 12);

    Widget chip(String text, String? value) => ChoiceChip(
      label: Text(text, style: chipLabel),
      selected: selected == value,
      onSelected: (_) => onPick(selected == value ? null : value),
      visualDensity: VisualDensity.compact,
      materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      labelPadding: const EdgeInsets.symmetric(horizontal: 4),
    );

    return Padding(
      padding: const EdgeInsets.fromLTRB(
        AppSpacing.lg,
        AppSpacing.sm,
        AppSpacing.lg,
        0,
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          Text(
            arabic ? 'تصنيف العملاء' : 'Customer classification',
            style: theme.textTheme.titleSmall,
          ),
          const SizedBox(width: AppSpacing.sm),
          IconButton(
            tooltip: rule,
            visualDensity: VisualDensity.compact,
            iconSize: AppSizes.toolbarIconSize,
            icon: const Icon(Icons.info_outline_rounded),
            // The rule the counts were made with is not deleted to save a
            // line: it is one tap away, and the same text answers on hover.
            onPressed: () => showDialog<void>(
              context: context,
              builder: (dialogContext) => AlertDialog(
                title: Text(
                  arabic ? 'تصنيف العملاء' : 'Customer classification',
                ),
                content: Text(rule),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.of(dialogContext).pop(),
                    child: Text(
                      MaterialLocalizations.of(
                        dialogContext,
                      ).closeButtonLabel,
                    ),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(width: AppSpacing.xs),
          Expanded(
            child: Align(
              alignment: AlignmentDirectional.centerStart,
              child: Wrap(
                spacing: AppSpacing.sm,
                runSpacing: AppSpacing.xs,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  chip('${arabic ? 'الكل' : 'All'} ($total)', null),
                  for (final code in customerClassCodes)
                    chip(
                      '${customerClassLabel(code, arabic)} '
                      '(${classification.counts[code] ?? 0})',
                      code,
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

/// The three figures the new columns add up to, under the list.
///
/// A totals row inside the table would scroll away with the rows; this sits
/// under the list so the person always sees what the whole page comes to.
class _TotalsStrip extends StatelessWidget {
  const _TotalsStrip({required this.totals, required this.arabic});

  final Json? totals;
  final bool arabic;

  @override
  Widget build(BuildContext context) {
    final figures = totals;
    // Nothing to add up: the server answered without figures, so the strip
    // stays away instead of drawing three empty labels.
    if (figures == null || figures.isEmpty) return const SizedBox.shrink();
    final theme = Theme.of(context);
    String money(String key) => formatAmount(asString(figures[key]));
    Widget cell(String label, String value) => Expanded(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            style: theme.textTheme.bodySmall?.copyWith(
              color: theme.colorScheme.onSurfaceVariant,
            ),
          ),
          const SizedBox(height: 2),
          Text(
            value,
            style: theme.textTheme.bodyMedium?.copyWith(
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ),
    );
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: AppSpacing.md,
        vertical: AppSpacing.sm,
      ),
      decoration: BoxDecoration(
        border: Border(
          bottom: BorderSide(color: theme.dividerColor),
        ),
      ),
      child: Row(
        children: [
          cell(arabic ? 'إجمالي مدين' : 'Total debit', money('debit')),
          cell(arabic ? 'إجمالي دائن' : 'Total credit', money('credit')),
          cell(arabic ? 'إجمالي الرصيد' : 'Total balance', money('balance')),
        ],
      ),
    );
  }
}
