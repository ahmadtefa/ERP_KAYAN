import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../core/platform/browser_actions.dart';
import '../../../../core/platform/picked_file.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../providers/plugins_providers.dart';

/// Where the owner installs, enables and removes add-ons.
///
/// Every action here is the owner's, not a company permission: installing
/// software on this program is a decision about the machine, and the server
/// refuses anyone else. The screen reads that refusal from the server rather
/// than deciding it, so a hidden button and a refused request can never
/// disagree about who may do what.
class PluginsAdminScreen extends ConsumerStatefulWidget {
  const PluginsAdminScreen({super.key, this.navigationKey});

  final Key? navigationKey;

  @override
  ConsumerState<PluginsAdminScreen> createState() => _PluginsAdminScreenState();
}

class _PluginsAdminScreenState extends ConsumerState<PluginsAdminScreen> {
  bool _busy = false;

  @override
  Widget build(BuildContext context) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final user = ref.watch(currentUserProvider);
    final isOwner = user?.isSuperAdmin == true;
    return ModuleScaffold(
      key: widget.navigationKey,
      title: arabic ? 'إدارة الإضافات' : 'Add-ons',
      eyebrow: arabic ? 'الإضافات' : 'Add-ons',
      subtitle: arabic
          ? 'كل إضافة بتتركب لوحدها على البرنامج، وبتتفعّل لشركة بمفتاحها. بيانات كل إضافة منفصلة عن بيانات البرنامج.'
          : 'Each add-on is installed on its own and enabled per company with its key. Its data is kept apart from the program data.',
      actions: [
        if (isOwner)
          FilledButton.icon(
            onPressed: _busy ? null : _install,
            icon: const Icon(Icons.upload_file_outlined),
            label: Text(arabic ? 'تركيب إضافة' : 'Install add-on'),
          ),
      ],
      body: !isOwner
          ? EmptyView(
              icon: Icons.lock_outline,
              message: arabic
                  ? 'تركيب الإضافات أو إزالتها أو تفعيلها من صلاحيات صاحب البرنامج فقط.'
                  : 'Installing, removing and enabling add-ons is reserved for the program owner.',
            )
          : AsyncStateView<List<Json>>(
              value: ref.watch(pluginAdminListProvider),
              isEmpty: (rows) => rows.isEmpty,
              emptyMessage: arabic
                  ? 'مفيش إضافات مركبة على البرنامج. ابدأ بـ«تركيب إضافة» واختار ملف الإضافة اللي وصلك من المورّد.'
                  : 'No add-ons are installed. Start with "Install add-on" and choose the package from your supplier.',
              onRetry: () => ref.invalidate(pluginAdminListProvider),
              data: (rows) => ListView.separated(
                padding: const EdgeInsets.all(AppSpacing.xl),
                itemCount: rows.length,
                separatorBuilder: (_, index) => const SizedBox(height: AppSpacing.md),
                itemBuilder: (context, index) => _AddOnCard(
                  plugin: rows[index],
                  busy: _busy,
                  onActivate: () => _activate(rows[index]),
                  onDeactivate: (companyId) => _deactivate(rows[index], companyId),
                  onRemove: () => _remove(rows[index]),
                ),
              ),
            ),
    );
  }

  Future<void> _run(Future<void> Function() action) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await action();
    } on Object catch (error) {
      if (mounted) showMessage(context, error, error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _install() async {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    PickedFile? picked;
    try {
      picked = await pickFile(extensions: ['.kplugin']);
    } on Object catch (error) {
      if (mounted) showMessage(context, error, error: true);
      return;
    }
    if (picked == null || !mounted) return;
    final packageBase64 = base64Encode(picked.bytes);

    await _run(() async {
      final data = ref.read(pluginsDataSourceProvider);
      final inspected = await data.inspect(packageBase64);
      if (!mounted) return;
      final manifest = inspected['manifest'] is Map
          ? Map<String, dynamic>.from(inspected['manifest'] as Map)
          : <String, dynamic>{};
      final compatible = inspected['compatible'] == true;
      final problem = asString(inspected['problem']);

      final proceed = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(arabic ? 'تركيب الإضافة' : 'Install add-on'),
          content: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 460),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                _line(arabic ? 'الاسم' : 'Name', text(manifest, 'nameAr', fallback: picked!.name)),
                _line(arabic ? 'الإصدار' : 'Version', text(manifest, 'version')),
                _line(arabic ? 'يحتاج برنامج' : 'Needs program', text(manifest, 'coreMin')),
                _line(
                  arabic ? 'شاشات' : 'Screens',
                  '${(manifest['screens'] is List) ? (manifest['screens'] as List).length : 0}',
                ),
                _line(
                  arabic ? 'صلاحيات' : 'Permissions',
                  '${(manifest['permissions'] is List) ? (manifest['permissions'] as List).length : 0}',
                ),
                if (manifest['requires'] is List && (manifest['requires'] as List).isNotEmpty)
                  _line(arabic ? 'يعتمد على' : 'Requires', (manifest['requires'] as List).join('، ')),
                if (!compatible && problem != null) ...[
                  const SizedBox(height: AppSpacing.md),
                  Text(
                    problem,
                    style: TextStyle(color: Theme.of(context).colorScheme.error),
                  ),
                ],
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: Text(context.l10n.cancel),
            ),
            if (compatible)
              FilledButton(
                onPressed: () => Navigator.of(context).pop(true),
                child: Text(arabic ? 'تركيب' : 'Install'),
              ),
          ],
        ),
      );
      if (proceed != true || !mounted) return;

      final result = await data.install(packageBase64);
      if (!mounted) return;
      refreshPluginScreens(ref);
      final applied = result['applied'] is List ? (result['applied'] as List).length : 0;
      showMessage(
        context,
        arabic
            ? 'تم تركيب الإضافة ${text(manifest, 'nameAr')} — ${text(manifest, 'version')}، واتطبّق ${applied == 0 ? 'مفيش' : '$applied'} تحديث على قاعدة بياناتها.'
            : 'Installed ${text(manifest, 'nameEn', fallback: text(manifest, 'nameAr'))} — ${text(manifest, 'version')}.',
      );
    });
  }

  Future<void> _activate(Json plugin) async {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final companyController = TextEditingController(
      text: ref.read(currentUserProvider)?.companyId ?? '',
    );
    final keyController = TextEditingController();
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(arabic ? 'تفعيل ${text(plugin, 'nameAr')}' : 'Enable add-on'),
        content: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 460),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(
                controller: companyController,
                decoration: InputDecoration(
                  labelText: arabic ? 'رقم الشركة' : 'Company id',
                ),
              ),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: keyController,
                maxLines: 3,
                minLines: 2,
                decoration: InputDecoration(
                  labelText: arabic ? 'مفتاح التفعيل' : 'Activation key',
                  hintText: 'KYNP1...',
                ),
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: Text(context.l10n.cancel),
          ),
          FilledButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: Text(arabic ? 'تفعيل' : 'Enable'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    final companyId = companyController.text.trim();
    final key = keyController.text.trim();
    if (companyId.isEmpty || key.isEmpty) {
      showMessage(
        context,
        arabic ? 'رقم الشركة ومفتاح التفعيل مطلوبين.' : 'Company id and key are both required.',
        error: true,
      );
      return;
    }
    await _run(() async {
      await ref.read(pluginsDataSourceProvider).activate(text(plugin, 'id'), companyId, key);
      if (!mounted) return;
      refreshPluginScreens(ref);
      showMessage(
        context,
        arabic
            ? 'تم تفعيل ${text(plugin, 'nameAr')} للشركة ${companyId.slice()}، وشاشاتها ظهرت في القائمة.'
            : 'Add-on enabled for ${companyId.slice()}.',
      );
    });
  }

  Future<void> _deactivate(Json plugin, String companyId) async {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final ok = await confirmAction(
      context,
      title: arabic ? 'إيقاف الإضافة' : 'Stop add-on',
      message: arabic
          ? 'هيتوقف ${text(plugin, 'nameAr')} للشركة ${companyId.slice()}، وشاشاته هتختفي من القائمة. بياناته مش هتتأثر وهترجع زي ما هي لو فعّلته تاني.'
          : 'The add-on stops for this company and its screens disappear. Its data is untouched.',
      confirmLabel: arabic ? 'إيقاف' : 'Stop',
      destructive: true,
    );
    if (!ok || !mounted) return;
    await _run(() async {
      await ref.read(pluginsDataSourceProvider).deactivate(text(plugin, 'id'), companyId);
      if (!mounted) return;
      refreshPluginScreens(ref);
      showMessage(context, arabic ? 'تم إيقاف الإضافة لهذه الشركة.' : 'Add-on stopped for this company.');
    });
  }

  Future<void> _remove(Json plugin) async {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final choice = await showDialog<bool?>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(arabic ? 'إزالة ${text(plugin, 'nameAr')}' : 'Remove add-on'),
        content: Text(
          arabic
              ? 'الإزالة بتشيل كود الإضافة وشاشاتها من البرنامج. بياناتها في قاعدة بيانات منفصلة: '
                    'سيبها لو ممكن ترجع الإضافة تاني، أو احذفها لو مش هتحتاجها.'
              : 'Removing takes the add-on code and screens off the program. Its data lives in its own schema.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(null),
            child: Text(context.l10n.cancel),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: Text(arabic ? 'إزالة والاحتفاظ بالبيانات' : 'Remove, keep data'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: Theme.of(context).colorScheme.error,
              foregroundColor: Theme.of(context).colorScheme.onError,
            ),
            onPressed: () => Navigator.of(context).pop(true),
            child: Text(arabic ? 'إزالة وحذف البيانات' : 'Remove and delete data'),
          ),
        ],
      ),
    );
    if (choice == null || !mounted) return;
    await _run(() async {
      await ref.read(pluginsDataSourceProvider).remove(text(plugin, 'id'), dropData: choice);
      if (!mounted) return;
      refreshPluginScreens(ref);
      showMessage(
        context,
        choice
            ? (arabic ? 'تمت إزالة الإضافة وحذف بياناتها.' : 'Add-on removed and its data deleted.')
            : (arabic ? 'تمت إزالة الإضافة والبيانات محفوظة.' : 'Add-on removed, data kept.'),
      );
    });
  }

  Widget _line(String label, String value) => Padding(
    padding: const EdgeInsets.only(bottom: AppSpacing.xs),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SizedBox(
          width: 110,
          child: Text(
            label,
            style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant),
          ),
        ),
        Expanded(child: Text(value)),
      ],
    ),
  );
}

