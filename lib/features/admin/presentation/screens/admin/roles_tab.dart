part of '../admin_screen.dart';

class _RolesTab extends ConsumerStatefulWidget {
  const _RolesTab({
    required this.exitRelay,
    required this.actionStarted,
    required this.actionFinished,
  });
  final DraftExitRelay exitRelay;
  final VoidCallback actionStarted, actionFinished;

  @override
  ConsumerState<_RolesTab> createState() => _RolesTabState();
}

class _RolesTabState extends ConsumerState<_RolesTab> {
  bool _busy = false;

  static const _categories = <FieldOption>[
    FieldOption('MANAGEMENT', 'الإدارة / Management'),
    FieldOption('FINANCE', 'المالية / Finance'),
    FieldOption('SALES', 'المبيعات / Sales'),
    FieldOption('PURCHASING', 'المشتريات / Purchasing'),
    FieldOption('INVENTORY', 'المخازن / Inventory'),
    FieldOption('CASH', 'الخزينة والبنوك / Cash & banks'),
    FieldOption('AUDIT', 'المراجعة والتقارير / Audit'),
    FieldOption('CUSTOM', 'مخصص / Custom'),
  ];

  /// Creates a role from another role's permissions, without its users.
  Future<void> _clone(Json source) async {
    final l10n = context.l10n;
    final values = await showFormSheet(
      context,
      exitRelay: widget.exitRelay,
      title: '${l10n.newRole} — ${text(source, 'code')}',
      fields: [
        FieldSpec(
          'code',
          l10n.roleCode,
          maxLength: 40,
          required: true,
          helper: '${text(source, 'code')}_COPY',
        ),
        FieldSpec('nameEn', l10n.fullNameEn, maxLength: 200, required: true),
        FieldSpec('nameAr', l10n.fullNameAr, maxLength: 200, required: true),
      ],
      initial: {
        'code': '${text(source, 'code')}_COPY',
        'nameEn': '${text(source, 'nameEn')} (copy)',
        'nameAr': '${text(source, 'nameAr')} (نسخة)',
      },
      onSubmit: (draft) async {
        try {
          await ref
              .read(apiClientProvider)
              .post(
                '/admin/roles',
                body: {...draft, 'copyFromRoleId': text(source, 'id')},
              );
        } catch (error) {
          throw UncertainFormSubmission(error);
        } finally {
          if (mounted) ref.invalidate(rolesListProvider);
        }
      },
    );
    if (values != null && mounted) {
      showMessage(context, l10n.createdSuccessfully);
    }
  }

  /// Read-only check of the starter roles against the current starter policy,
  /// with a one-press fix for each role. Nothing changes until the owner presses it.
  Future<void> _policyCheck() async {
    await showDialog<void>(
      context: context,
      builder: (_) => const _PolicyCheckDialog(),
    );
    if (mounted) ref.invalidate(rolesListProvider);
  }

