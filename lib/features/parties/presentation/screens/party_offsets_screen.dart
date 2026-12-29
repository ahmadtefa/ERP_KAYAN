import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/error/failure.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/widgets/search_picker_dialog.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../providers/party_offset_providers.dart';

/// Settling one firm the shop sells to against the same firm it buys from.
///
/// The screen is built around the two open balances, because that is what
/// decides the settlement: it shows what each side still holds, the most that
/// can be settled, and the documents the money will be marked against - oldest
/// first, the way the server settles them. Nothing is posted from a number the
/// screen invented: the amount is checked against the server's own preview, and
/// the server checks it again when it posts.
class PartyOffsetsScreen extends ConsumerStatefulWidget {
  const PartyOffsetsScreen({super.key});

  @override
  ConsumerState<PartyOffsetsScreen> createState() => _PartyOffsetsScreenState();
}

class _PartyOffsetsScreenState extends ConsumerState<PartyOffsetsScreen> {
  String? _customerId;
  String? _supplierId;
  final TextEditingController _amount = TextEditingController();
  final TextEditingController _reference = TextEditingController();
  final TextEditingController _notes = TextEditingController();
  DateTime _offsetDate = DateTime.now();
  late final TextEditingController _dateText = TextEditingController(text: _offsetDateText);
  bool _busy = false;

  @override
  void dispose() {
    _amount.dispose();
    _reference.dispose();
    _notes.dispose();
    _dateText.dispose();
    super.dispose();
  }

  /// The date the settlement carries into the books. It is the day the paper is
  /// dated, not the moment the button was pressed, so it is shown and can be
  /// changed before posting.
  String get _offsetDateText =>
      '${_offsetDate.year.toString().padLeft(4, '0')}-'
      '${_offsetDate.month.toString().padLeft(2, '0')}-'
      '${_offsetDate.day.toString().padLeft(2, '0')}';

  Future<void> _pickDate() async {
    final picked = await showDatePicker(
      context: context,
      initialDate: _offsetDate,
      firstDate: DateTime(_offsetDate.year - 5),
      lastDate: DateTime(_offsetDate.year + 1),
    );
    if (picked != null) {
      setState(() {
        _offsetDate = picked;
        _dateText.text = _offsetDateText;
      });
    }
  }

  bool get _arabic => Localizations.localeOf(context).languageCode == 'ar';

  String get _previewKey => '${_customerId ?? ''}|${_supplierId ?? ''}|';

  Future<void> _refresh() async {
    ref.invalidate(partyOffsetsListProvider);
    if (_customerId != null && _supplierId != null) {
      ref.invalidate(partyOffsetPreviewProvider(_previewKey));
    }
  }

  /// What the server says the two sides can settle, as a number the screen can
  /// compare against. Null until the preview has answered.
  double? _settleableFrom(Json? preview) =>
      preview == null ? null : asNum(preview['settleable'])?.toDouble();

  List<Json> _documents(Json? preview, String key) {
    final raw = preview?[key];
    if (raw is! List) return const [];
    return [
      for (final row in raw)
        if (row is Map) Map<String, dynamic>.from(row),
    ];
  }

  /// The documents a settlement of [amount] will be marked against, oldest
  /// first, so the confirmation shows the same ones the server will settle.
  List<Json> _willSettle(List<Json> documents, double amount) {
    final taken = <Json>[];
    var left = amount;
    for (final document in documents) {
      if (left <= 0) break;
      final open = asNum(document['open'])?.toDouble() ?? 0;
      if (open <= 0) continue;
      final take = open < left ? open : left;
      taken.add({...document, 'taking': take});
      left = left - take;
    }
    return taken;
  }

  /// The state of the document in the words the shop uses, not the server's code.
  String _statusLabel(String status) {
    switch (status.toUpperCase()) {
      case 'POSTED':
        return _arabic ? 'مرحّلة' : 'Posted';
      case 'REVERSED':
        return _arabic ? 'ملغاة' : 'Cancelled';
      case 'DRAFT':
        return _arabic ? 'مسودة' : 'Draft';
      default:
        return status;
    }
  }

