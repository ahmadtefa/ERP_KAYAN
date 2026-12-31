import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/error/failure.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../providers/plugins_providers.dart';

/// The add-ons screen: the one place an add-on is turned on for a company.
///
/// It does four things and nothing else. It shows the company id a supplier's
/// key has to be issued for, with a copy button; it lists the add-ons installed
/// on this program with their state for this company and their version; it
/// takes the add-on key and activates it; and it shows what the server said,
/// in the server's own words, whether that is a refusal or a success.
///
/// The key is checked by the program, not here: this screen never reads a key's
/// contents and never decides that one is valid. It hands it to the endpoint
/// that does, and reports the answer.
class AddonsScreen extends ConsumerStatefulWidget {
  const AddonsScreen({super.key});

  @override
  ConsumerState<AddonsScreen> createState() => _AddonsScreenState();
}

class _AddonsScreenState extends ConsumerState<AddonsScreen> {
  final _keyController = TextEditingController();
  String? _selected;
  bool _busy = false;
  _Notice? _notice;

  @override
  void dispose() {
    _keyController.dispose();
    super.dispose();
  }

  String get _companyId => ref.read(currentUserProvider)?.companyId ?? '';

  bool _enabledFor(Map<String, dynamic> plugin, String companyId) {
    final companies = plugin['companies'];
    if (companies is! List) return false;
    for (final row in companies) {
      if (row is Map && '${row['companyId']}' == companyId) {
        return row['enabled'] == true;
      }
    }
    return false;
  }

  DateTime? _expiryFor(Map<String, dynamic> plugin, String companyId) {
    final companies = plugin['companies'];
    if (companies is! List) return null;
    for (final row in companies) {
      if (row is Map && '${row['companyId']}' == companyId) {
        final raw = row['expiresAt'];
        if (raw is String && raw.isNotEmpty) return DateTime.tryParse(raw);
      }
    }
    return null;
  }