  /// Disables a role without removing it: its holders keep it, it grants
  /// nothing, and switching it back on restores exactly what it was.
  Future<void> _toggleActive(Json role) async {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final active = flag(role, 'isActive');
    final ok = await confirmAction(
      context,
      title: active
          ? (arabic ? 'تعطيل الدور' : 'Disable role')
          : (arabic ? 'تفعيل الدور' : 'Enable role'),
      message: active
          ? (arabic
                ? 'سيبقى الدور مع مستخدميه، لكنه لن يمنح أي صلاحية حتى يعاد تفعيله.'
                : 'The role keeps its users but grants nothing until it is enabled again.')
          : (arabic
                ? 'سيعود الدور لمنح صلاحياته كما كانت.'
                : 'The role will grant its permissions again as before.'),
      confirmLabel: active
          ? (arabic ? 'تعطيل' : 'Disable')
          : (arabic ? 'تفعيل' : 'Enable'),
      destructive: active,
    );
    if (!ok || !mounted) return;
    setState(() => _busy = true);
    try {
      await ref
          .read(apiClientProvider)
          .patch('/admin/roles/${role['id']}', body: {'isActive': !active});
      if (mounted) ref.invalidate(rolesListProvider);
    } catch (error) {
      if (mounted) showAppError(context, error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _edit({Json? existing}) async {
    final l10n = context.l10n;
    final isEdit = existing != null;
    final values = await showFormSheet(
      context,
      exitRelay: widget.exitRelay,
      title: isEdit ? l10n.editRole : l10n.newRole,
      fields: [
        if (!isEdit)
          FieldSpec('code', l10n.roleCode, maxLength: 40, required: true),
        FieldSpec('nameEn', l10n.fullNameEn, maxLength: 200, required: true),
        FieldSpec('nameAr', l10n.fullNameAr, maxLength: 200, required: true),
        FieldSpec(
          'descriptionEn',
          'Description (English)',
          maxLength: 500,
          kind: FieldKind.multiline,
        ),
        FieldSpec(
          'descriptionAr',
          'الوصف (بالعربية)',
          maxLength: 500,
          kind: FieldKind.multiline,
        ),
        FieldSpec(
          'category',
          'المجموعة / Category',
          maxLength: 20,
          kind: FieldKind.select,
          options: _categories,
        ),
      ],
      initial: existing,
      onSubmit: (draft) async {
        try {
          final client = ref.read(apiClientProvider);
          if (isEdit) {
            await client.patch('/admin/roles/${existing['id']}', body: draft);
          } else {
            await client.post('/admin/roles', body: draft);
          }
        } catch (error) {
          throw UncertainFormSubmission(error);
        } finally {
          if (mounted) {
            ref.invalidate(rolesListProvider);
            ref.invalidate(usersListProvider);
          }
        }
      },
    );
    if (values != null && mounted) {
      showMessage(context, l10n.createdSuccessfully);
    }
  }

  Future<void> _choosePermissions(Json role) async {
    final l10n = context.l10n;
    final selected = _permissionCodes(role['permissions']);
    if (selected == null) {
      showAppError(context, const FormatException());
      return;
    }
    final saved = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (context) => _PermissionsDialog(
        title:
            '${l10n.setPermissions} — '
            '${Localizations.localeOf(context).languageCode == 'ar' ? text(role, 'nameAr') : text(role, 'nameEn')}',
        selected: selected,
        exitRelay: widget.exitRelay,
        onSubmit: (chosen) async {
          try {
            await ref
                .read(apiClientProvider)
                .post(
                  '/admin/roles/${role['id']}/permissions',
                  body: {
                    'permissions': chosen.toList(growable: false),
                    'expectedPermissions': selected.toList(growable: false),
                  },
                );
          } finally {
            if (mounted) {
              ref.invalidate(rolesListProvider);
              ref.invalidate(usersListProvider);
            }
          }
        },
      ),
    );
    if (saved == true && mounted) {
      showMessage(context, l10n.createdSuccessfully);
    }
  }

  Future<void> _remove(Json role) async {
    final l10n = context.l10n;
    final ok = await confirmAction(
      context,
      title: l10n.deleteRole,
      message: l10n.confirmDeleteRole,
      confirmLabel: l10n.deleteRole,
      destructive: true,
    );
    if (!ok || !mounted) return;

    final actionFinished = widget.actionFinished;
    widget.actionStarted();
    setState(() => _busy = true);
    try {
      await ref.read(apiClientProvider).delete('/admin/roles/${role['id']}');
      if (mounted) showMessage(context, l10n.createdSuccessfully);
    } catch (error) {
      if (mounted) showAppError(context, error);
    } finally {
      if (mounted) {
        ref.invalidate(rolesListProvider);
        ref.invalidate(usersListProvider);
        setState(() => _busy = false);
      }
      actionFinished();
    }
  }

  static String _categoryLabel(String category) {
    switch (category) {
      case 'MANAGEMENT':
        return 'الإدارة / Management';
      case 'FINANCE':
        return 'المالية / Finance';
      case 'SALES':
        return 'المبيعات / Sales';
      case 'PURCHASING':
        return 'المشتريات / Purchasing';
      case 'INVENTORY':
        return 'المخازن / Inventory';
      case 'CASH':
        return 'الخزينة / Cash';
      case 'AUDIT':
        return 'المراجعة / Audit';
      default:
        return 'مخصص / Custom';
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final async = ref.watch(rolesListProvider);

    return ModuleScaffold(
      title: l10n.roles,
      actions: const [ListExportActions(list: 'roles')],
      trailing: Row(
        children: [
          IconButton(
            tooltip: l10n.refresh,
            onPressed: _busy
                ? null
                : () => ref.read(rolesListProvider.notifier).reload(),
            icon: const Icon(Icons.refresh),
          ),
          IconButton(
            tooltip: Localizations.localeOf(context).languageCode == 'ar'
                ? 'فحص صلاحيات الأدوار الأساسية'
                : 'Check the starter roles\' permissions',
            onPressed: _busy ? null : _policyCheck,
            icon: const Icon(Icons.fact_check_outlined),
          ),
          const SizedBox(width: 4),
          FilledButton.icon(
            onPressed: _busy ? null : () => _edit(),
            icon: const Icon(Icons.add),
            label: Text(l10n.newRole),
          ),
        ],
      ),
      body: AsyncStateView<List<Json>>(
        value: async,
        onRetry: () => ref.read(rolesListProvider.notifier).reload(),
        isEmpty: (rows) => rows.isEmpty,
        emptyMessage: l10n.noRoles,
        data: (rows) => RecordsTable(
          rows: rows,
          columns: [
            ColumnSpec(
              l10n.roleCode,
              value: (r) => text(r, 'code'),
              emphasise: true,
            ),
            ColumnSpec(l10n.fullNameEn, value: (r) => text(r, 'nameEn')),
            ColumnSpec(l10n.fullNameAr, value: (r) => text(r, 'nameAr')),
            ColumnSpec(
              l10n.permissions,
              numeric: true,
              value: (r) {
                final permissions = _permissionCodes(r['permissions']);
                return permissions == null ? '—' : '${permissions.length}';
              },
            ),
            ColumnSpec(
              'المستخدمون / Users',
              numeric: true,
              value: (r) {
                final count = r['userCount'];
                return count is num ? '$count' : '—';
              },
            ),
            ColumnSpec(
              'المجموعة / Group',
              value: (r) => _categoryLabel(text(r, 'category')),
            ),
            ColumnSpec(
              l10n.status,
              value: (r) => !flag(r, 'isActive')
                  ? (Localizations.localeOf(context).languageCode == 'ar'
                        ? 'معطّل'
                        : 'Disabled')
                  : flag(r, 'isSystem')
                  ? l10n.systemRole
                  : l10n.customRole,
              tone: (r) => !flag(r, 'isActive')
                  ? AppTone.warning
                  : flag(r, 'isSystem')
                  ? AppTone.neutral
                  : AppTone.info,
            ),
          ],
          actions: (row) => [
            IconButton(
              tooltip: flag(row, 'isSystem')
                  ? l10n.permissionsNote
                  : l10n.setPermissions,
              icon: const Icon(Icons.rule_outlined, size: 20),
              onPressed: _busy ? null : () => _choosePermissions(row),
            ),
            IconButton(
              tooltip: l10n.edit,
              icon: const Icon(Icons.edit_outlined, size: 20),
              onPressed: _busy || flag(row, 'isSystem')
                  ? null
                  : () => _edit(existing: row),
            ),
            IconButton(
              tooltip: 'نسخ الدور / Copy role',
              icon: const Icon(Icons.copy_all_outlined, size: 20),
              onPressed: _busy ? null : () => _clone(row),
            ),
            IconButton(
              tooltip: flag(row, 'isActive')
                  ? 'تعطيل / Disable'
                  : 'تفعيل / Enable',
              icon: Icon(
                flag(row, 'isActive')
                    ? Icons.pause_circle_outline
                    : Icons.play_circle_outline,
                size: 20,
              ),
              onPressed: _busy || text(row, 'code') == 'ADMIN'
                  ? null
                  : () => _toggleActive(row),
            ),
            IconButton(
              tooltip: l10n.deleteRole,
              icon: const Icon(Icons.delete_outline, size: 20),
              onPressed: _busy || flag(row, 'isSystem')
                  ? null
                  : () => _remove(row),
            ),
          ],
        ),
      ),
    );
  }
}

/// Picks permissions from the catalogue the server publishes, grouped by the
/// module each permission belongs to.