  String _guidance(Failure error) {
    final code = error is ApiFailure ? error.code : null;
    switch (code) {
      case 'PARTY_OFFSET_DISABLED':
        return _arabic
            ? 'المقاصة مقفولة من الإعدادات. فعّلها من شاشة الإعدادات ← مقاصة الأطراف، وبعدين جرّب تاني.'
            : 'Settling is switched off in the settings. Turn it on under Settings, then try again.';
      case 'PARTY_OFFSET_EXCEEDS_BALANCE':
        return _arabic
            ? 'المبلغ أكبر من المتاح للمقاصة. راجع الرصيدين فوق، والمتاح هو الأقل بينهم.'
            : 'The amount is more than the two sides can settle. Check both balances; the available figure is the lower one.';
      case 'PARTY_OFFSET_NO_OPEN_DOCUMENT':
        return _arabic
            ? 'المبلغ أكبر من المستندات المفتوحة على ناحية من الطرفين. نزّل المبلغ لحد ما يساوي المفتوح.'
            : 'The amount is more than the open documents on one side. Lower it to what is still open.';
      case 'PARTY_OFFSET_PARTIAL_SETTLE':
      case 'PARTY_OFFSET_CHANGED_RELOAD':
        return _arabic
            ? 'المستندات المفتوحة اتغيّرت وإنت شغال. اضغط تحديث واعمل المقاصة من جديد.'
            : 'The open documents moved while you worked. Refresh and settle again.';
      case 'PARTY_OFFSET_AMOUNT_INVALID':
        return _arabic ? 'اكتب مبلغ أكبر من صفر.' : 'Type an amount above zero.';
      case 'ONLY_POSTED_REVERSE':
        return _arabic ? 'مينفعش تلغي غير مقاصة مرحّلة.' : 'Only a posted settlement can be cancelled.';
      default:
        return error.message;
    }
  }

