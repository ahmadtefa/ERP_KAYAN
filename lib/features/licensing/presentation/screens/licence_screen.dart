import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../app/router/app_router.dart';
import '../../../../app/theme/design_tokens.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../core/error/app_error_text.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../../data/licence_data_source.dart';
import '../providers/licence_providers.dart';

/// The licence: what this installation is licensed to do, and the one place a
/// key can be entered.
///
/// It is reachable while the licence is expired or suspended - that is the
/// point of it - so it must never depend on a business endpoint to render.
class LicenceScreen extends ConsumerStatefulWidget {
  const LicenceScreen({super.key});

  @override
  ConsumerState<LicenceScreen> createState() => _LicenceScreenState();
}

class _LicenceScreenState extends ConsumerState<LicenceScreen> {
  final _keyController = TextEditingController();
  final _maintenanceController = TextEditingController();
  String _operation = 'activation';
  bool _busy = false;
  String? _notice;
  List<Map<String, dynamic>>? _events;
  bool _maintenanceBusy = false;
  List<String> _maintenanceResult = const [];

  @override
  void dispose() {
    _keyController.dispose();
    _maintenanceController.dispose();
    super.dispose();
  }

  /// Applies a maintenance key to the one repair the issuer signed it for. The
  /// answer says what changed, and it is shown as it came: a repair that
  /// silently moved something would be worse than no repair.
  Future<void> _maintain() async {
    final key = _maintenanceController.text.trim();
    if (key.isEmpty) return;
    final ok = await confirmAction(
      context,
      title: 'إصلاح الترخيص',
      message:
          'الإصلاح ده هيعدّل بيانات الترخيص على الجهاز ده بمفتاح صيانة موقّع. '
          'هيتسجل في سجل الترخيص. تكمل؟',
    );
    if (!ok || !mounted) return;
    setState(() {
      _maintenanceBusy = true;
      _maintenanceResult = const [];
    });
    final result = await ref
        .read(licenceActionsProvider)
        .maintain('UPGRADE_LEGACY_ROW', key);
    if (!mounted) return;
    setState(() {
      _maintenanceBusy = false;
      if (result == null) {
        final error = ref.read(licenceActionsProvider).lastMaintenanceError;
        _maintenanceResult = [
          AppErrorMessageResolver(
            isArabic: Localizations.localeOf(context).languageCode == 'ar',
          ).resolve(error).businessMessage ??
              'مفتاح الصيانة غير صالح أو لا يسمح بهذا الإصلاح. / The maintenance key is not valid for this repair.',
        ];
      } else {
        final changes = result['changes'];
        _maintenanceResult = changes is List
            ? changes.map((line) => '$line').toList(growable: false)
            : const ['تم الإصلاح. / The repair was applied.'];
        _maintenanceController.clear();
      }
    });
  }

  /// Moves a licence onto this computer with the transfer key the supplier
  /// issued. It is offered beside the repair because it is the other thing a
  /// shop does when the machine changes - and it stays one path, the one the
  /// product already had, rather than a second way to do the same thing.
  Future<void> _transfer() async {
    final key = _maintenanceController.text.trim();
    if (key.isEmpty) return;
    final ok = await confirmAction(
      context,
      title: 'نقل الترخيص لجهاز جديد',
      message:
          'مفتاح النقل بينقل الترخيص من الجهاز القديم للجهاز ده. '
          'الجهاز القديم مش هيقدر يستخدم نفس الترخيص بعد كده. تكمل؟',
    );
    if (!ok || !mounted) return;
    setState(() {
      _maintenanceBusy = true;
      _maintenanceResult = const [];
    });
    final failure = await ref
        .read(licenceActionsProvider)
        .apply('transfer', key);
    if (!mounted) return;
    setState(() {
      _maintenanceBusy = false;
      _maintenanceResult = failure == null
          ? const ['تم نقل الترخيص للجهاز ده. / The licence was moved to this computer.']
          : [
              AppErrorMessageResolver(
                isArabic: Localizations.localeOf(context).languageCode == 'ar',
              ).resolve(failure).businessMessage ??
                  'مفتاح النقل غير صالح. / The transfer key is not valid.',
            ];
      if (failure == null) _maintenanceController.clear();
    });
  }

