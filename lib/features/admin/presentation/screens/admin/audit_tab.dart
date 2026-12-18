part of '../admin_screen.dart';

class _AuditTab extends ConsumerStatefulWidget {
  const _AuditTab();

  @override
  ConsumerState<_AuditTab> createState() => _AuditTabState();
}

class _AuditTabState extends ConsumerState<_AuditTab> {
  final _entity = TextEditingController();
  String? _actionFilter;
  String? _userFilter;
  DateTime? _from;
  DateTime? _to;
  List<Json> _users = const [];
  AsyncValue<Json> _state = const AsyncValue.loading();

  static const _actions = [
    'ACCESS_DENIED',
    'ACTIVATE',
    'AMEND_ORDER_ALLOCATION',
    'APPROVE',
    'APPROVE_SETTLEMENT',
    'APPROVE_TRANSFER_SETTLEMENT',
    'ASSIGN_LOCATION',
    'ATTENDANCE_SAVE',
    'AUDIT_PURGED',
    'BACKUP',
    'CANCEL',
    'CANCEL_AND_REVERSE',
    'CANCEL_DRAFT',
    'CHEQUE_REGISTER',
    'CLAIM_APPROVE',
    'CLAIM_CANCEL',
    'CLAIM_CREATE',
    'COMMISSION_ASSIGN',
    'COMMISSION_PAYOUT',
    'COMMISSION_REMOVE',
    'CONFIRM',
    'CONTRACT_CREATE',
    'CONTRACT_STATUS',
    'CONTRACT_VARIATION',
    'COUNT',
    'CREATE',
    'CREDIT_LIMIT_OVERRIDE',
    'DEACTIVATE',
    'DELETE',
    'DEPRECIATE',
    'DEPRECIATION_REVERSE',
    'DISPATCH',
    'DISPOSE',
    'EMPLOYEE_LOAN',
    'EOS_ACCRUAL_REVERSE',
    'EOS_ACCRUE',
    'EOS_PAYOUT',
    'EOS_PAYOUT_REVERSE',
    'EOS_SETTINGS',
    'IMPORT',
    'INSTALLMENT_PLAN_REMOVE',
    'INSTALLMENT_PLAN_SAVE',
    'INVOICE',
    'ISSUE_BATCH',
    'ITEM_IMAGE_REMOVE',
    'ITEM_IMAGE_SET',
    'LOGIN',
    'LOGIN_FAILED',
    'LOGOUT',
    'MASTER_DATA_BACKUP',
    'MASTER_DATA_RESTORE',
    'MOVE_LOCATION',
    'PASSWORD_CHANGE_FAILED',
    'PAYMENT_TERM_OVERRIDE',
    'PAYROLL_ACCOUNTS',
    'PAYROLL_RUN_APPROVE',
    'PAYROLL_RUN_CREATE',
    'PAYROLL_RUN_PAY',
    'PAYROLL_RUN_POST',
    'PAYROLL_RUN_RECALCULATE',
    'PAYROLL_RUN_REVERSE',
    'POST',
    'PRICE_LIST_ASSIGN',
    'PRICE_LIST_ITEM',
    'PRICE_LIST_ITEM_REMOVE',
    'RATE_SET',
    'REACTIVATE',
    'RECEIVE',
    'RECEIVE_BATCH',
    'RECONCILE',
    'RECONCILE_LOCATION',
    'RECOVER_DATABASE_ARCHIVE',
    'REP_CREATE',
    'REP_UPDATE',
    'RESET',
    'RESTORE',
    'RESTORE_ACCESS_REPAIR_FAILED',
    'RESTORE_DATABASE_ARCHIVE',
    'RESTORE_REPLACE',
    'RESTORE_ROLLBACK',
    'RETENTION_RELEASE',
    'RETURN',
    'REVERSAL',
    'REVERSE',
    'SALARY_SET',
    'SERIAL_REGISTER',
    'SERIAL_SELL',
    'SETTLE',
    'SETTLEMENT_APPROVED',
    'SETTLE_ALREADY_DONE',
    'SETTLE_DONE',
    'SET_WAREHOUSE_ACCESS',
    'SUBMIT',
    'TRANSFER_BATCH',
    'UPDATE',
    'WITHHOLDING_CLEARED',
    'WITHHOLDING_SET',
    'WRITE_OFF_BATCH',
  ];