  Future<void> _activate(List<Map<String, dynamic>> installed) async {
    final l10n = context.l10n;
    final key = _keyController.text.trim();
    final plugin =
        _selected ?? (installed.isEmpty ? null : '${installed.first['id']}');
    if (plugin == null) {
      setState(
        () => _notice = _Notice(l10n.addonsNothingInstalled, isError: true),
      );
      return;
    }
    if (key.isEmpty) {
      setState(() => _notice = _Notice(l10n.addonsKeyRequired, isError: true));
      return;
    }
    if (_companyId.isEmpty) {
      setState(
        () => _notice = _Notice(l10n.addonsCompanyMissing, isError: true),
      );
      return;
    }
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      await ref
          .read(pluginsDataSourceProvider)
          .activate(plugin, _companyId, key);
      if (!mounted) return;
      // The menu and the shell read the screens provider: refreshing it here is
      // what makes the add-on's screens appear without a restart.
      refreshPluginScreens(ref);
      _keyController.clear();
      setState(() {
        _notice = _Notice(l10n.addonsActivated(plugin), isError: false);
        _busy = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        // The server's own words, including how to fix it: a wrong company, a
        // wrong add-on and a wrong signature each say something different.
        _notice = _Notice(_messageOf(error), isError: true);
        _busy = false;
      });
    }
  }

  /// The owner accepting a package the inbox refused for want of a vendor signature.
  Future<void> _acceptRefused(String file) async {
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      final done = await ref
          .read(pluginsDataSourceProvider)
          .acceptRefused(file);
      setState(
        () => _notice = _Notice(
          'اتثبت النشاط ${done['id']} ${done['version']}.',
          isError: false,
        ),
      );
    } catch (error) {
      setState(() => _notice = _Notice(_messageOf(error), isError: true));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
    ref.invalidate(pluginAdminListProvider);
    ref.invalidate(pluginRefusedInboxProvider);
    ref.invalidate(pluginScreensProvider);
  }

  Future<void> _deactivate(String plugin) async {
    final l10n = context.l10n;
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      await ref.read(pluginsDataSourceProvider).deactivate(plugin, _companyId);
      if (!mounted) return;
      refreshPluginScreens(ref);
      setState(() {
        _notice = _Notice(l10n.addonsDeactivated(plugin), isError: false);
        _busy = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _notice = _Notice(_messageOf(error), isError: true);
        _busy = false;
      });
    }
  }

  /// A failure carries the server's message; anything else must not be dressed
  /// up as one, so it is shown as it came.
  String _messageOf(Object error) {
    if (error is Failure) return error.message;
    return error.toString();
  }

  Future<void> _copyCompanyId() async {
    final l10n = context.l10n;
    await Clipboard.setData(ClipboardData(text: _companyId));
    if (!mounted) return;
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(l10n.addonsCopied)));
  }

  /// A reason carried by the address, from a screen that could not open.
  String? _routeNotice(BuildContext context) {
    try {
      return GoRouterState.of(context).uri.queryParameters['notice'];
    } catch (_) {
      // No router above this widget (a screen shown on its own): no notice.
      return null;
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final cameBack = _routeNotice(context) == 'unavailable';
    final installedAsync = ref.watch(pluginAdminListProvider);
    final refusedAsync = ref.watch(pluginRefusedInboxProvider);
    final isArabic = Localizations.localeOf(context).languageCode == 'ar';

    return ModuleScaffold(
      title: l10n.addons,
      subtitle: l10n.addonsSubtitle,
      trailing: IconButton(
        tooltip: l10n.retry,
        icon: const Icon(Icons.refresh),
        onPressed: _busy ? null : () => refreshPluginScreens(ref),
      ),
      // The company id is on the screen from the first frame: it does not depend
      // on the add-on list loading, and it is the one thing a person may have
      // opened this screen to copy.
      body: ListView(
        padding: AppSpacing.pagePadding,
        children: [
          _CompanyCard(
            companyId: _companyId,
            isArabic: isArabic,
            onCopy: _companyId.isEmpty ? null : _copyCompanyId,
          ),
          const SizedBox(height: AppSpacing.lg),
          ...installedAsync.when(
            loading: () => const [
              Padding(
                padding: EdgeInsets.all(AppSpacing.xxl),
                child: LinearProgressIndicator(),
              ),
            ],
            error: (error, _) => [
              _MessageCard(text: _messageOf(error), isError: true),
            ],
            data: (installed) {
              return <Widget>[
                if ((refusedAsync.value ?? const []).isNotEmpty) ...[
                  _RefusedCard(
                    refused: refusedAsync.value ?? const [],
                    busy: _busy,
                    onAccept: _acceptRefused,
                  ),
                  const SizedBox(height: AppSpacing.lg),
                ],
                _InstalledCard(
                  installed: installed,
                  companyId: _companyId,
                  isArabic: isArabic,
                  busy: _busy,
                  isEnabled: _enabledFor,
                  expiryOf: _expiryFor,
                  onDeactivate: _deactivate,
                ),
                const SizedBox(height: AppSpacing.lg),
                _ActivateCard(
                  installed: installed,
                  controller: _keyController,
                  selected: _selected,
                  busy: _busy,
                  isArabic: isArabic,
                  onSelect: (value) => setState(() => _selected = value),
                  onActivate: () => _activate(installed),
                ),
                if (_notice != null) ...[
                  const SizedBox(height: AppSpacing.lg),
                  _MessageCard(text: _notice!.text, isError: _notice!.isError),
                ] else if (cameBack) ...[
                  const SizedBox(height: AppSpacing.lg),
                  _MessageCard(
                    text: l10n.addonsScreenUnavailable,
                    isError: true,
                  ),
                ],
                const SizedBox(height: AppSpacing.xxl),
              ];
            },
          ),
        ],
      ),
    );
  }
}

class _Notice {
  const _Notice(this.text, {required this.isError});

  final String text;
  final bool isError;
}

/// حزم الأنشطة اللي البرنامج رفضها، والسبب.
///
/// الحزمة اللي مش موقّعة من المورّد بس — مش حزمة توقيعها غلط — بيقدر صاحب المحل يأكّد تركيبها من
/// هنا، لأنه هو اللي نزّل الملف بنفسه. أي رفض تاني بيتعرض بسببه من غير زرار.
class _RefusedCard extends StatelessWidget {
  const _RefusedCard({
    required this.refused,
    required this.busy,
    required this.onAccept,
  });