  Future<void> _apply() async {
    final l10n = context.l10n;
    final key = _keyController.text.trim();
    if (key.isEmpty) {
      showAppError(context, l10n.licenceKeyHint);
      return;
    }
    if (_operation == 'transfer') {
      final ok = await confirmAction(
        context,
        title: l10n.licenceOperationTransfer,
        message: l10n.licenceTransferConfirm,
      );
      if (!ok || !mounted) return;
    }
    setState(() {
      _busy = true;
      _notice = null;
    });
    final failure = await ref
        .read(licenceActionsProvider)
        .apply(_operation, key);
    if (!mounted) return;
    setState(() {
      _busy = false;
      if (failure == null) {
        _notice = _operation == 'company'
            ? (Localizations.localeOf(context).languageCode == 'ar'
                ? 'الترخيص صحيح ومصرّح لك بإضافة شركة. افتح الإعدادات ثم بيانات الشركة ثم «إضافة شركة».'
                : 'The licence is valid and you are authorised to add a company. Open Settings, Company details, then Add a company.')
            : _operation == 'activation'
                ? (Localizations.localeOf(context).languageCode == 'ar'
                    ? 'تم تفعيل الترخيص بنجاح. معرّف الترخيص وتاريخ الانتهاء ظاهران أدناه.'
                    : 'The licence was activated successfully. The licence id and expiry date are shown below.')
                : l10n.licenceApplied;
        _keyController.clear();
      }
    });
    if (failure != null) {
      showAppError(context, failure == 'EMPTY' ? l10n.licenceKeyHint : failure);
    }
  }

  Future<void> _confirmClock() async {
    setState(() {
      _busy = true;
      _notice = null;
    });
    final failure = await ref.read(licenceActionsProvider).confirmClock();
    if (!mounted) return;
    setState(() {
      _busy = false;
      if (failure == null) {
        _notice = context.l10n.licenceApplied;
      }
    });
    if (failure != null) showAppError(context, failure);
  }

  Future<void> _loadEvents() async {
    setState(() => _busy = true);
    try {
      final rows = await ref.read(licenceActionsProvider).events();
      if (!mounted) return;
      setState(() {
        _events = rows;
        _busy = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _busy = false);
      showAppError(context, error);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    ref.listen(licenceStatusProvider, (previous, next) {
      if (next.hasError && next.error != previous?.error) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) showAppError(context, next.error);
        });
      }
    });
    final statusAsync = ref.watch(licenceStatusProvider);

    return ModuleScaffold(
      title: l10n.licence,
      subtitle: l10n.licenceSubtitle,
      trailing: IconButton(
        tooltip: l10n.retry,
        icon: const Icon(Icons.refresh),
        onPressed: () => ref.invalidate(licenceStatusProvider),
      ),
      body: ListView(
        padding: AppSpacing.pagePadding,
        children: [
          if (statusAsync.isLoading && !statusAsync.hasValue)
            const Padding(
              padding: EdgeInsets.all(AppSpacing.xxl),
              child: LinearProgressIndicator(),
            )
          else if (statusAsync.hasError && !statusAsync.hasValue)
            _MessageCard(
              icon: Icons.error_outline,
              title: l10n.errorDialogTitle,
              body: presentErrorText(context, statusAsync.error),
              tone: _Tone.error,
            )
          else if (statusAsync.hasValue) ...[
            _StatusCard(status: statusAsync.value!),
            if (statusAsync.value!.expiringSoon) ...[
              const SizedBox(height: AppSpacing.lg),
              _MessageCard(
                icon: Icons.schedule,
                title: l10n.licenceDaysRemaining,
                body: l10n.licenceExpiringSoon,
                tone: _Tone.warning,
              ),
            ],
            if ((statusAsync.value!.state == 'ACTIVE' ||
                    statusAsync.value!.state == 'EXPIRED' ||
                    statusAsync.value!.state == 'SUSPENDED') &&
                (statusAsync.value!.clockState != 'OK' ||
                    statusAsync.value!.state == 'SUSPENDED')) ...[
              const SizedBox(height: AppSpacing.lg),
              _ClockCard(
                status: statusAsync.value!,
                busy: _busy,
                onConfirm: _confirmClock,
              ),
            ],
            const SizedBox(height: AppSpacing.lg),
            _RequestCodeCard(status: statusAsync.value!),
            const SizedBox(height: AppSpacing.lg),
            _ApplyCard(
              controller: _keyController,
              operation: _operation,
              busy: _busy,
              notice: _notice,
              canApply: statusAsync.value!.configured,
              onOperation: (value) => setState(() => _operation = value),
              onApply: _apply,
            ),
            if (ref.watch(currentUserProvider)?.isSuperAdmin == true) ...[
              const SizedBox(height: AppSpacing.lg),
              _MaintenanceCard(
                controller: _maintenanceController,
                busy: _maintenanceBusy,
                result: _maintenanceResult,
                onRepair: _maintain,
                onTransfer: _transfer,
              ),
            ],
            const SizedBox(height: AppSpacing.lg),
            _EventsCard(events: _events, busy: _busy, onLoad: _loadEvents),
            const SizedBox(height: AppSpacing.lg),
            const _BackupNote(),
            const SizedBox(height: AppSpacing.xxl),
          ],
        ],
      ),
    );
  }
}

