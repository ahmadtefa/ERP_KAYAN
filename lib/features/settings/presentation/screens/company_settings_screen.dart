import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/error/failure.dart';

import '../../../../app/router/draft_exit_guard.dart';
import '../../../../app/theme/design_tokens.dart';
import '../../../../core/image/company_logo_image.dart';
import '../../../../core/image/company_logo_url.dart';
import '../../../../core/platform/browser_actions.dart';
import '../../../../core/platform/picked_file.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/authorized_company_logo.dart';
import '../../../../shared/widgets/page_header.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../providers/company_providers.dart';
import '../widgets/add_company_card.dart';
import '../widgets/edition_card.dart';

/// Company profile, logo and units — the records every report and document
/// is headed by. Profile and logo edits require super admin on the server.
class CompanySettingsScreen extends ConsumerStatefulWidget {
  const CompanySettingsScreen({super.key, this.navigationKey});
  final ValueKey<String>? navigationKey;
  @override
  ConsumerState<CompanySettingsScreen> createState() => _CompanySettingsScreenState();
}

class _CompanySettingsScreenState extends ConsumerState<CompanySettingsScreen> {
  GlobalKey<_ProfileCardState> _profileKey = GlobalKey<_ProfileCardState>();
  late final DraftExitGuard _exitGuard;
  Map<String,dynamic>? _lastProfile;
  String? _scope;
  bool _confirming = false;

  @override
  void initState() {
    super.initState();
    _exitGuard = ref.read(draftExitGuardProvider);
    final key = widget.navigationKey;
    if (key != null) _exitGuard.register(key, _confirmExit);
  }
  @override
  void dispose() {
    final key = widget.navigationKey;
    if (key != null) _exitGuard.unregister(key, _confirmExit);
    super.dispose();
  }
  Future<bool> _confirmExit() async {
    final card = _profileKey.currentState;
    if (card == null) return true;
    if (card.busy || _confirming) return false;
    if (!card.dirty) return true;
    _confirming = true;
    try {
      final ar = Localizations.localeOf(context).languageCode == 'ar';
      return await confirmAction(context, title: ar ? 'تغييرات غير محفوظة' : 'Unsaved changes',
        message: ar ? 'الخروج دون حفظ بيانات الشركة؟' : 'Leave without saving the company profile?',
        confirmLabel: ar ? 'خروج' : 'Discard', destructive:true);
    } finally { _confirming = false; }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final user = ref.watch(currentUserProvider);
    final scope = user == null ? null : '${user.companyId}/${user.id}';
    if (_scope != scope) {
      _scope = scope;
      _lastProfile = null;
      _profileKey = GlobalKey<_ProfileCardState>();
    }
    final profile = ref.watch(companyProfileProvider);
    final loaded = profile.asData?.value;
    // Never carry a previous company's fields across a session switch.
    if (loaded != null && user != null && loaded['id'] == user.companyId) _lastProfile = loaded;
    final shown = _lastProfile;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        PageHeader(title: l10n.companySettings),
        Container(
          height: 1,
          color: Theme.of(context).colorScheme.outlineVariant,
        ),
        Expanded(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(AppSpacing.xxl),
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 1080),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      l10n.companyProfile,
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    const SizedBox(height: AppSpacing.sm),
                    if (shown != null) ...[
                      _ProfileCard(key:_profileKey,profile:shown,canCommit:!profile.isLoading && !profile.hasError),
                      if (profile.hasError) TextButton(
                        onPressed:() => ref.read(companyProfileProvider.notifier).refresh(),
                        child:Text(Localizations.localeOf(context).languageCode == 'ar'
                          ? 'تعذر التحديث — إعادة المحاولة' : 'Refresh failed — retry')),
                    ] else AsyncStateView<Map<String, dynamic>>(
                      value: profile,
                      onRetry: () => ref.read(companyProfileProvider.notifier).refresh(),
                      isEmpty: (map) => map.isEmpty || user == null || map['id'] != user.companyId,
                      emptyMessage: Localizations.localeOf(context).languageCode == 'ar'
                          ? 'بيانات الشركة غير متاحة الآن. حاول التحديث بعد قليل.'
                          : 'The company details are not available right now. Try refreshing in a moment.',
                      data: (data) => _ProfileCard(key:_profileKey,profile:data,canCommit:true),
                    ),
                    const SizedBox(height: AppSpacing.xxl),
                    Text(
                      l10n.branches,
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    const SizedBox(height: AppSpacing.sm),
                    const _BranchesCard(),
                    const SizedBox(height: AppSpacing.xxl),
                    const AddCompanyCard(),
                    const SizedBox(height: AppSpacing.xxl),
                    Text(
                      Localizations.localeOf(context).languageCode == 'ar'
                          ? 'نسخة البرنامج'
                          : 'Program edition',
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    const SizedBox(height: AppSpacing.sm),
                    const EditionCard(),
                  ],
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }
}

class _ProfileCard extends ConsumerStatefulWidget {
  const _ProfileCard({super.key, required this.profile, required this.canCommit});