  void _say(String message, {bool error = false}) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(message),
        backgroundColor: error ? Theme.of(context).colorScheme.error : null,
      ),
    );
  }

  Future<void> _settle(Json preview) async {
    final amount = asNum(_amount.text)?.toDouble() ?? 0;
    if (amount <= 0) {
      _say(_arabic ? 'اكتب مبلغ أكبر من صفر.' : 'Type an amount above zero.', error: true);
      return;
    }
    final settleable = _settleableFrom(preview) ?? 0;
    if (amount > settleable) {
      _say(
        _arabic
            ? 'المبلغ أكبر من المتاح (${settleable.toStringAsFixed(4)}).'
            : 'The amount is more than the available ${settleable.toStringAsFixed(4)}.',
        error: true,
      );
      return;
    }
    final customerDocs = _willSettle(_documents(preview, 'customerDocuments'), amount);
    final supplierDocs = _willSettle(_documents(preview, 'supplierDocuments'), amount);
    if (customerDocs.isEmpty || supplierDocs.isEmpty) {
      _say(
        _arabic
            ? 'مفيش مستندات مفتوحة على الناحيتين. المقاصة بتحتاج فاتورة مفتوحة على كل ناحية.'
            : 'There are no open documents on both sides. A settlement needs an open invoice on each side.',
        error: true,
      );
      return;
    }
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(_arabic ? 'مراجعة المقاصة' : 'Review the settlement'),
        content: SizedBox(
          width: 560,
          child: SingleChildScrollView(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  _arabic
                      ? 'المبلغ ${amount.toStringAsFixed(4)} هيتخصم من رصيد العميل ويتخصم من رصيد المورد، والفواتير دي هتتقفل:'
                      : '${amount.toStringAsFixed(4)} will come off both balances and close these invoices:',
                  style: Theme.of(context).textTheme.bodyMedium,
                ),
                const SizedBox(height: AppSpacing.xs),
                Text(
                  _arabic
                      ? 'التاريخ $_offsetDateText'
                          '${_reference.text.trim().isEmpty ? '' : ' · المرجع ${_reference.text.trim()}'}'
                          '${_notes.text.trim().isEmpty ? '' : ' · ${_notes.text.trim()}'}'
                      : 'Date $_offsetDateText'
                          '${_reference.text.trim().isEmpty ? '' : ' · Reference ${_reference.text.trim()}'}'
                          '${_notes.text.trim().isEmpty ? '' : ' · ${_notes.text.trim()}'}',
                  style: Theme.of(context).textTheme.bodySmall,
                ),
                const SizedBox(height: AppSpacing.sm),
                _documentTable(
                  _arabic ? 'مستندات العميل' : 'Customer documents',
                  customerDocs,
                ),
                const SizedBox(height: AppSpacing.sm),
                _documentTable(
                  _arabic ? 'مستندات المورد' : 'Supplier documents',
                  supplierDocs,
                ),
                const SizedBox(height: AppSpacing.sm),
                Text(
                  _arabic
                      ? 'بعد الترحيل: العميل مدين لنا بمقدار أقل، وإحنا مدينين للمورد بمقدار أقل، بالقيد نفسه في اليومية.'
                      : 'After posting: the customer owes less and we owe the supplier less, by one entry in the journal.',
                  style: Theme.of(context).textTheme.bodySmall,
                ),
              ],
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: Text(_arabic ? 'رجوع' : 'Back'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: Text(_arabic ? 'ترحيل المقاصة' : 'Post the settlement'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    await _createAndPost(amount);
  }

  Future<void> _createAndPost(double amount) async {
    setState(() => _busy = true);
    try {
      final api = ref.read(apiClientProvider);
      final created = await api.post(
        '/parties/offsets',
        body: {
          'customerId': _customerId,
          'supplierId': _supplierId,
          'offsetDate': _offsetDateText,
          'amount': amount.toStringAsFixed(4),
          if (_reference.text.trim().isNotEmpty) 'reference': _reference.text.trim(),
          if (_notes.text.trim().isNotEmpty) 'notes': _notes.text.trim(),
        },
      );
      final id = '${created['id'] ?? ''}';
      if (id.isEmpty) throw const ApiFailure('المقاصة ما اتعملتش. اتأكد إن البرنامج شغال وأعد المحاولة.');
      await api.post('/parties/offsets/$id/post');
      _amount.clear();
      _reference.clear();
      _notes.clear();
      setState(() {
        _offsetDate = DateTime.now();
        _dateText.text = _offsetDateText;
      });
      await _refresh();
      if (mounted) {
        _say(_arabic ? 'اتعملت المقاصة واترحّلت.' : 'The settlement is posted.');
      }
    } on Failure catch (error) {
      if (mounted) _say(_guidance(error), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _postExisting(Json row) async {
    setState(() => _busy = true);
    try {
      await ref.read(apiClientProvider).post('/parties/offsets/${row['id']}/post');
      await _refresh();
      if (mounted) _say(_arabic ? 'اترحّلت.' : 'Posted.');
    } on Failure catch (error) {
      if (mounted) _say(_guidance(error), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _reverse(Json row) async {
    final reason = TextEditingController();
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(_arabic ? 'إلغاء مقاصة' : 'Cancel the settlement'),
        content: TextField(
          controller: reason,
          decoration: InputDecoration(
            labelText: _arabic ? 'سبب الإلغاء (اختياري)' : 'Reason (optional)',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: Text(_arabic ? 'رجوع' : 'Back'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: Text(_arabic ? 'إلغاء المقاصة' : 'Cancel it'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    setState(() => _busy = true);
    try {
      await ref.read(apiClientProvider).post(
        '/parties/offsets/${row['id']}/reverse',
        body: {'reason': reason.text.trim()},
      );
      await _refresh();
      if (mounted) {
        _say(
          _arabic
              ? 'اتلغت المقاصة ورجعت الفواتير مفتوحة، والكشف بيعرض سطر العكس.'
              : 'The settlement is cancelled, its invoices are open again, and the statement shows the reversal.',
        );
      }
    } on Failure catch (error) {
      if (mounted) _say(_guidance(error), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _documentTable(String title, List<Json> documents) {
    final theme = Theme.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(title, style: theme.textTheme.labelLarge),
        const SizedBox(height: 4),
        for (final document in documents)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 2),
            child: Row(
              children: [
                Expanded(child: Text('${document['number'] ?? ''}')),
                SizedBox(
                  width: 110,
                  child: Text(
                    '${document['date'] ?? ''}',
                    textAlign: TextAlign.end,
                    style: theme.textTheme.bodySmall,
                  ),
                ),
                SizedBox(
                  width: 120,
                  child: Text(
                    (asNum(document['taking']) ?? asNum(document['open']) ?? 0)
                        .toStringAsFixed(4),
                    textAlign: TextAlign.end,
                    style: const TextStyle(fontFeatures: [FontFeature.tabularFigures()]),
                  ),
                ),
              ],
            ),
          ),
      ],
    );
  }

  Widget _balanceTile(String label, Json? preview, String key) {
    final value = preview == null ? '—' : '${preview[key] ?? '0.0000'}';
    return Expanded(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label, style: Theme.of(context).textTheme.bodySmall),
          Text(
            value,
            style: Theme.of(context).textTheme.titleMedium,
            textDirection: TextDirection.ltr,
            textAlign: TextAlign.start,
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final customers = ref.watch(offsetCustomersProvider);
    final suppliers = ref.watch(offsetSuppliersProvider);
    final bothChosen = _customerId != null && _supplierId != null;
    final preview = bothChosen
        ? ref.watch(partyOffsetPreviewProvider(_previewKey))
        : const AsyncValue<Json>.data(<String, dynamic>{});
    final settlements = ref.watch(partyOffsetsListProvider);

    return ModuleScaffold(
      title: _arabic ? 'مقاصة الأطراف' : 'Party settlements',
      subtitle: _arabic
          ? 'طرف واحد علينا وليه: نسوّي اللي ليه باللي عليه بقيد واحد.'
          : 'One firm we buy from and sell to: settle what it owes against what we owe it.',
      actions: [
        IconButton(
          tooltip: _arabic ? 'تحديث' : 'Refresh',
          onPressed: _busy ? null : _refresh,
          icon: const Icon(Icons.refresh),
        ),
      ],
      body: ListView(
        padding: const EdgeInsets.all(AppSpacing.lg),
        children: [
          Card(
            child: Padding(
              padding: const EdgeInsets.all(AppSpacing.lg),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    _arabic ? 'الطرف' : 'The firm',
                    style: theme.textTheme.titleMedium,
                  ),
                  const SizedBox(height: AppSpacing.sm),
                  Row(
                    children: [
                      Expanded(
                        child: customers.when(
                          // The whole customer file is long, so the field opens
                          // a search window ready to type in.
                          data: (rows) => SearchPickerFormField(
                            key: const ValueKey('offset-customer'),
                            initialValue: _customerId,
                            label: _arabic ? 'العميل' : 'Customer',
                            hint: _arabic ? 'ابحث بالكود أو الاسم' : 'Search by code or name',
                            options: [
                              for (final row in rows)
                                SearchPickerOption(
                                  value: '${row['id']}',
                                  label:
                                      '${row['code'] ?? ''} · ${row['nameAr'] ?? row['nameEn'] ?? ''}',
                                ),
                            ],
                            onChanged: (value) => setState(() => _customerId = value),
                          ),
                          loading: () => const LinearProgressIndicator(),
                          error: (error, _) => Text('$error'),
                        ),
                      ),
                      const SizedBox(width: AppSpacing.md),
                      Expanded(
                        child: suppliers.when(
                          // The whole customer file is long, so the field opens
                          // a search window ready to type in.
                          data: (rows) => SearchPickerFormField(
                            key: const ValueKey('offset-supplier'),
                            initialValue: _supplierId,
                            label: _arabic ? 'المورد' : 'Supplier',
                            hint: _arabic ? 'ابحث بالكود أو الاسم' : 'Search by code or name',
                            options: [
                              for (final row in rows)
                                SearchPickerOption(
                                  value: '${row['id']}',
                                  label:
                                      '${row['code'] ?? ''} · ${row['nameAr'] ?? row['nameEn'] ?? ''}',
                                ),
                            ],
                            onChanged: (value) => setState(() => _supplierId = value),
                          ),
                          loading: () => const LinearProgressIndicator(),
                          error: (error, _) => Text('$error'),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
          if (bothChosen) ...[
            const SizedBox(height: AppSpacing.md),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(AppSpacing.lg),
                child: preview.when(
                  data: (data) {
                    final settleable = _settleableFrom(data);
                    return Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            _balanceTile(
                              _arabic ? 'رصيد العميل' : 'Customer balance',
                              data,
                              'customerOpen',
                            ),
                            _balanceTile(
                              _arabic ? 'رصيد المورد' : 'Supplier balance',
                              data,
                              'supplierOpen',
                            ),
                            _balanceTile(
                              _arabic ? 'المتاح للمقاصة (الأقل)' : 'Available (the lower)',
                              data,
                              'settleable',
                            ),
                          ],
                        ),
                        const SizedBox(height: AppSpacing.sm),
                        Text(
                          _arabic
                              ? 'المستندات المفتوحة — أقدم أولًا، ودي اللي هتتقفل'
                              : 'Open documents, oldest first - these are what closes',
                          style: theme.textTheme.bodySmall,
                        ),
                        const SizedBox(height: 4),
                        Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Expanded(
                              child: _documentTable(
                                _arabic ? 'عند العميل' : 'Customer side',
                                _documents(data, 'customerDocuments'),
                              ),
                            ),
                            const SizedBox(width: AppSpacing.lg),
                            Expanded(
                              child: _documentTable(
                                _arabic ? 'عند المورد' : 'Supplier side',
                                _documents(data, 'supplierDocuments'),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: AppSpacing.md),
                        Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            SizedBox(
                              width: 170,
                              child: TextField(
                                key: const ValueKey('party-offset-date'),
                                controller: _dateText,
                                readOnly: true,
                                onTap: _busy ? null : _pickDate,
                                textDirection: TextDirection.ltr,
                                decoration: InputDecoration(
                                  labelText: _arabic ? 'تاريخ المقاصة' : 'Settlement date',
                                  suffixIcon: const Icon(Icons.event),
                                ),
                              ),
                            ),
                            const SizedBox(width: AppSpacing.md),
                            Expanded(
                              child: TextField(
                                key: const ValueKey('party-offset-reference'),
                                controller: _reference,
                                decoration: InputDecoration(
                                  labelText: _arabic ? 'المرجع' : 'Reference',
                                  helperText: _arabic
                                      ? 'رقم السند الورقي أو رقم الإشعار (اختياري)'
                                      : 'The paper voucher or notice number (optional)',
                                ),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: AppSpacing.md),
                        TextField(
                          key: const ValueKey('party-offset-notes'),
                          controller: _notes,
                          maxLength: 1000,
                          decoration: InputDecoration(
                            labelText: _arabic ? 'البيان / ملاحظة' : 'Description / note',
                            counterText: '',
                          ),
                        ),
                        const SizedBox(height: AppSpacing.md),
                        Row(
                          children: [
                            SizedBox(
                              width: 200,
                              child: TextField(
                                key: const ValueKey('party-offset-amount'),
                                controller: _amount,
                                decoration: InputDecoration(
                                  labelText: _arabic ? 'المبلغ' : 'Amount',
                                  helperText: settleable == null
                                      ? null
                                      : (_arabic
                                            ? 'المتاح ${settleable.toStringAsFixed(4)}'
                                            : 'Available ${settleable.toStringAsFixed(4)}'),
                                ),
                                textDirection: TextDirection.ltr,
                                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                              ),
                            ),
                            const SizedBox(width: AppSpacing.md),
                            FilledButton.icon(
                              onPressed: _busy ? null : () => _settle(data),
                              icon: const Icon(Icons.compare_arrows),
                              label: Text(_arabic ? 'مراجعة وترحيل' : 'Review and post'),
                            ),
                          ],
                        ),
                      ],
                    );
                  },
                  loading: () => const Padding(
                    padding: EdgeInsets.all(AppSpacing.lg),
                    child: LinearProgressIndicator(),
                  ),
                  error: (error, _) => Text(_guidance(error is Failure ? error : const ApiFailure('unavailable'))),
                ),
              ),
            ),
          ],
          const SizedBox(height: AppSpacing.lg),
          Text(_arabic ? 'المقاصات' : 'Settlements', style: theme.textTheme.titleMedium),
          const SizedBox(height: AppSpacing.sm),
          settlements.when(
            data: (rows) => Column(
              children: [
                for (final row in rows)
                  Card(
                    child: ListTile(
                      title: Text(
                        '${row['offsetNumber'] ?? ''} · ${(asNum(row['amount']) ?? 0).toStringAsFixed(4)}',
                      ),
                      subtitle: Text(
                        '${row['offsetDate'] ?? ''} · ${_statusLabel('${row['status'] ?? ''}')}'
                        '${row['customerName'] == null ? '' : ' · ${row['customerName']}'}'
                        '${row['supplierName'] == null ? '' : ' ↔ ${row['supplierName']}'}'
                        '${(row['reference'] ?? '').toString().trim().isEmpty ? '' : ' · ${row['reference']}'}'
                        '${(row['notes'] ?? '').toString().trim().isEmpty ? '' : ' · ${row['notes']}'}',
                      ),
                      trailing: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if ('${row['status']}'.toUpperCase() == 'DRAFT')
                            TextButton(
                              onPressed: _busy ? null : () => _postExisting(row),
                              child: Text(_arabic ? 'ترحيل' : 'Post'),
                            ),
                          if ('${row['status']}'.toUpperCase() == 'POSTED')
                            TextButton(
                              onPressed: _busy ? null : () => _reverse(row),
                              child: Text(_arabic ? 'إلغاء' : 'Cancel'),
                            ),
                        ],
                      ),
                    ),
                  ),
                if (rows.isEmpty)
                  Padding(
                    padding: const EdgeInsets.all(AppSpacing.lg),
                    child: Text(
                      _arabic ? 'مفيش مقاصات لسه.' : 'No settlements yet.',
                      style: theme.textTheme.bodySmall,
                    ),
                  ),
              ],
            ),
            loading: () => const LinearProgressIndicator(),
            error: (error, _) => Text('$error'),
          ),
        ],
      ),
    );
  }
}