enum _Tone { info, warning, error }

class _MessageCard extends StatelessWidget {
  const _MessageCard({
    required this.icon,
    required this.title,
    required this.body,
    required this.tone,
  });

  final IconData icon;
  final String title;
  final String body;
  final _Tone tone;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final color = switch (tone) {
      _Tone.error => scheme.error,
      _Tone.warning => scheme.tertiary,
      _Tone.info => scheme.primary,
    };
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icon, color: color),
            const SizedBox(width: AppSpacing.md),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title, style: Theme.of(context).textTheme.titleMedium),
                  const SizedBox(height: AppSpacing.xs),
                  Text(body),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _StatusCard extends StatelessWidget {
  const _StatusCard({required this.status});

  final LicenceStatus status;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final dateFormat = MaterialLocalizations.of(context).formatFullDate;

    final (label, colour) = switch (status.state) {
      'ACTIVE' => (l10n.licenceStateActive, theme.colorScheme.primary),
      'REVOKED' => (Localizations.localeOf(context).languageCode == 'ar' ? 'الترخيص ملغى' : 'Licence revoked', theme.colorScheme.error),
      'INVALID_STATUS' => (Localizations.localeOf(context).languageCode == 'ar' ? 'حالة الترخيص غير صالحة' : 'Invalid licence status', theme.colorScheme.error),
      'NOT_YET_VALID' => (Localizations.localeOf(context).languageCode == 'ar' ? 'لم يبدأ سريان الترخيص' : 'Licence not yet valid', theme.colorScheme.error),
      'EXPIRED' => (l10n.licenceStateExpired, theme.colorScheme.error),
      'SUSPENDED' => (l10n.licenceStateSuspended, theme.colorScheme.error),
      'WRONG_MACHINE' => (
        l10n.licenceStateWrongMachine,
        theme.colorScheme.error,
      ),
      _ => (l10n.licenceStateUnlicensed, theme.colorScheme.tertiary),
    };

    String date(DateTime? value) =>
        value == null ? l10n.notAvailable : dateFormat(value);

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.verified_user_outlined, color: colour),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    label,
                    style: theme.textTheme.titleLarge?.copyWith(color: colour),
                  ),
                ),
                Chip(
                  label: Text(
                    switch (status.enforcement) {
                      'enforce' => l10n.licenceEnforcementEnforce,
                      'off' => l10n.licenceEnforcementOff,
                      _ => l10n.licenceEnforcementWarn,
                    },
                  ),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.md),
            _Field(label: l10n.licenceMachineId, value: status.machineId),
            if (status.licenseId != null)
              _Field(
                label: l10n.licenceLicenceId,
                value: status.licenseId!,
              ),
            _Field(
              label: l10n.licenceExpiresAt,
              value: status.perpetual
                  ? l10n.licencePerpetual
                  : date(status.expiresAt),
            ),
            if (!status.perpetual && status.daysRemaining != null)
              _Field(
                label: l10n.licenceDaysRemaining,
                value: '${status.daysRemaining}',
              ),
            if (status.issuedAt != null)
              _Field(
                label: l10n.licenceIssuedAt,
                value: date(status.issuedAt),
              ),
            const Divider(height: AppSpacing.xxl),
            Text(l10n.licenceSeats, style: theme.textTheme.titleSmall),
            const SizedBox(height: AppSpacing.sm),
            Wrap(
              spacing: AppSpacing.lg,
              runSpacing: AppSpacing.sm,
              children: [
                _Stat(
                  label: l10n.licenceSeatsUsedLabel,
                  value: '${status.seatsUsed}',
                ),
                _Stat(
                  label: l10n.licenceSeatsLimitLabel,
                  value: status.seatLimit == 0 ? l10n.notAvailable : '${status.seatLimit}',
                ),
                _Stat(
                  label: l10n.licenceSeatsAvailableLabel,
                  value: status.availableSeats == null
                      ? l10n.notAvailable
                      : '${status.availableSeats}',
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            Text(
              l10n.licenceSeatsExplainer,
              style: theme.textTheme.bodySmall,
            ),
            if (status.publicKeyFingerprint == null) ...[
              const SizedBox(height: AppSpacing.md),
              _MessageCard(
                icon: Icons.key_off_outlined,
                title: l10n.licencePublicKey,
                body: l10n.licenceNotConfigured,
                tone: _Tone.error,
              ),
            ] else
              _Field(
                label: l10n.licencePublicKey,
                value: status.publicKeyFingerprint!,
              ),
          ],
        ),
      ),
    );
  }
}