  final Map<String, dynamic> profile;
  final bool canCommit;

  @override
  ConsumerState<_ProfileCard> createState() => _ProfileCardState();
}

class _ProfileCardState extends ConsumerState<_ProfileCard> {
  late final TextEditingController _code;
  late final TextEditingController _nameAr;
  late final TextEditingController _nameEn;
  late final TextEditingController _taxId;
  late final TextEditingController _phone;
  late final TextEditingController _email;
  late final TextEditingController _address;
  bool _saving = false;
  bool _externalChange = false;
  late String _savedSnapshot;
  /// Reasons shown under the field they are about; editing clears its own.
  final Map<String, String> _errors = {};
  static final _codePattern = RegExp(r'^[A-Za-z0-9_-]{2,20}$');
  static final _emailPattern = RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$');
  final _logoKey = GlobalKey<_LogoRowState>();
  String _snapshot() => jsonEncode([_code.text,_nameAr.text,_nameEn.text,_taxId.text,_phone.text,_email.text,_address.text]);
  String _profileSnapshot(Map<String,dynamic> p) => jsonEncode([
    for (final field in ['code','nameAr','nameEn','taxId','phone','email','address']) '${p[field] ?? ''}',
  ]);
  bool get dirty => _snapshot() != _savedSnapshot;
  bool get busy => _saving || (_logoKey.currentState?._busy ?? false);

  void _applyProfile(Map<String,dynamic> p) {
    _code.text = '${p['code'] ?? ''}';
    _nameAr.text = '${p['nameAr'] ?? ''}';
    _nameEn.text = '${p['nameEn'] ?? ''}';
    _taxId.text = '${p['taxId'] ?? ''}';
    _phone.text = '${p['phone'] ?? ''}';
    _email.text = '${p['email'] ?? ''}';
    _address.text = '${p['address'] ?? ''}';
    _savedSnapshot = _snapshot();
    _externalChange = false;
  }

  @override
  void initState() {
    super.initState();
    final p = widget.profile;
    _code = TextEditingController(text: '${p['code'] ?? ''}');
    _nameAr = TextEditingController(text: '${p['nameAr'] ?? ''}');
    _nameEn = TextEditingController(text: '${p['nameEn'] ?? ''}');
    _taxId = TextEditingController(text: '${p['taxId'] ?? ''}');
    _phone = TextEditingController(text: '${p['phone'] ?? ''}');
    _email = TextEditingController(text: '${p['email'] ?? ''}');
    _address = TextEditingController(text: '${p['address'] ?? ''}');
    _savedSnapshot = _snapshot();
  }

  @override
  void didUpdateWidget(_ProfileCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.profile != oldWidget.profile && !_saving) {
      if (dirty) {
        // A logo-only refresh must not erase typed fields. A real remote
        // profile change requires an explicit reload before writing over it.
        if (_profileSnapshot(widget.profile) != _savedSnapshot) _externalChange = true;
      } else {
        _applyProfile(widget.profile);
      }
    }
  }

