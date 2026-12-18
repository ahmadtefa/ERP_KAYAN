import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';

import '../../../operations/ops_auto_create.dart';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/router/draft_exit_guard.dart';
import '../../../../app/theme/design_tokens.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../core/image/company_logo_image.dart';
import '../../../../core/platform/browser_actions.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/form_sheet.dart';
import '../../../../shared/widgets/records_table.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../auth/presentation/widgets/user_photo.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../providers/admin_providers.dart';
import '../../../data/presentation/widgets/list_export_actions.dart';
import '../../../../core/text/search_text.dart';

part 'admin/users_tab.dart';
part 'admin/roles_tab.dart';
part 'admin/permissions_dialog.dart';
part 'admin/audit_tab.dart';
part 'admin/policy_check_dialog.dart';

/// Administration: the users, the roles, and what the audit trail recorded.
///
/// The three belong together because they answer one question — who may do
/// what, and who actually did it.
class AdminScreen extends ConsumerStatefulWidget {
  const AdminScreen({super.key, this.navigationKey});
  final ValueKey<String>? navigationKey;

  @override
  ConsumerState<AdminScreen> createState() => _AdminScreenState();
}

class _AdminScreenState extends ConsumerState<AdminScreen> {
  final _exitRelay = DraftExitRelay();
  late final DraftExitGuard _exitGuard;
  int _pendingActions = 0;
  void _actionStarted() => _pendingActions++;
  void _actionFinished() => _pendingActions--;
  Future<bool> _canLeave() =>
      _pendingActions > 0 ? Future.value(false) : _exitRelay.canLeave();

  @override
  void initState() {
    super.initState();
    _exitGuard = ref.read(draftExitGuardProvider);
    final key = widget.navigationKey;
    if (key != null) _exitGuard.register(key, _canLeave);
  }

  @override
  void dispose() {
    final key = widget.navigationKey;
    if (key != null) _exitGuard.unregister(key, _canLeave);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final user = ref.watch(currentUserProvider);
    final canUsers = user?.can('admin.users.manage') ?? false;
    final canRoles = user?.can('admin.roles.manage') ?? false;
    final canAudit = user?.can('admin.audit.read') ?? false;
    if (!canUsers && !canRoles && !canAudit) {
      final isArabic = Localizations.localeOf(context).languageCode == 'ar';
      return Center(
        child: Text(
          isArabic
              ? 'لا تملك صلاحية لأي قسم في الإدارة. اطلب من مدير النظام منحك الصلاحية المناسبة.'
              : 'You do not have access to any part of Administration. Ask the system administrator to give you the right access.',
          textAlign: TextAlign.center,
        ),
      );
    }
    return DefaultTabController(
      length: (canUsers ? 1 : 0) + (canRoles ? 1 : 0) + (canAudit ? 1 : 0),
      child: Column(
        children: [
          TabBar(
            tabs: [
              if (canUsers)
                Tab(text: l10n.users, icon: const Icon(Icons.person_outline)),
              if (canRoles)
                Tab(text: l10n.roles, icon: const Icon(Icons.badge_outlined)),
              if (canAudit)
                Tab(
                  text: l10n.auditTrail,
                  icon: const Icon(Icons.history_outlined),
                ),
            ],
          ),
          Expanded(
            child: TabBarView(
              children: [
                if (canUsers)
                  _UsersTab(
                    exitRelay: _exitRelay,
                    actionStarted: _actionStarted,
                    actionFinished: _actionFinished,
                  ),
                if (canRoles)
                  _RolesTab(
                    exitRelay: _exitRelay,
                    actionStarted: _actionStarted,
                    actionFinished: _actionFinished,
                  ),
                if (canAudit) const _AuditTab(),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

Set<String>? _permissionCodes(Object? value) {
  if (value is! List || value.any((item) => item is! String || item.isEmpty)) {
    return null;
  }
  return value.cast<String>().toSet();
}

// ═════════════════════════════════════════════════════════════ users