class _Field extends StatelessWidget {
  const _Field({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.sm),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 180,
            child: Text(
              label,
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
          Expanded(
            child: SelectableText(
              value,
              style: Theme.of(context).textTheme.bodyMedium,
            ),
          ),
        ],
      ),
    );
  }
}

class _Stat extends StatelessWidget {
  const _Stat({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: theme.textTheme.bodySmall),
        Text(value, style: theme.textTheme.titleMedium),
      ],
    );
  }
}

class _RequestCodeCard extends StatelessWidget {
  const _RequestCodeCard({required this.status});

  final LicenceStatus status;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.qr_code, color: theme.colorScheme.primary),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    l10n.licenceRequestCode,
                    style: theme.textTheme.titleMedium,
                  ),
                ),
                IconButton(
                  tooltip: l10n.licenceCopy,
                  icon: const Icon(Icons.copy),
                  onPressed: () {
                    Clipboard.setData(
                      ClipboardData(text: status.requestCode),
                    );
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(
                        content: Text(l10n.licenceCopied),
                        duration: const Duration(seconds: 3),
                      ),
                    );
                  },
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            SelectableText(
              status.requestCode,
              style: theme.textTheme.bodySmall,
            ),
            const SizedBox(height: AppSpacing.sm),
            Text(
              l10n.licenceRequestCodeHint,
              style: theme.textTheme.bodySmall,
            ),
          ],
        ),
      ),
    );
  }
}

class _ApplyCard extends StatelessWidget {
  const _ApplyCard({
    required this.controller,
    required this.operation,
    required this.busy,
    required this.canApply,
    required this.onOperation,
    required this.onApply,
    this.notice,
  });