  final List<Map<String, dynamic>> refused;
  final bool busy;
  final Future<void> Function(String file) onAccept;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Icon(Icons.gpp_maybe, color: theme.colorScheme.error),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    'حزم الأنشطة اللي البرنامج رفضها',
                    style: theme.textTheme.titleMedium,
                  ),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            for (final row in refused) ...[
              Padding(
                padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      '${row['file'] ?? ''}',
                      style: const TextStyle(fontWeight: FontWeight.bold),
                    ),
                    if ('${row['acceptable'] ?? false}' == 'true') ...[
                      const SizedBox(height: AppSpacing.xs),
                      Text(
                        'الحزمة دي مش موقّعة، يعني مش مضمون إنها من المورّد. '
                        'لو إنت اللي نزّلتها من عند المورّد، أكّد التركيب.',
                        style: theme.textTheme.bodySmall,
                      ),
                    ],
                    if ('${row['message'] ?? ''}'.isNotEmpty) ...[
                      const SizedBox(height: AppSpacing.xs),
                      Text(
                        '${row['message']}',
                        style: theme.textTheme.bodySmall,
                      ),
                    ],
                    if ('${row['acceptable'] ?? false}' == 'true')
                      Align(
                        alignment: AlignmentDirectional.centerStart,
                        child: FilledButton(
                          key: Key('acceptRefused-${row['file']}'),
                          onPressed: busy
                              ? null
                              : () => onAccept('${row['file'] ?? ''}'),
                          child: const Text('أكّد التركيب'),
                        ),
                      ),
                  ],
                ),
              ),
              const Divider(),
            ],
          ],
        ),
      ),
    );
  }
}

class _CompanyCard extends StatelessWidget {
  const _CompanyCard({
    required this.companyId,
    required this.isArabic,
    required this.onCopy,
  });

  final String companyId;
  final bool isArabic;
  final VoidCallback? onCopy;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final scheme = Theme.of(context).colorScheme;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              isArabic ? 'الشركة' : 'Company',
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: AppSpacing.sm),
            Text(
              isArabic
                  ? 'مفتاح النشاط بيتعمل لشركة واحدة. ابعت الرقم ده للمورّد مع طلب المفتاح.'
                  : 'An add-on key is issued for one company. Send this id to the supplier with your request.',
              style: Theme.of(context).textTheme.bodySmall,
            ),
            const SizedBox(height: AppSpacing.md),
            Row(
              children: [
                Expanded(
                  child: SelectableText(
                    companyId.isEmpty
                        ? (isArabic ? 'غير معروف' : 'Unknown')
                        : companyId,
                    textDirection: TextDirection.ltr,
                    style: Theme.of(context).textTheme.bodyLarge
                        ?.copyWith(fontFamily: 'monospace', letterSpacing: 0.6),
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                OutlinedButton.icon(
                  onPressed: onCopy,
                  icon: const Icon(Icons.copy_rounded, size: 18),
                  label: Text(l10n.addonsCopyCompanyId),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            Text(
              isArabic
                  ? 'الرقم ده بيخص الشركة اللي إنت داخل عليها. لو عندك أكتر من شركة، افتح الشاشة من كل شركة واخد رقمها.'
                  : 'This is the company you are signed in to. With more than one company, open this screen under each one and take its id.',
              style: TextStyle(color: scheme.outline, fontSize: 12),
            ),
          ],
        ),
      ),
    );
  }
}

class _InstalledCard extends StatelessWidget {
  const _InstalledCard({
    required this.installed,
    required this.companyId,
    required this.isArabic,
    required this.busy,
    required this.isEnabled,
    required this.expiryOf,
    required this.onDeactivate,
  });