  @override
  void dispose() {
    _code.dispose();
    _nameAr.dispose();
    _nameEn.dispose();
    _taxId.dispose();
    _phone.dispose();
    _email.dispose();
    _address.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (busy || _externalChange || !widget.canCommit) return;
    final ar = Localizations.localeOf(context).languageCode == 'ar';
    final found = <String, String>{};
    if (!_codePattern.hasMatch(_code.text.trim())) {
      found['code'] = ar
          ? 'الكود من 2 إلى 20 حرفًا: حروف إنجليزية أو أرقام أو - أو _ بدون مسافات'
          : 'Use 2 to 20 characters: letters, digits, dash or underscore, no spaces';
    }
    for (final entry in {'nameAr': _nameAr, 'nameEn': _nameEn}.entries) {
      final value = entry.value.text.trim();
      if (value.isEmpty) {
        found[entry.key] = ar ? 'الاسم مطلوب' : 'The name is required';
      } else if (value.length > 200) {
        found[entry.key] = ar ? 'الاسم أطول من 200 حرف' : 'The name is longer than 200 characters';
      }
    }
    final email = _email.text.trim();
    if (email.isNotEmpty && !_emailPattern.hasMatch(email)) {
      found['email'] = ar ? 'اكتب بريدًا صحيحًا مثل name@company.com' : 'Enter a valid email such as name@company.com';
    }
    if (_taxId.text.trim().length > 50) {
      found['taxId'] = ar ? 'الرقم الضريبي أطول من 50 حرفًا' : 'The tax number is longer than 50 characters';
    }
    if (_phone.text.trim().length > 40) {
      found['phone'] = ar ? 'الهاتف أطول من 40 حرفًا' : 'The phone is longer than 40 characters';
    }
    if (_address.text.trim().length > 500) {
      found['address'] = ar ? 'العنوان أطول من 500 حرف' : 'The address is longer than 500 characters';
    }
    if (found.isNotEmpty) {
      setState(() {
        _errors
          ..clear()
          ..addAll(found);
      });
      return;
    }
    setState(() {
      _errors.clear();
      _saving = true;
    });
    final error = await ref.read(companyProfileProvider.notifier).updateProfile(
      {
        'code': _code.text.trim(),
        'nameAr': _nameAr.text.trim(),
        'nameEn': _nameEn.text.trim(),
        'taxId': _taxId.text.trim(),
        'phone': _phone.text.trim(),
        'email': _email.text.trim(),
        'address': _address.text.trim(),
      },
    );
    if (!mounted) return;
    setState(() => _saving = false);
    final l10n = context.l10n;
    if (error == null) {
      _savedSnapshot = _snapshot();
      ref.invalidate(companyProfileProvider);
      showMessage(context, l10n.profileSaved);
    } else if (error is ApiFailure &&
        const {400, 422}.contains(error.statusCode) &&
        error.fieldErrors.isNotEmpty) {
      // Nothing was saved: each reason goes under its field, input is kept.
      const known = {'code', 'nameAr', 'nameEn', 'taxId', 'phone', 'email', 'address', 'addressEn'};
      final rest = <String, String>{};
      setState(() {
        _errors.clear();
        error.fieldErrors.forEach((key, message) {
          if (known.contains(key)) {
            _errors[key == 'addressEn' ? 'address' : key] = message;
          } else {
            rest[key] = message;
          }
        });
      });
      if (rest.isNotEmpty) {
        showMessage(
          context,
          ApiFailure(error.message, statusCode: error.statusCode, fieldErrors: rest),
          error: true,
        );
      }
    } else {
      showMessage(context, error, error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final canEdit = ref.watch(currentUserProvider)?.isSuperAdmin == true;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (!canEdit)
              Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: Text(
                  Localizations.localeOf(context).languageCode == 'ar'
                      ? 'بيانات الشركة للعرض فقط. يعدّلها المدير العام وحده.'
                      : 'The company details are read-only. Only the super administrator can change them.',
                  style: Theme.of(context).textTheme.bodyMedium,
                ),
              ),
            _LogoRow(
              key:_logoKey,
              profileSaving:_saving || !widget.canCommit,
              onBusyChanged:() { if (mounted) setState(() {}); },
              hasLogo: widget.profile['hasLogo'] == true,
              logoUrl: widget.profile['logoUrl'] as String?,
              companyId: widget.profile['id'] as String?,
              canEdit: canEdit,
            ),
            const SizedBox(height: 16),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _code,
                    enabled: canEdit && !_saving,
                    decoration: InputDecoration(labelText: l10n.companyCode, errorText: _errors['code']),
                    onChanged: (_) { if (_errors.remove('code') != null) setState(() {}); },
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: TextField(
                    controller: _taxId,
                    enabled: canEdit && !_saving,
                    decoration: InputDecoration(labelText: l10n.taxId, errorText: _errors['taxId']),
                    onChanged: (_) { if (_errors.remove('taxId') != null) setState(() {}); },
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _nameAr,
              enabled: canEdit && !_saving,
              decoration: InputDecoration(labelText: l10n.nameArabic, errorText: _errors['nameAr']),
              onChanged: (_) { if (_errors.remove('nameAr') != null) setState(() {}); },
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _nameEn,
              enabled: canEdit && !_saving,
              decoration: InputDecoration(labelText: l10n.nameEnglish, errorText: _errors['nameEn']),
              onChanged: (_) { if (_errors.remove('nameEn') != null) setState(() {}); },
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _phone,
                    enabled: canEdit && !_saving,
                    decoration: InputDecoration(labelText: l10n.phone, errorText: _errors['phone']),
                    onChanged: (_) { if (_errors.remove('phone') != null) setState(() {}); },
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: TextField(
                    controller: _email,
                    enabled: canEdit && !_saving,
                    decoration: InputDecoration(labelText: l10n.email, errorText: _errors['email']),
                    onChanged: (_) { if (_errors.remove('email') != null) setState(() {}); },
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _address,
              enabled: canEdit && !_saving,
              decoration: InputDecoration(labelText: l10n.address, errorText: _errors['address']),
              onChanged: (_) { if (_errors.remove('address') != null) setState(() {}); },
            ),
            const SizedBox(height: 16),
            if (_externalChange) ...[
              Text(Localizations.localeOf(context).languageCode == 'ar'
                ? 'تغيرت بيانات الشركة على الخادم. احتفظ بمدخلاتك أو أعد تحميل البيانات قبل الحفظ.'
                : 'The company profile changed on the server. Keep your input or reload before saving.'),
              TextButton(key:const Key('company-profile-reload-conflict'),onPressed:!widget.canCommit ? null : () async {
                final ar = Localizations.localeOf(context).languageCode == 'ar';
                final accepted = await confirmAction(context,
                  title: ar ? 'تغييرات غير محفوظة' : 'Unsaved changes',
                  message: ar ? 'تجاهل المدخلات وتحميل بيانات الشركة من الخادم؟' : 'Discard your input and reload the company profile?',
                  confirmLabel: ar ? 'تجاهل' : 'Discard',destructive:true);
                if (accepted && mounted) setState(() => _applyProfile(widget.profile));
              },child:Text(Localizations.localeOf(context).languageCode == 'ar' ? 'تحميل بيانات الخادم' : 'Reload server data')),
            ],
            if (canEdit) Align(
              alignment: AlignmentDirectional.centerEnd,
              child: FilledButton(
                onPressed: busy || _externalChange || !widget.canCommit ? null : _save,
                child: _saving
                    ? const SizedBox(
                        height: 18,
                        width: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : Text(l10n.save),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _LogoRow extends ConsumerStatefulWidget {
  const _LogoRow({
    super.key,
    required this.hasLogo,
    required this.canEdit,
    required this.profileSaving,
    required this.onBusyChanged,
    this.logoUrl,
    this.companyId,
  });

  final bool hasLogo;
  final bool canEdit;
  final bool profileSaving;
  final VoidCallback onBusyChanged;

  /// The relative path the profile reports; [companyLogoUrl] resolves it
  /// against the address this client talks to.
  final String? logoUrl;
  final String? companyId;

  @override
  ConsumerState<_LogoRow> createState() => _LogoRowState();
}

class _LogoRowState extends ConsumerState<_LogoRow> {
  bool _busy = false;
  void _setBusy(bool value) {
    setState(() => _busy = value);
    widget.onBusyChanged();
  }

  Future<void> _upload() async {
    if (_busy || widget.profileSaving) return;
    final l10n = context.l10n;
    PickedFile? picked;
    try {
      picked = await pickFile(
        extensions: ['.png', '.jpg', '.jpeg', '.webp'],
      );
    } catch (error) {
      if (!mounted) return;
      showMessage(context, error, error: true);
      return;
    }
    if (picked == null || !mounted || widget.profileSaving) return;

    late final PickedFile normalized;
    try {
      final bytes = await normalizeCompanyLogo(picked.bytes);
      normalized = PickedFile(
        name: 'company-logo.png',
        bytes: bytes,
        mimeType: 'image/png',
      );
    } on CompanyLogoImageException catch (problem) {
      if (!mounted) return;
      showMessage(
        context,
        problem.tooLarge ? l10n.logoTooLarge : l10n.logoInvalid,
        error: true,
      );
      return;
    }
    if (!mounted || widget.profileSaving) return;

    _setBusy(true);
    final error = await ref
        .read(companyProfileProvider.notifier)
        .uploadLogo(normalized);
    if (!mounted) return;
    _setBusy(false);
    if (error == null) {
      showMessage(context, l10n.logoUpdated);
    } else {
      showMessage(
        context,
        _localizedLogoError(
          error,
          tooLarge: l10n.logoTooLarge,
          invalid: l10n.logoInvalid,
        ),
        error: true,
      );
    }
  }

  Object _localizedLogoError(
    Object error, {
    required String tooLarge,
    required String invalid,
  }) {
    // Image validation is a 4xx business refusal, not a substitute for a
    // network or server failure where the result may be uncertain.
    if (error is! ApiFailure || error.statusCode == null || error.statusCode! >= 500) return error;
    final lower = error.message.toLowerCase();
    if (lower.contains('larger than') || lower.contains('too large')) {
      return tooLarge;
    }
    if (lower.contains('logo') ||
        lower.contains('image') ||
        lower.contains('webp') ||
        lower.contains('png') ||
        lower.contains('jpeg')) {
      return invalid;
    }
    return error;
  }

  Future<void> _remove() async {
    if (_busy || widget.profileSaving) return;
    final l10n = context.l10n;
    _setBusy(true);
    final error =
        await ref.read(companyProfileProvider.notifier).removeLogo();
    if (!mounted) return;
    _setBusy(false);
    if (error == null) {
      showMessage(context, l10n.logoRemoved);
    } else {
      showMessage(context, error, error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final url = companyLogoUrl(
      ref.watch(appConfigProvider).apiBaseUrl,
      {
        'id': widget.companyId,
        'logoUrl': widget.logoUrl,
        'hasLogo': widget.hasLogo,
      },
    );
    return Row(
      children: [
        CircleAvatar(
          radius: 28,
          backgroundColor: Theme.of(context)
              .colorScheme
              .surfaceContainerHighest,
          child: url == null
              ? Icon(
                  widget.hasLogo ? Icons.business : Icons.business_outlined,
                  size: 28,
                )
              : ClipOval(
                  child: AuthorizedCompanyLogo(
                    url: url,
                    width: 56,
                    height: 56,
                    fit: BoxFit.contain,
                    fallback: Icon(
                      widget.hasLogo ? Icons.business : Icons.business_outlined,
                      size: 28,
                    ),
                  ),
                ),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                widget.hasLogo ? l10n.companyLogo : l10n.noLogo,
                style: Theme.of(context).textTheme.titleSmall,
              ),
              Text(l10n.logoHint, style: Theme.of(context).textTheme.bodySmall),
            ],
          ),
        ),
        if (widget.canEdit) TextButton.icon(
          onPressed: _busy || widget.profileSaving ? null : _upload,
          icon: const Icon(Icons.upload, size: 18),
          label: Text(l10n.uploadLogo),
        ),
        if (widget.canEdit && widget.hasLogo)
          TextButton.icon(
            onPressed: _busy || widget.profileSaving ? null : _remove,
            icon: const Icon(Icons.delete_outline, size: 18),
            label: Text(l10n.removeLogo),
          ),
      ],
    );
  }
}

class _BranchesCard extends ConsumerWidget {
  const _BranchesCard();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final branches = ref.watch(branchesProvider);
    final canEdit = ref.watch(currentUserProvider)?.isSuperAdmin ?? false;

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (canEdit) Align(
              alignment: AlignmentDirectional.centerEnd,
              child: FilledButton.icon(
                onPressed: () => _editBranch(context, ref, null),
                icon: const Icon(Icons.add),
                label: Text(l10n.newBranch),
              ),
            ),
            AsyncStateView<List<Map<String, dynamic>>>(
              value: branches,
              onRetry: () => ref.read(branchesProvider.notifier).refresh(),
              isEmpty: (list) => list.isEmpty,
              emptyMessage: Localizations.localeOf(context).languageCode == 'ar'
                  ? 'لا توجد فروع بعد. اضغط «فرع جديد» لإضافة أول فرع.'
                  : 'No branches yet. Choose "New branch" to add the first one.',
              data: (list) => Column(
                children: [
                  for (final branch in list)
                    ListTile(
                      leading: Icon(
                        branch['kind'] == 'HEADQUARTERS'
                            ? Icons.account_balance
                            : Icons.storefront_outlined,
                      ),
                      title: Text(
                        '${branch['code']} — ${branch['nameAr'] ?? branch['nameEn']}',
                      ),
                      subtitle: Text(
                        branch['kind'] == 'HEADQUARTERS'
                            ? l10n.headquarters
                            : l10n.branchUnit,
                      ),
                      trailing: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (canEdit) IconButton(
                            tooltip: l10n.editBranch,
                            icon: const Icon(Icons.edit_outlined, size: 20),
                            onPressed: () => _editBranch(context, ref, branch),
                          ),
                          if (canEdit) IconButton(
                            tooltip: branch['isActive'] == false
                                ? (Localizations.localeOf(context).languageCode == 'ar' ? 'إعادة تفعيل الفرع' : 'Reactivate branch')
                                : (Localizations.localeOf(context).languageCode == 'ar' ? 'إيقاف الفرع' : 'Deactivate branch'),
                            icon: Icon(
                              branch['isActive'] == false ? Icons.play_circle_outline : Icons.pause_circle_outline,
                              size: 20,
                            ),
                            onPressed: () => _toggleBranch(context, ref, branch),
                          ),
                          if (canEdit) IconButton(
                            tooltip: l10n.deleteBranch,
                            icon: const Icon(Icons.delete_outline, size: 20),
                            onPressed: () =>
                                _deleteBranch(context, ref, branch),
                          ),
                        ],
                      ),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

Future<void> _editBranch(
  BuildContext context,
  WidgetRef ref,
  Map<String, dynamic>? existing,
) async {
  final l10n = context.l10n;
  final codeController = TextEditingController(
    text: '${existing?['code'] ?? ''}',
  );
  final nameArController = TextEditingController(
    text: '${existing?['nameAr'] ?? ''}',
  );
  final nameEnController = TextEditingController(
    text: '${existing?['nameEn'] ?? ''}',
  );
  var kind = '${existing?['kind'] ?? 'BRANCH'}';
  String? parent = existing?['parentBranchId'] as String?;
  final branches =
      ref.read(branchesProvider).value ?? const <Map<String, dynamic>>[];

  final saved = await showDialog<bool>(
    context: context,
    builder: (dialogContext) => StatefulBuilder(
      builder: (dialogContext, setDialogState) => AlertDialog(
        title: Text(existing == null ? l10n.newBranch : l10n.editBranch),
        content: SizedBox(
          width: 480,
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextField(
                  controller: codeController,
                  enabled: existing == null,
                  decoration: InputDecoration(labelText: l10n.branchCode),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: nameArController,
                  decoration: InputDecoration(labelText: l10n.nameArabic),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: nameEnController,
                  decoration: InputDecoration(labelText: l10n.nameEnglish),
                ),
                const SizedBox(height: 12),
                DropdownButtonFormField<String>(
                  initialValue: kind,
                  decoration: InputDecoration(labelText: l10n.branchKind),
                  items: [
                    DropdownMenuItem(
                      value: 'HEADQUARTERS',
                      child: Text(l10n.headquarters),
                    ),
                    DropdownMenuItem(
                      value: 'BRANCH',
                      child: Text(l10n.branchUnit),
                    ),
                  ],
                  onChanged: (value) =>
                      setDialogState(() => kind = value ?? 'BRANCH'),
                ),
                if (kind == 'BRANCH') ...[
                  const SizedBox(height: 12),
                  DropdownButtonFormField<String?>(
                    initialValue: parent,
                    decoration: InputDecoration(labelText: l10n.parentUnit),
                    items: [
                      DropdownMenuItem<String?>(
                        value: null,
                        child: Text(l10n.parentAccountHelper),
                      ),
                      for (final b in branches)
                        if (b['id'] != existing?['id'])
                          DropdownMenuItem<String?>(
                            value: b['id'] as String?,
                            child: Text(
                              '${b['code']} — ${b['nameAr'] ?? b['nameEn']}',
                            ),
                          ),
                    ],
                    onChanged: (value) => setDialogState(() => parent = value),
                  ),
                ],
              ],
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(l10n.cancel),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(l10n.save),
          ),
        ],
      ),
    ),
  );
  if (saved != true || !context.mounted) return;

  final body = <String, dynamic>{
    'nameAr': nameArController.text.trim(),
    'nameEn': nameEnController.text.trim(),
    'kind': kind,
    if (kind == 'BRANCH' && parent != null) 'parentBranchId': parent,
  };

  final controller = ref.read(branchesProvider.notifier);
  final error = existing == null
      ? await controller.create({'code': codeController.text.trim(), ...body})
      : await controller.updateBranch('${existing['id']}', body);

  if (!context.mounted) return;
  if (error == null) {
    showMessage(context, l10n.branchSaved);
  } else {
    showMessage(context, error, error: true);
  }
}

Future<void> _toggleBranch(
  BuildContext context,
  WidgetRef ref,
  Map<String, dynamic> branch,
) async {
  final active = branch['isActive'] != false;
  final error = await ref
      .read(branchesProvider.notifier)
      .updateBranch('${branch['id']}', {'isActive': !active});
  if (!context.mounted) return;
  if (error != null) {
    showMessage(context, error, error: true);
  } else {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    showMessage(
      context,
      active
          ? (arabic ? 'أُوقف الفرع، وتبقى بياناته وحركاته محفوظة.' : 'The branch is deactivated and its data and movements are kept.')
          : (arabic ? 'أُعيد تفعيل الفرع.' : 'The branch is active again.'),
    );
  }
}

Future<void> _deleteBranch(
  BuildContext context,
  WidgetRef ref,
  Map<String, dynamic> branch,
) async {
  final l10n = context.l10n;
  final name = '${branch['nameAr'] ?? branch['nameEn']}';
  final confirmed = await showDialog<bool>(
    context: context,
    builder: (dialogContext) => AlertDialog(
      title: Text(l10n.deleteBranch),
      content: Text(l10n.deleteBranchConfirm(name)),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(dialogContext).pop(false),
          child: Text(l10n.cancel),
        ),
        FilledButton(
          onPressed: () => Navigator.of(dialogContext).pop(true),
          child: Text(l10n.deleteBranch),
        ),
      ],
    ),
  );
  if (confirmed != true || !context.mounted) return;

  final error = await ref
      .read(branchesProvider.notifier)
      .remove('${branch['id']}');
  if (context.mounted && error != null) {
    showMessage(context, error, error: true);
  }
}