  String _t(String ar, String en) =>
      Localizations.localeOf(context).languageCode == 'ar' ? ar : en;

  /// The trail stores action codes; the reader gets words.
  String _actionLabel(String code) {
    const ar = {
      'ACCESS_DENIED': 'رفض وصول',
      'ACTIVATE': 'تفعيل',
      'AMEND_ORDER_ALLOCATION': 'تعديل تخصيص أمر',
      'APPROVE': 'اعتماد',
      'APPROVE_SETTLEMENT': 'اعتماد تسوية',
      'APPROVE_TRANSFER_SETTLEMENT': 'اعتماد تسوية تحويل',
      'ASSIGN_LOCATION': 'تعيين موقع تخزين',
      'ATTENDANCE_SAVE': 'حفظ الحضور',
      'AUDIT_PURGED': 'تنظيف سجل المراجعة',
      'BACKUP': 'نسخ احتياطي',
      'CANCEL': 'إلغاء',
      'CANCEL_AND_REVERSE': 'إلغاء وعكس',
      'CANCEL_DRAFT': 'إلغاء مسودة',
      'CHEQUE_REGISTER': 'تسجيل شيك',
      'CLAIM_APPROVE': 'اعتماد مطالبة',
      'CLAIM_CANCEL': 'إلغاء مطالبة',
      'CLAIM_CREATE': 'إنشاء مطالبة',
      'COMMISSION_ASSIGN': 'تعيين عمولة',
      'COMMISSION_PAYOUT': 'صرف عمولة',
      'COMMISSION_REMOVE': 'حذف عمولة',
      'CONFIRM': 'تأكيد',
      'CONTRACT_CREATE': 'إنشاء عقد',
      'CONTRACT_STATUS': 'تغيير حالة عقد',
      'CONTRACT_VARIATION': 'أمر تغيير عقد',
      'COUNT': 'جرد',
      'CREATE': 'إنشاء',
      'CREDIT_LIMIT_OVERRIDE': 'تجاوز حد الائتمان',
      'DEACTIVATE': 'تعطيل',
      'DELETE': 'حذف',
      'DEPRECIATE': 'إهلاك',
      'DEPRECIATION_REVERSE': 'عكس إهلاك',
      'DISPATCH': 'صرف',
      'DISPOSE': 'استبعاد',
      'EMPLOYEE_LOAN': 'سلفة موظف',
      'EOS_ACCRUAL_REVERSE': 'عكس استحقاق نهاية الخدمة',
      'EOS_ACCRUE': 'استحقاق نهاية الخدمة',
      'EOS_PAYOUT': 'صرف نهاية الخدمة',
      'EOS_PAYOUT_REVERSE': 'عكس صرف نهاية الخدمة',
      'EOS_SETTINGS': 'إعدادات نهاية الخدمة',
      'IMPORT': 'استيراد',
      'INSTALLMENT_PLAN_REMOVE': 'حذف خطة تقسيط',
      'INSTALLMENT_PLAN_SAVE': 'حفظ خطة تقسيط',
      'INVOICE': 'فاتورة',
      'ISSUE_BATCH': 'صرف دفعة',
      'ITEM_IMAGE_REMOVE': 'حذف صورة صنف',
      'ITEM_IMAGE_SET': 'تعيين صورة صنف',
      'LOGIN': 'تسجيل دخول',
      'LOGIN_FAILED': 'فشل دخول',
      'LOGOUT': 'تسجيل خروج',
      'MASTER_DATA_BACKUP': 'نسخ احتياطي للبيانات الأساسية',
      'MASTER_DATA_RESTORE': 'استعادة البيانات الأساسية',
      'MOVE_LOCATION': 'نقل بين المواقع',
      'PASSWORD_CHANGE_FAILED': 'فشل تغيير كلمة المرور',
      'PAYMENT_TERM_OVERRIDE': 'تجاوز شرط السداد',
      'PAYROLL_ACCOUNTS': 'حسابات الرواتب',
      'PAYROLL_RUN_APPROVE': 'اعتماد مسير الرواتب',
      'PAYROLL_RUN_CREATE': 'إنشاء مسير الرواتب',
      'PAYROLL_RUN_PAY': 'صرف مسير الرواتب',
      'PAYROLL_RUN_POST': 'ترحيل مسير الرواتب',
      'PAYROLL_RUN_RECALCULATE': 'إعادة حساب مسير الرواتب',
      'PAYROLL_RUN_REVERSE': 'عكس مسير الرواتب',
      'POST': 'ترحيل',
      'PRICE_LIST_ASSIGN': 'ربط قائمة أسعار',
      'PRICE_LIST_ITEM': 'تسعير صنف في قائمة',
      'PRICE_LIST_ITEM_REMOVE': 'حذف صنف من قائمة أسعار',
      'RATE_SET': 'تحديد سعر صرف',
      'REACTIVATE': 'إعادة تفعيل',
      'RECEIVE': 'استلام',
      'RECEIVE_BATCH': 'استلام دفعة',
      'RECONCILE': 'مطابقة',
      'RECONCILE_LOCATION': 'تسوية موقع تخزين',
      'RECOVER_DATABASE_ARCHIVE': 'استرجاع أرشيف قاعدة البيانات',
      'REP_CREATE': 'إضافة مندوب',
      'REP_UPDATE': 'تعديل مندوب',
      'RESET': 'تصفير',
      'RESTORE': 'استعادة',
      'RESTORE_ACCESS_REPAIR_FAILED': 'تعذر إصلاح الصلاحيات بعد الاستعادة',
      'RESTORE_DATABASE_ARCHIVE': 'استعادة أرشيف قاعدة البيانات',
      'RESTORE_REPLACE': 'استعادة بالاستبدال',
      'RESTORE_ROLLBACK': 'تراجع عن الاستعادة',
      'RETENTION_RELEASE': 'صرف محتجزات',
      'RETURN': 'مرتجع',
      'REVERSAL': 'قيد عكسي',
      'REVERSE': 'عكس',
      'SALARY_SET': 'تحديد راتب',
      'SERIAL_REGISTER': 'تسجيل رقم تسلسلي',
      'SERIAL_SELL': 'بيع رقم تسلسلي',
      'SETTLE': 'تسوية',
      'SETTLEMENT_APPROVED': 'اعتماد التسوية',
      'SETTLE_ALREADY_DONE': 'تسوية سبق تنفيذها',
      'SETTLE_DONE': 'اكتمال التسوية',
      'SET_WAREHOUSE_ACCESS': 'تحديد صلاحية المخازن',
      'SUBMIT': 'تقديم',
      'TRANSFER_BATCH': 'تحويل دفعة',
      'UPDATE': 'تعديل',
      'WITHHOLDING_CLEARED': 'إلغاء خصم من المنبع',
      'WITHHOLDING_SET': 'تسجيل خصم من المنبع',
      'WRITE_OFF_BATCH': 'إعدام دفعة',
    };
    if (Localizations.localeOf(context).languageCode == 'ar') {
      return ar[code] ?? code;
    }
    return code
        .split('_')
        .map((w) => w.isEmpty ? w : '${w[0]}${w.substring(1).toLowerCase()}')
        .join(' ');
  }