  final TextEditingController controller;
  final String operation;
  final bool busy;
  final bool canApply;
  final String? notice;
  final ValueChanged<String> onOperation;
  final VoidCallback onApply;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(l10n.licenceEnterKey, style: theme.textTheme.titleMedium),
            const SizedBox(height: AppSpacing.md),
            TextField(
              controller: controller,
              minLines: 2,
              maxLines: 4,
              enabled: !busy && canApply,
              decoration: InputDecoration(
                labelText: l10n.licenceEnterKey,
                hintText: l10n.licenceKeyHint,
                border: const OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: AppSpacing.md),
            Text(l10n.licenceOperation, style: theme.textTheme.bodySmall),
            const SizedBox(height: AppSpacing.sm),
            Wrap(
              spacing: AppSpacing.sm,
              runSpacing: AppSpacing.sm,
              children: [
                for (final entry in [
                  ('activation', l10n.licenceOperationActivation),
                  ('renewal', l10n.licenceOperationRenewal),
                  ('seats', l10n.licenceOperationSeats),
                  ('transfer', l10n.licenceOperationTransfer),
                  ('company', Localizations.localeOf(context).languageCode == 'ar' ? 'مفتاح شركة إضافية' : 'Extra company key'),
                ])
                  ChoiceChip(
                    label: Text(entry.$2),
                    selected: operation == entry.$1,
                    onSelected: busy || !canApply
                        ? null
                        : (_) => onOperation(entry.$1),
                  ),
              ],
            ),
            const SizedBox(height: AppSpacing.md),
            if (notice != null) ...[
              _MessageCard(
                icon: Icons.check_circle_outline,
                title: l10n.licenceApply,
                body: notice!,
                tone: _Tone.info,
              ),
              const SizedBox(height: AppSpacing.md),
            ],
            Align(
              alignment: AlignmentDirectional.centerEnd,
              child: FilledButton.icon(
                onPressed: busy || !canApply ? null : onApply,
                icon: const Icon(Icons.vpn_key_outlined),
                label: Text(l10n.licenceApply),
              ),
            ),
            if (!canApply) ...[
              const SizedBox(height: AppSpacing.sm),
              Text(
                l10n.licenceNotConfigured,
                style: theme.textTheme.bodySmall?.copyWith(
                  color: theme.colorScheme.error,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// A repair, not a key entry: the issuer signs a maintenance key for one
/// machine, for a few days, for a named repair. The shop pastes it here and the
/// product does the repair and says what it changed.
///
/// Only a super administrator sees this, because it changes the installation's
/// licence, and only the repairs the product knows how to do are offered.
class _MaintenanceCard extends StatelessWidget {
  const _MaintenanceCard({
    required this.controller,
    required this.busy,
    required this.result,
    required this.onRepair,
    required this.onTransfer,
  });

  final TextEditingController controller;
  final bool busy;
  final List<String> result;
  final VoidCallback onRepair;
  final VoidCallback onTransfer;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              arabic ? 'إصلاح الترخيص' : 'Repair the licence',
              style: theme.textTheme.titleMedium,
            ),
            const SizedBox(height: AppSpacing.sm),
            Text(
              arabic
                  ? 'لو الترخيص بقى «غير صالح» بعد تحديث، أو رفض نفس مفتاح التفعيل '
                      'لأنه مستخدم، الصق مفتاح الصيانة اللي وصلك من المورّد. '
                      'الإصلاح بيرجّع إثبات الترخيص الموجود في مكانه، ومش بيغيّر '
                      'رقم الترخيص ولا الجهاز ولا تاريخ الانتهاء.'
                  : 'If the licence became invalid after an update, or the same '
                      'activation key was refused as already used, paste the '
                      'maintenance key the supplier sent. The repair restores the '
                      'proof of the licence already on this computer; it does not '
                      'change its id, its machine or its end date.',
              style: theme.textTheme.bodySmall,
            ),
            const SizedBox(height: AppSpacing.md),
            TextField(
              controller: controller,
              minLines: 2,
              maxLines: 4,
              enabled: !busy,
              decoration: InputDecoration(
                labelText: arabic ? 'مفتاح الصيانة' : 'Maintenance key',
                hintText: 'KYNM1.…',
                border: const OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: AppSpacing.md),
            Row(
              children: [
                FilledButton.icon(
                  onPressed: busy ? null : onRepair,
                  icon: const Icon(Icons.build_outlined, size: 18),
                  label: Text(
                    arabic
                        ? 'ترقية الترخيص القديم في مكانه'
                        : 'Upgrade the old licence in place',
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                OutlinedButton.icon(
                  onPressed: busy ? null : onTransfer,
                  icon: const Icon(Icons.swap_horiz, size: 18),
                  label: Text(
                    arabic
                        ? 'نقل الترخيص لجهاز جديد'
                        : 'Move the licence to a new computer',
                  ),
                ),
                if (busy) ...[
                  const SizedBox(width: AppSpacing.md),
                  const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  ),
                ],
              ],
            ),
            for (final line in result) ...[
              const SizedBox(height: AppSpacing.sm),
              Text(line, style: theme.textTheme.bodySmall),
            ],
          ],
        ),
      ),
    );
  }
}

class _ClockCard extends StatelessWidget {
  const _ClockCard({
    required this.status,
    required this.busy,
    required this.onConfirm,
  });