class _AddOnCard extends StatelessWidget {
  const _AddOnCard({
    required this.plugin,
    required this.busy,
    required this.onActivate,
    required this.onDeactivate,
    required this.onRemove,
  });

  final Json plugin;
  final bool busy;
  final VoidCallback onActivate;
  final void Function(String companyId) onDeactivate;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final companies = plugin['companies'] is List
        ? [for (final row in plugin['companies'] as List) if (row is Map) Map<String, dynamic>.from(row)]
        : const <Json>[];
    final requires = plugin['requires'] is List
        ? [for (final id in plugin['requires'] as List) '$id']
        : const <String>[];
    return Container(
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        color: theme.colorScheme.surface,
        borderRadius: BorderRadius.circular(AppRadii.lg),
        border: Border.all(color: theme.colorScheme.outlineVariant),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  '${text(plugin, 'nameAr')} — ${text(plugin, 'version')}',
                  style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
                ),
              ),
              if (plugin['isActive'] == true)
                Chip(
                  label: Text(arabic ? 'شغالة' : 'Running'),
                  visualDensity: VisualDensity.compact,
                ),
            ],
          ),
          if (requires.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.xs),
            Text(
              '${arabic ? 'يعتمد على' : 'Requires'}: ${requires.join('، ')}',
              style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant),
            ),
          ],
          const SizedBox(height: AppSpacing.sm),
          if (companies.isEmpty)
            Text(
              arabic ? 'مش مفعّلة على أي شركة.' : 'Not enabled for any company.',
              style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant),
            )
          else
            Wrap(
              spacing: AppSpacing.sm,
              runSpacing: AppSpacing.xs,
              children: [
                for (final company in companies)
                  InputChip(
                    label: Text(
                      '${text(company, 'companyId').slice()} — '
                      '${company['enabled'] == true ? (arabic ? 'مفعّلة' : 'enabled') : (arabic ? 'موقوفة' : 'stopped')}',
                    ),
                    onDeleted: company['enabled'] == true && !busy
                        ? () => onDeactivate(text(company, 'companyId'))
                        : null,
                    deleteIcon: const Icon(Icons.pause_circle_outline, size: 18),
                    deleteButtonTooltipMessage: arabic ? 'إيقاف لهذه الشركة' : 'Stop for this company',
                  ),
              ],
            ),
          const SizedBox(height: AppSpacing.md),
          Row(
            children: [
              TextButton.icon(
                onPressed: busy ? null : onActivate,
                icon: const Icon(Icons.vpn_key_outlined, size: 18),
                label: Text(arabic ? 'تفعيل لشركة' : 'Enable for a company'),
              ),
              const SizedBox(width: AppSpacing.sm),
              TextButton.icon(
                style: TextButton.styleFrom(foregroundColor: theme.colorScheme.error),
                onPressed: busy ? null : onRemove,
                icon: const Icon(Icons.delete_outline, size: 18),
                label: Text(arabic ? 'إزالة' : 'Remove'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

extension on String {
  /// The first eight characters of a UUID, which is what a person reads out
  /// when they are telling someone which company they mean.
  String slice() => length > 8 ? substring(0, 8) : this;
}