  @override
  void initState() {
    super.initState();
    _load();
    _loadUsers();
  }

  @override
  void dispose() {
    _entity.dispose();
    super.dispose();
  }

  Future<void> _loadUsers() async {
    // The user list needs the users permission; an auditor without it simply
    // gets no user filter instead of a refused request.
    if (!(ref.read(currentUserProvider)?.can('admin.users.manage') ?? false)) return;
    try {
      final body = await ref.read(apiClientProvider).getObject('/admin/users');
      if (mounted) setState(() => _users = listOf(body['items']));
    } catch (_) {
      // The user filter is a convenience; the trail itself still loads.
    }
  }

  String _isoDay(DateTime day) =>
      '${day.year.toString().padLeft(4, '0')}-'
      '${day.month.toString().padLeft(2, '0')}-'
      '${day.day.toString().padLeft(2, '0')}';

  Future<void> _load() async {
    setState(() => _state = const AsyncValue.loading());
    try {
      final query = <String, dynamic>{'pageSize': 100};
      if (_actionFilter != null) query['action'] = _actionFilter;
      if (_userFilter != null) query['userId'] = _userFilter;
      if (_entity.text.trim().isNotEmpty) {
        query['entity'] = _entity.text.trim();
      }
      if (_from != null) query['from'] = _isoDay(_from!);
      if (_to != null) query['to'] = _isoDay(_to!);
      final body = await ref
          .read(apiClientProvider)
          .getObject('/admin/audit-logs', query: query);
      if (mounted) setState(() => _state = AsyncValue.data(body));
    } catch (error, stack) {
      if (mounted) setState(() => _state = AsyncValue.error(error, stack));
    }
  }