  final List<Map<String, dynamic>> installed;
  final String companyId;
  final bool isArabic;
  final bool busy;
  final bool Function(Map<String, dynamic>, String) isEnabled;
  final DateTime? Function(Map<String, dynamic>, String) expiryOf;
  final Future<void> Function(String) onDeactivate;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final scheme = Theme.of(context).colorScheme;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              l10n.addonsInstalled,
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: AppSpacing.sm),
            if (installed.isEmpty)
              Text(
                l10n.addonsNothingInstalled,
                style: TextStyle(color: scheme.outline),
              )
            else
              ...installed.map((plugin) {
                final id = '${plugin['id']}';
                final name = isArabic
                    ? ('${plugin['nameAr'] ?? ''}'.isEmpty
                          ? id
                          : '${plugin['nameAr']}')
                    : ('${plugin['nameEn'] ?? ''}'.isEmpty
                          ? id
                          : '${plugin['nameEn']}');
                final enabled = isEnabled(plugin, companyId);
                final expiry = expiryOf(plugin, companyId);
                return Padding(
                  padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Icon(
                        enabled
                            ? Icons.check_circle_outline
                            : Icons.lock_outline,
                        color: enabled ? scheme.primary : scheme.outline,
                      ),
                      const SizedBox(width: AppSpacing.md),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              '$name ($id)',
                              style: Theme.of(context).textTheme.bodyLarge,
                            ),
                            const SizedBox(height: 2),
                            Text(
                              [
                                '${l10n.addonsVersion}: ${plugin['version'] ?? '-'}',
                                enabled
                                    ? l10n.addonsEnabled
                                    : l10n.addonsDisabled,
                                if (enabled && expiry != null)
                                  '${l10n.addonsExpires}: ${expiry.toIso8601String().split('T').first}',
                              ].join('  ·  '),
                              style: TextStyle(
                                color: scheme.outline,
                                fontSize: 12,
                              ),
                            ),
                            // An add-on that came from a package with no vendor signature says so
                            // here, where the owner looks, not only in the program's log.
                            if ('${plugin['unsigned'] ?? false}' == 'true')
                              Padding(
                                padding: const EdgeInsets.only(top: 2),
                                child: Row(
                                  children: [
                                    Icon(
                                      Icons.gpp_maybe,
                                      size: 16,
                                      color: scheme.error,
                                    ),
                                    const SizedBox(width: AppSpacing.xs),
                                    Expanded(
                                      child: Text(
                                        isArabic
                                            ? 'متثبتة من حزمة مش موقّعة من المورّد'
                                            : 'Installed from a package with no vendor signature',
                                        style: TextStyle(
                                          color: scheme.error,
                                          fontSize: 12,
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            // Where the add-on's screens are, said once and in
                            // place: this screen turns an add-on on, and the
                            // work itself lives in the menu under its name.
                            if (enabled)
                              Padding(
                                padding: const EdgeInsets.only(top: 2),
                                child: Text(
                                  isArabic
                                      ? 'شاشات «$name» ظاهرة في القائمة جوه المخزون والتقارير والمبيعات'
                                      : '“$name” screens are in the menu, inside inventory, insights and sales',
                                  style: TextStyle(
                                    color: scheme.primary,
                                    fontSize: 12,
                                  ),
                                ),
                              ),
                          ],
                        ),
                      ),
                      if (enabled)
                        TextButton.icon(
                          onPressed: busy ? null : () => onDeactivate(id),
                          icon: const Icon(Icons.power_settings_new, size: 18),
                          label: Text(l10n.addonsDeactivate),
                        ),
                    ],
                  ),
                );
              }),
          ],
        ),
      ),
    );
  }
}

class _ActivateCard extends StatelessWidget {
  const _ActivateCard({
    required this.installed,
    required this.controller,
    required this.selected,
    required this.busy,
    required this.isArabic,
    required this.onSelect,
    required this.onActivate,
  });

  final List<Map<String, dynamic>> installed;
  final TextEditingController controller;
  final String? selected;
  final bool busy;
  final bool isArabic;
  final ValueChanged<String?> onSelect;
  final VoidCallback onActivate;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final value =
        selected ?? (installed.isEmpty ? null : '${installed.first['id']}');
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              l10n.addonsActivate,
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: AppSpacing.md),
            DropdownButtonFormField<String>(
              initialValue: value,
              decoration: InputDecoration(labelText: l10n.addonsAddon),
              items: [
                for (final plugin in installed)
                  DropdownMenuItem(
                    value: '${plugin['id']}',
                    child: Text(
                      isArabic
                          ? '${plugin['nameAr'] ?? plugin['id']} (${plugin['id']})'
                          : '${plugin['nameEn'] ?? plugin['id']} (${plugin['id']})',
                    ),
                  ),
              ],
              onChanged: busy ? null : onSelect,
            ),
            const SizedBox(height: AppSpacing.md),
            TextField(
              controller: controller,
              enabled: !busy,
              minLines: 2,
              maxLines: 4,
              textDirection: TextDirection.ltr,
              style: const TextStyle(fontFamily: 'monospace', fontSize: 12),
              decoration: InputDecoration(
                labelText: l10n.addonsKey,
                hintText: l10n.addonsKeyHint,
                alignLabelWithHint: true,
              ),
            ),
            const SizedBox(height: AppSpacing.md),
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: FilledButton.icon(
                onPressed: busy || installed.isEmpty ? null : onActivate,
                icon: const Icon(Icons.key_rounded, size: 18),
                label: Text(l10n.addonsActivateAction),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _MessageCard extends StatelessWidget {
  const _MessageCard({required this.text, required this.isError});

  final String text;
  final bool isError;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final color = isError ? scheme.error : scheme.primary;
    return Card(
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: color.withValues(alpha: 0.5)),
      ),
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(
              isError ? Icons.error_outline : Icons.check_circle_outline,
              color: color,
            ),
            const SizedBox(width: AppSpacing.md),
            Expanded(
              child: SelectableText(
                text,
                style: Theme.of(context).textTheme.bodyMedium,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