  final LicenceStatus status;
  final bool busy;
  final VoidCallback onConfirm;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _MessageCard(
              icon: Icons.access_time,
              title: l10n.licenceClockTitle,
              body: status.clockNote ?? l10n.licenceClockWarning,
              tone: status.clockState == 'TAMPERED'
                  ? _Tone.error
                  : _Tone.warning,
            ),
            const SizedBox(height: AppSpacing.sm),
            Align(
              alignment: AlignmentDirectional.centerEnd,
              child: FilledButton.tonalIcon(
                onPressed: busy ? null : onConfirm,
                icon: const Icon(Icons.verified_outlined),
                label: Text(l10n.licenceConfirmClock),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _EventsCard extends StatelessWidget {
  const _EventsCard({
    required this.events,
    required this.busy,
    required this.onLoad,
  });

  final List<Map<String, dynamic>>? events;
  final bool busy;
  final VoidCallback onLoad;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final rows = events;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.history, color: theme.colorScheme.primary),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    l10n.licenceEvents,
                    style: theme.textTheme.titleMedium,
                  ),
                ),
                TextButton(
                  onPressed: busy ? null : onLoad,
                  child: Text(l10n.retry),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            if (rows == null)
              Text(l10n.licenceEventsEmpty, style: theme.textTheme.bodySmall)
            else if (rows.isEmpty)
              Text(l10n.licenceEventsEmpty, style: theme.textTheme.bodySmall)
            else
              for (final row in rows)
                ListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  title: Text(_eventLabel(context, '${row['type'] ?? ''}')),
                  subtitle: Localizations.localeOf(context).languageCode == 'ar' &&
                          !RegExp(r'[\u0600-\u06FF]').hasMatch('${row['detail'] ?? ''}')
                      ? null
                      : Text('${row['detail'] ?? ''}'),
                  trailing: Text(
                    '${row['occurredAt'] ?? ''}'.split('T').first,
                  ),
                ),
          ],
        ),
      ),
    );
  }
}

class _BackupNote extends ConsumerWidget {
  const _BackupNote();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // Shown only to someone the backup screen will accept (admin.backup).
    if (!(ref.watch(currentUserProvider)?.can('admin.backup') ?? false)) return const SizedBox.shrink();
    final l10n = context.l10n;
    return Card(
      child: ListTile(
        leading: const Icon(Icons.backup_outlined),
        title: Text(l10n.licenceOpenBackup),
        subtitle: Text(l10n.licenceBackupStillAvailable),
        trailing: const Icon(Icons.chevron_right),
        onTap: () => context.go(AppRoutes.backup),
      ),
    );
  }
}

/// The history shows each kind of event in the reader's language; the server's
/// own sentence is English, so in Arabic it is left out unless it is Arabic.
String _eventLabel(BuildContext context, String type) {
  final arabic = Localizations.localeOf(context).languageCode == 'ar';
  const labels = {
    'ACTIVATION': ['تفعيل الترخيص', 'Licence activated'],
    'RENEWAL': ['تجديد الترخيص', 'Licence renewed'],
    'SEATS': ['زيادة المقاعد', 'Seats increased'],
    'TRANSFER': ['نقل الترخيص إلى جهاز آخر', 'Licence transferred'],
    'COMPANY': ['إضافة شركة بمفتاح شركة', 'Company key applied'],
    'COMPANY_ACTIVATION': ['تفعيل ترخيص شركة', 'Company licence activated'],
    'CLOCK_WARNING': ['تحذير من ساعة الجهاز', 'Device clock warning'],
    'CLOCK_TAMPERED': ['اكتشاف تغيير في ساعة الجهاز', 'Device clock change detected'],
    'CLOCK_CONFIRMED': ['تأكيد ساعة الجهاز', 'Device clock confirmed'],
    'RESTORED_FROM_WATERMARK': ['استعادة العدادات بعد استعادة نسخة', 'Counters restored after a backup restore'],
  };
  final pair = labels[type];
  return pair == null ? type : pair[arabic ? 0 : 1];
}