  Future<void> _pickDate(bool isFrom) async {
    final picked = await showDatePicker(
      context: context,
      initialDate: (isFrom ? _from : _to) ?? DateTime.now(),
      firstDate: DateTime(2020),
      lastDate: DateTime(2100),
    );
    if (picked == null) return;
    setState(() {
      if (isFrom) {
        _from = picked;
      } else {
        _to = picked;
      }
    });
    await _load();
  }

  void _showDetails(Json row) {
    String pretty(Object? value) {
      if (value == null) return '—';
      try {
        return const JsonEncoder.withIndent('  ').convert(value);
      } catch (_) {
        return value.toString();
      }
    }

    showDialog<void>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(_actionLabel(text(row, 'action'))),
        content: SizedBox(
          width: 560,
          child: SingleChildScrollView(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  '${text(row, 'entity')} · ${text(row, 'entityId')}',
                  style: Theme.of(context).textTheme.titleSmall,
                ),
                const SizedBox(height: 4),
                Text(
                  '${_moment(text(row, 'createdAt')) ?? ''} · '
                  '${text(row, 'username', fallback: '—')} · '
                  '${text(row, 'ipAddress')}',
                  style: Theme.of(context).textTheme.bodySmall,
                ),
                const SizedBox(height: 12),
                Text(
                  _t('بعد العملية', 'After'),
                  style: Theme.of(context).textTheme.labelLarge,
                ),
                SelectableText(
                  pretty(row['after']),
                  style: const TextStyle(fontFamily: 'monospace', fontSize: 12),
                ),
                const SizedBox(height: 12),
                Text(
                  _t('قبل العملية', 'Before'),
                  style: Theme.of(context).textTheme.labelLarge,
                ),
                SelectableText(
                  pretty(row['before']),
                  style: const TextStyle(fontFamily: 'monospace', fontSize: 12),
                ),
              ],
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(),
            child: Text(context.l10n.close),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;

    return ModuleScaffold(
      title: l10n.auditTrail,
      actions: [ListExportActions(list: 'audit-trail')],
      trailing: Row(
        children: [
          SizedBox(
            width: 150,
            child: DropdownButtonFormField<String?>(
              key: ValueKey(_actionFilter),
              initialValue: _actionFilter,
              isDense: true,
              isExpanded: true,
              decoration: InputDecoration(
                labelText: l10n.action,
                isDense: true,
                border: const OutlineInputBorder(),
              ),
              items: [
                DropdownMenuItem<String?>(
                  value: null,
                  child: Text(_t('الكل', 'All')),
                ),
                for (final action in _actions)
                  DropdownMenuItem<String?>(
                    value: action,
                    child: Text(_actionLabel(action)),
                  ),
              ],
              onChanged: (value) {
                setState(() => _actionFilter = value);
                _load();
              },
            ),
          ),
          const SizedBox(width: 8),
          SizedBox(
            width: 150,
            child: DropdownButtonFormField<String?>(
              key: ValueKey(_userFilter),
              initialValue: _userFilter,
              isDense: true,
              isExpanded: true,
              decoration: InputDecoration(
                labelText: _t('المستخدم', 'User'),
                isDense: true,
                border: const OutlineInputBorder(),
              ),
              items: [
                DropdownMenuItem<String?>(
                  value: null,
                  child: Text(_t('الكل', 'All')),
                ),
                for (final user in _users)
                  DropdownMenuItem<String?>(
                    value: text(user, 'id'),
                    child: Text(
                      text(user, 'username', fallback: text(user, 'id')),
                    ),
                  ),
              ],
              onChanged: (value) {
                setState(() => _userFilter = value);
                _load();
              },
            ),
          ),
          const SizedBox(width: 8),
          SizedBox(
            width: 140,
            child: TextField(
              controller: _entity,
              onSubmitted: (_) => _load(),
              decoration: InputDecoration(
                labelText: l10n.entity,
                isDense: true,
                border: const OutlineInputBorder(),
              ),
            ),
          ),
          const SizedBox(width: 4),
          TextButton.icon(
            onPressed: () => _pickDate(true),
            icon: const Icon(Icons.calendar_month_outlined, size: 18),
            label: Text(_from == null ? _t('من', 'From') : _isoDay(_from!)),
          ),
          TextButton.icon(
            onPressed: () => _pickDate(false),
            icon: const Icon(Icons.calendar_month_outlined, size: 18),
            label: Text(_to == null ? _t('إلى', 'To') : _isoDay(_to!)),
          ),
          if (_from != null || _to != null)
            IconButton(
              tooltip: _t('مسح التاريخ', 'Clear dates'),
              onPressed: () {
                setState(() {
                  _from = null;
                  _to = null;
                });
                _load();
              },
              icon: const Icon(Icons.clear, size: 18),
            ),
          IconButton(
            tooltip: l10n.refresh,
            onPressed: _load,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: AsyncStateView<Json>(
        value: _state,
        onRetry: _load,
        isEmpty: (body) => listOf(body['items']).isEmpty,
        emptyMessage: l10n.noAuditLogs,
        data: (body) {
          final rows = listOf(body['items']);
          return RecordsTable(
            rows: rows,
            onTap: _showDetails,
            columns: [
              ColumnSpec(
                l10n.when,
                value: (r) => _moment(text(r, 'createdAt')) ?? '',
                emphasise: true,
              ),
              ColumnSpec(
                l10n.action,
                value: (r) => _actionLabel(text(r, 'action')),
              ),
              ColumnSpec(
                l10n.entity,
                value: (r) =>
                    '${text(r, 'entity')}'
                    '${text(r, 'entityId').isEmpty ? '' : ' · ${text(r, 'entityId').substring(0, 8)}'}',
              ),
              ColumnSpec(
                l10n.by,
                value: (r) => text(r, 'username', fallback: '—'),
              ),
              ColumnSpec('IP', value: (r) => text(r, 'ipAddress')),
            ],
          );
        },
      ),
    );
  }
}

/// `2026-10-07T09:15:00.000Z` → `2026-10-07 09:15`. Null for an empty value.
String? _moment(String value) {
  if (value.isEmpty) return null;
  final cleaned = value.replaceFirst('T', ' ');
  return cleaned.length >= 16 ? cleaned.substring(0, 16) : cleaned;
}


/// What the starter roles hold beyond the current starter policy. It reads
/// `/admin/roles-policy-check` (read only). The fix button removes exactly the
/// listed extra permissions from that one role, through the same call the roles
/// screen uses to save permissions, so it is audited like any other change.
