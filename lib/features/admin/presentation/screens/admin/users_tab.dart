part of '../admin_screen.dart';

class _UsersTab extends ConsumerStatefulWidget {
  const _UsersTab({
    required this.exitRelay,
    required this.actionStarted,
    required this.actionFinished,
  });
  final DraftExitRelay exitRelay;
  final VoidCallback actionStarted, actionFinished;

  @override
  ConsumerState<_UsersTab> createState() => _UsersTabState();
}

class _UsersTabState extends ConsumerState<_UsersTab> {
  String _query = '';
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    opsRunAutoCreate(this, _edit);
  }

  /// The roles, as choices for the form. Read before the form opens so the
  /// dialog never appears empty.
  Future<List<FieldOption>> _roleOptions() async {
    // Read the locale before the await: the widget may be rebuilt meanwhile.
    final isArabic = Localizations.localeOf(context).languageCode == 'ar';
    final roles = await ref.read(rolesListProvider.future);
    final ids = [for (final role in roles) text(role, 'id')];
    if (ids.any((id) => id.isEmpty) || ids.toSet().length != ids.length) {
      throw const FormatException();
    }
    return [
      for (final role in roles)
        FieldOption(
          text(role, 'id'),
          '${text(role, 'code')} — '
          '${isArabic ? text(role, 'nameAr') : text(role, 'nameEn')}',
        ),
    ];
  }

  Future<List<FieldOption>> _branchOptions() async {
    final isArabic = Localizations.localeOf(context).languageCode == 'ar';
    final branches = await ref
        .read(apiClientProvider)
        .getList('/company/branches');
    final ids = [for (final branch in branches) text(branch, 'id')];
    if (ids.any((id) => id.isEmpty) || ids.toSet().length != ids.length) {
      throw const FormatException();
    }
    return [
      for (final branch in branches)
        FieldOption(
          text(branch, 'id'),
          '${text(branch, 'code')} — '
          '${isArabic ? text(branch, 'nameAr') : text(branch, 'nameEn')}',
        ),
    ];
  }

  Future<void> _edit({Json? existing}) async {
    final l10n = context.l10n;
    final isEdit = existing != null;
    List<FieldOption> roles;
    List<FieldOption> branches;
    try {
      final result = await Future.wait([_roleOptions(), _branchOptions()]);
      roles = result[0];
      branches = result[1];
    } catch (error) {
      if (mounted) showAppError(context, error);
      return;
    }
    if (!mounted) return;
    // The API returns `roles`, not `roleIds`. A missing initial selection
    // used to send [] on every edit and silently strip all existing roles.
    final rawRoles = existing?['roles'];
    final assigned = listOf(rawRoles);
    if (isEdit &&
        (rawRoles is! List ||
            rawRoles.length != assigned.length ||
            assigned.any((role) => text(role, 'id').isEmpty))) {
      // Never turn a malformed or incomplete response into a role removal.
      showAppError(context, const FormatException());
      return;
    }
    final roleIds = {for (final role in assigned) text(role, 'id')}.toList();
    final rawBranches = existing?['branches'];
    final assignedBranches = listOf(rawBranches);
    if (isEdit &&
        (rawBranches is! List ||
            rawBranches.length != assignedBranches.length ||
            assignedBranches.any((branch) => text(branch, 'id').isEmpty))) {
      showAppError(context, const FormatException());
      return;
    }
    final branchIds = {
      for (final branch in assignedBranches) text(branch, 'id'),
    }.toList();
    for (final branch in assignedBranches) {
      final id = text(branch, 'id');
      if (id.isNotEmpty && !branches.any((option) => option.value == id)) {
        branches.add(
          FieldOption(
            id,
            '${text(branch, 'code')} — '
            '${Localizations.localeOf(context).languageCode == 'ar' ? text(branch, 'nameAr') : text(branch, 'nameEn')} '
            '${Localizations.localeOf(context).languageCode == 'ar' ? '(غير متاح)' : '(unavailable)'}',
            enabled: false,
          ),
        );
      }
    }
    for (final role in assigned) {
      final id = text(role, 'id');
      if (id.isNotEmpty && !roles.any((option) => option.value == id)) {
        roles.add(
          FieldOption(
            id,
            '${text(role, 'code')} — ${text(role, 'nameEn')} '
            '${Localizations.localeOf(context).languageCode == 'ar' ? '(غير متاح)' : '(unavailable)'}',
            enabled: false,
          ),
        );
      }
    }

    final fields = <FieldSpec>[
      if (!isEdit)
        FieldSpec(
          'username',
          l10n.username,
          maxLength: 60,
          required: true,
          helper: l10n.usernameHelper,
         section: (Localizations.localeOf(context).languageCode == 'ar') ? 'بيانات الدخول' : 'Sign-in details'),
      FieldSpec('fullNameEn', l10n.fullNameEn, maxLength: 200, required: true, section: (Localizations.localeOf(context).languageCode == 'ar') ? 'بيانات المستخدم' : 'User details'),
      FieldSpec('fullNameAr', l10n.fullNameAr, maxLength: 200, required: true),
      FieldSpec('email', l10n.email, maxLength: 200, email: true),
      if (!isEdit)
        FieldSpec(
          'password',
          l10n.password,
          maxLength: 200,
          minLength: 12,
          required: true,
          helper: l10n.passwordHelper,
          obscure: true,
        ),
      FieldSpec(
        'roleIds',
        l10n.roles,
        kind: FieldKind.multiSelect,
        options: roles,
       section: (Localizations.localeOf(context).languageCode == 'ar') ? 'الصلاحيات والفروع' : 'Roles and branches'),
      FieldSpec(
        'branchIds',
        Localizations.localeOf(context).languageCode == 'ar'
            ? 'الفروع المسموح بها'
            : 'Assigned branches',
        kind: FieldKind.multiSelect,
        options: branches,
      ),
      if (isEdit) FieldSpec('isActive', l10n.active, kind: FieldKind.toggle),
    ];

    String? createdUserId;
    final values = await showFormSheet(
      context,
      exitRelay: widget.exitRelay,
      title: isEdit ? l10n.editUser : l10n.newUser,
      fields: fields,
      initial: {
        ...?existing,
        if (isEdit) 'roleIds': roleIds,
        'branchIds': branchIds,
      },
      onSubmit: (draft) async {
        try {
          final client = ref.read(apiClientProvider);
          final payload = Map<String, dynamic>.from(draft);
          final selected = (payload['roleIds'] as List).cast<String>().toSet();
          if (isEdit &&
              selected.length == roleIds.length &&
              selected.containsAll(roleIds)) {
            // Omission means unchanged on the server. This also avoids
            // overwriting a concurrent role change on a name-only edit.
            payload.remove('roleIds');
          } else if (isEdit) {
            payload['expectedRoleIds'] = roleIds;
          }
          final selectedBranches = (payload['branchIds'] as List)
              .cast<String>()
              .toSet();
          if (isEdit &&
              selectedBranches.length == branchIds.length &&
              selectedBranches.containsAll(branchIds)) {
            payload.remove('branchIds');
          }
          if (isEdit && payload['isActive'] == existing['isActive']) {
            payload.remove('isActive');
          }
          if (isEdit) {
            await client.patch('/admin/users/${existing['id']}', body: payload);
          } else {
            final created = await client.post('/admin/users', body: payload);
            createdUserId = created['id'] is String
                ? created['id'] as String
                : null;
          }
        } catch (error) {
          throw UncertainFormSubmission(error);
        } finally {
          if (mounted) ref.invalidate(usersListProvider);
        }
      },
    );
    if (values != null && mounted) {
      showMessage(context, l10n.createdSuccessfully);
      if (createdUserId != null) {
        final arabic = Localizations.localeOf(context).languageCode == 'ar';
        final choose = await showDialog<bool>(
          context: context,
          builder: (dialogContext) => AlertDialog(
            title: Text(arabic ? 'صورة المستخدم' : 'User photo'),
            content: Text(
              arabic
                  ? 'هل تريد إضافة صورة لهذا الحساب الآن؟'
                  : 'Add a photo to this account now?',
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(dialogContext, false),
                child: Text(l10n.cancel),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(dialogContext, true),
                child: Text(arabic ? 'اختيار صورة' : 'Choose photo'),
              ),
            ],
          ),
        );
        if (choose == true && mounted) {
          await _changePhoto({'id': createdUserId});
        }
      }
    }
  }

  Future<void> _changePhoto(Json row) async {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    try {
      final picked = await pickFile(
        extensions: ['.png', '.jpg', '.jpeg', '.webp'],
      );
      if (picked == null || !mounted) return;
      final image = await normalizeCompanyLogo(picked.bytes);
      if (!mounted) return;
      await ref
          .read(apiClientProvider)
          .post(
            '/admin/users/${row['id']}/photo',
            body: FormData.fromMap({
              'file': MultipartFile.fromBytes(
                image,
                filename: 'profile-photo.png',
              ),
            }),
          );
      if (mounted) {
        final current = ref.read(currentUserProvider);
        if (current?.id == text(row, 'id')) {
          // The shell observes the same keyed provider, so the visible image
          // changes immediately when an administrator edits their own photo.
          ref.invalidate(
            userPhotoProvider((
              companyId: current!.companyId,
              userId: current.id,
            )),
          );
        }
        showMessage(context, arabic ? 'تم حفظ الصورة.' : 'Photo saved.');
      }
    } catch (error) {
      if (mounted) showAppError(context, error);
    }
  }

  Future<void> _editExtraPermissions(Json row) async {
    final l10n = context.l10n;
    final selected = _permissionCodes(row['extraPermissions']);
    if (selected == null) {
      showAppError(context, const FormatException());
      return;
    }
    // What the person's roles already grant, so the boxes show it ticked.
    // A failed read stops here: an empty list would look like "no permissions".
    final Set<String> inherited;
    try {
      final data = await ref
          .read(apiClientProvider)
          .get('/admin/users/${row['id']}/effective-permissions');
      inherited = _permissionCodes(data['fromRoles']) ?? <String>{};
    } catch (error) {
      if (mounted) showAppError(context, error);
      return;
    }
    if (!mounted) return;
    final saved = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (context) => _PermissionsDialog(
        title: '${l10n.extraPermissions} — ${text(row, 'username')}',
        selected: selected,
        inherited: inherited,
        exitRelay: widget.exitRelay,
        onSubmit: (chosen) async {
          try {
            await ref
                .read(apiClientProvider)
                .patch(
                  '/admin/users/${row['id']}',
                  body: {
                    'extraPermissions': chosen.toList(growable: false),
                    'expectedExtraPermissions': selected.toList(
                      growable: false,
                    ),
                  },
                );
          } finally {
            if (mounted) ref.invalidate(usersListProvider);
          }
        },
      ),
    );
    if (saved == true && mounted) {
      showMessage(context, l10n.createdSuccessfully);
    }
  }

  /// The permissions this one person is explicitly refused.
  ///
  /// A deny is not the absence of a grant: it beats every role, which is the
  /// only way to stop one clerk posting when the whole finance role may.
  Future<void> _editDeniedPermissions(Json row) async {
    final l10n = context.l10n;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final selected = _permissionCodes(row['deniedPermissions']);
    if (selected == null) {
      showAppError(context, const FormatException());
      return;
    }
    final saved = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (context) => _PermissionsDialog(
        title:
            '${arabic ? 'الصلاحيات المرفوضة' : 'Denied permissions'} — ${text(row, 'username')}',
        selected: selected,
        exitRelay: widget.exitRelay,
        onSubmit: (chosen) async {
          try {
            await ref
                .read(apiClientProvider)
                .patch(
                  '/admin/users/${row['id']}',
                  body: {
                    'deniedPermissions': chosen.toList(growable: false),
                    'expectedDeniedPermissions': selected.toList(
                      growable: false,
                    ),
                  },
                );
          } finally {
            if (mounted) ref.invalidate(usersListProvider);
          }
        },
      ),
    );
    if (saved == true && mounted) {
      showMessage(context, l10n.createdSuccessfully);
    }
  }

  /// What the person can actually do today, after roles, grants and denies.
  ///
  /// Asked of the server rather than computed here: the screen must not be able
  /// to disagree with the guard that will refuse the request.
  Future<void> _showEffectivePermissions(Json row) async {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    try {
      final data = await ref
          .read(apiClientProvider)
          .get('/admin/users/${row['id']}/effective-permissions');
      final permissions =
          (data['permissions'] as List?)?.cast<String>() ?? const <String>[];
      final denied =
          (data['denied'] as List?)?.cast<String>() ?? const <String>[];
      final roles =
          (data['roles'] as List?)?.cast<String>() ?? const <String>[];
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: Text(
            '${arabic ? 'الصلاحيات الفعلية' : 'Effective permissions'} — ${text(row, 'username')}',
          ),
          content: SizedBox(
            width: 480,
            height: 420,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  arabic
                      ? '${permissions.length} صلاحية من ${roles.length} دور.'
                      : '${permissions.length} permission(s) from ${roles.length} role(s).',
                ),
                if (roles.isNotEmpty) ...[
                  const SizedBox(height: 6),
                  Text(
                    roles.join(' · '),
                    style: Theme.of(dialogContext).textTheme.bodySmall,
                  ),
                ],
                if (denied.isNotEmpty) ...[
                  const SizedBox(height: 6),
                  Text(
                    arabic
                        ? 'مرفوضة: ${denied.length}'
                        : 'Denied: ${denied.length}',
                    style: Theme.of(dialogContext).textTheme.bodySmall
                        ?.copyWith(
                          color: Theme.of(dialogContext).colorScheme.error,
                        ),
                  ),
                ],
                const Divider(),
                Expanded(
                  child: ListView(
                    children: [
                      for (final code in permissions)
                        ListTile(
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          leading: Icon(
                            denied.contains(code)
                                ? Icons.block_outlined
                                : Icons.check_circle_outline,
                            size: 18,
                          ),
                          title: Text(code),
                        ),
                    ],
                  ),
                ),
              ],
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
    } catch (error) {
      if (mounted) showAppError(context, error);
    }
  }

  Future<void> _changePassword(Json row) async {
    final l10n = context.l10n;
    final values = await showFormSheet(
      context,
      exitRelay: widget.exitRelay,
      title: '${l10n.changePassword} — ${text(row, 'username')}',
      fields: [
        FieldSpec(
          'password',
          l10n.password,
          maxLength: 200,
          minLength: 12,
          required: true,
          helper: l10n.passwordHelper,
          obscure: true,
        ),
      ],
      submitLabel: l10n.save,
      onSubmit: (draft) async {
        try {
          await ref
              .read(apiClientProvider)
              .post('/admin/users/${row['id']}/password', body: draft);
        } catch (error) {
          // A password response can be lost after sessions have been revoked.
          throw UncertainFormSubmission(error);
        } finally {
          if (mounted) ref.invalidate(usersListProvider);
        }
      },
    );
    if (values != null && mounted) showMessage(context, l10n.passwordChanged);
  }

  /// The badge the cashier scans at the till. The server keeps only its
  /// fingerprint; an empty field removes the badge and leaves the password
  /// alone.
  Future<void> _changeBadge(Json row) async {
    final l10n = context.l10n;
    final values = await showFormSheet(
      context,
      exitRelay: widget.exitRelay,
      title: '${l10n.changeBadge} — ${text(row, 'username')}',
      fields: [
        FieldSpec(
          'code',
          l10n.badge,
          maxLength: 64,
          helper: l10n.badgeHelper,
        ),
      ],
      submitLabel: l10n.save,
      onSubmit: (draft) async {
        final code = (draft['code'] ?? '').toString().trim();
        await ref
            .read(apiClientProvider)
            .put(
              '/admin/users/${row['id']}/badge',
              body: {'code': code.isEmpty ? null : code},
            );
      },
    );
    if (values == null || !mounted) return;
    final code = (values['code'] ?? '').toString().trim();
    final hadBadge = flag(row, 'hasBadge');
    // Clearing an empty field changes nothing, so it says nothing.
    if (code.isEmpty && !hadBadge) return;
    showMessage(context, code.isEmpty ? l10n.badgeCleared : l10n.badgeSet);
    ref.invalidate(usersListProvider);
  }

  Future<void> _toggleActive(Json row) async {
    final l10n = context.l10n;
    final isActive = flag(row, 'isActive', fallback: true);
    if (isActive) {
      final ok = await confirmAction(
        context,
        title: l10n.deactivate,
        message: l10n.confirmDeactivateUser,
        confirmLabel: l10n.deactivate,
        destructive: true,
      );
      if (!ok || !mounted) return;
    }

    final actionFinished = widget.actionFinished;
    widget.actionStarted();
    setState(() => _busy = true);
    try {
      final client = ref.read(apiClientProvider);
      if (isActive) {
        await client.post('/admin/users/${row['id']}/deactivate');
      } else {
        await client.patch(
          '/admin/users/${row['id']}',
          body: {'isActive': true},
        );
      }
      if (mounted) showMessage(context, l10n.createdSuccessfully);
    } catch (error) {
      if (mounted) showAppError(context, error);
    } finally {
      if (mounted) {
        // A failed response can follow a committed status change.
        ref.invalidate(usersListProvider);
        setState(() => _busy = false);
      }
      actionFinished();
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final async = ref.watch(usersListProvider);
    final isArabic = Localizations.localeOf(context).languageCode == 'ar';
    // The user form and the permission dialogs read the roles list and the
    // permission catalogue, which belong to the roles permission.
    final canRoles = ref.watch(currentUserProvider)?.can('admin.roles.manage') ?? false;
    // A badge signs a cashier in at a till, so it needs the same permission as
    // a password. A button that is always refused is worse than no button.
    final canPassword =
        ref.watch(currentUserProvider)?.can('admin.users.password') ?? false;

    return ModuleScaffold(
      title: l10n.users,
      actions: const [ListExportActions(list: 'users')],
      trailing: Row(
        children: [
          SearchField(
            hint: l10n.searchUsers,
            onChanged: (value) => setState(() => _query = value.trim()),
          ),
          if (canRoles) ...[
            const SizedBox(width: 12),
            FilledButton.icon(
              onPressed: _busy ? null : () => _edit(),
              icon: const Icon(Icons.person_add_alt),
              label: Text(l10n.newUser),
            ),
          ],
        ],
      ),
      body: AsyncStateView<List<Json>>(
        value: async,
        onRetry: () => ref.read(usersListProvider.notifier).reload(),
        isEmpty: (rows) => _filter(rows).isEmpty,
        emptyMessage: l10n.noUsers,
        data: (rows) => RecordsTable(
          rows: _filter(rows),
          columns: [
            ColumnSpec(
              l10n.username,
              value: (r) => text(r, 'username'),
              emphasise: true,
            ),
            ColumnSpec(l10n.fullNameEn, value: (r) => text(r, 'fullNameEn')),
            ColumnSpec(l10n.fullNameAr, value: (r) => text(r, 'fullNameAr')),
            ColumnSpec(
              l10n.roles,
              value: (r) => listOf(r['roles'])
                  .map(
                    (role) => isArabic
                        ? text(role, 'nameAr', fallback: text(role, 'code'))
                        : text(role, 'code'),
                  )
                  .join('، '),
            ),
            ColumnSpec(
              l10n.lastLogin,
              value: (r) => _moment(text(r, 'lastLoginAt')) ?? l10n.never,
            ),
            ColumnSpec(
              l10n.status,
              value: (r) => _status(r),
              tone: (r) => !flag(r, 'isActive', fallback: true)
                  ? AppTone.neutral
                  : flag(r, 'isSuperAdmin')
                  ? AppTone.info
                  : AppTone.success,
            ),
          ],
          actions: (row) => [
            IconButton(
              tooltip: isArabic ? 'تغيير الصورة' : 'Change photo',
              icon: const Icon(Icons.photo_camera_outlined, size: 20),
              onPressed: _busy ? null : () => _changePhoto(row),
            ),
            if (canRoles)
            IconButton(
              tooltip: l10n.extraPermissions,
              icon: const Icon(Icons.rule_outlined, size: 20),
              onPressed: _busy ? null : () => _editExtraPermissions(row),
            ),
            if (canRoles)
            IconButton(
              tooltip: l10n.edit,
              icon: const Icon(Icons.edit_outlined, size: 20),
              onPressed: _busy ? null : () => _edit(existing: row),
            ),
            if (canRoles)
            IconButton(
              tooltip: 'الصلاحيات المرفوضة / Denied permissions',
              icon: const Icon(Icons.block_outlined, size: 20),
              onPressed: _busy ? null : () => _editDeniedPermissions(row),
            ),
            IconButton(
              tooltip: 'الصلاحيات الفعلية / Effective permissions',
              icon: const Icon(Icons.visibility_outlined, size: 20),
              onPressed: _busy ? null : () => _showEffectivePermissions(row),
            ),
            if (canPassword)
            IconButton(
              key: Key('password-${row['id']}'),
              tooltip: l10n.changePassword,
              icon: const Icon(Icons.key_outlined, size: 20),
              onPressed: _busy ? null : () => _changePassword(row),
            ),
            if (canPassword)
            IconButton(
              key: Key('badge-${row['id']}'),
              tooltip: l10n.changeBadge,
              icon: const Icon(Icons.badge_outlined, size: 20),
              onPressed: _busy ? null : () => _changeBadge(row),
            ),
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
        ),
      ),
    );
  }

  String _status(Json row) {
    final l10n = context.l10n;
    if (!flag(row, 'isActive', fallback: true)) return l10n.inactive;
    if (flag(row, 'isSuperAdmin')) return l10n.superAdmin;
    return l10n.active;
  }

  List<Json> _filter(List<Json> rows) {
    if (_query.isEmpty) return rows;
    final needle = _query.toLowerCase();
    return rows
        .where(
          (r) =>
              text(r, 'username').containsSearch(needle) ||
              text(r, 'fullNameEn').containsSearch(needle) ||
              text(r, 'fullNameAr').contains(_query),
        )
        .toList(growable: false);
  }
}

// ═════════════════════════════════════════════════════════════ roles
