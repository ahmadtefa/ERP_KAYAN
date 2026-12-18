part of '../admin_screen.dart';

class _PolicyCheckDialog extends ConsumerStatefulWidget {
  const _PolicyCheckDialog();

  @override
  ConsumerState<_PolicyCheckDialog> createState() => _PolicyCheckDialogState();
}

class _PolicyCheckDialogState extends ConsumerState<_PolicyCheckDialog> {
  List<Json>? _items;
  Object? _error;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _items = null;
      _error = null;
    });
    try {
      final data = await ref
          .read(apiClientProvider)
          .getObject('/admin/roles-policy-check');
      if (!mounted) return;
      setState(() => _items = listOf(data['items']));
    } catch (error) {
      if (mounted) setState(() => _error = error);
    }
  }

  List<String> _codes(Object? value) =>
      value is List ? [for (final c in value) '$c'] : const <String>[];

  Future<void> _fix(Json role) async {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final extra = _codes(role['extra']);
    final held = _codes(role['permissions']);
    // Arabic counts its nouns: one, two, three to ten, then the singular again.
    String howMany(int n) {
      if (n == 1) return 'صلاحية واحدة';
      if (n == 2) return 'صلاحيتين';
      return n <= 10 ? '$n صلاحيات' : '$n صلاحية';
    }
    final ok = await confirmAction(
      context,
      title: arabic ? 'إزالة الصلاحيات الزيادة' : 'Remove the extra permissions',
      message: arabic
          ? 'سيتم سحب ${howMany(extra.length)} من دور ${text(role, 'nameAr')}. المستخدمون يحتفظون بالدور وبباقي صلاحياته.'
          : '${extra.length} permission(s) will be removed from ${text(role, 'code')}. Its users keep the role and its remaining permissions.',
    );
    if (ok != true || !mounted) return;
    setState(() => _busy = true);
    try {
      await ref.read(apiClientProvider).post(
        '/admin/roles/${text(role, 'id')}/permissions',
        body: {
          'permissions': [for (final c in held) if (!extra.contains(c)) c],
          'expectedPermissions': held,
        },
      );
    } catch (error) {
      if (mounted) showMessage(context, '$error');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
    if (mounted) await _load();
  }

  @override
  Widget build(BuildContext context) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final items = _items;
    final withExtra = [
      for (final role in items ?? const <Json>[])
        if (_codes(role['extra']).isNotEmpty) role,
    ];
    final fixable = withExtra.length == 1 ? withExtra.first : null;
    Widget content;
    if (_error != null) {
      content = Text(arabic ? 'تعذّر الفحص. حاول مرة أخرى.' : 'The check failed. Try again.');
    } else if (items == null) {
      content = const SizedBox(height: 60, child: Center(child: CircularProgressIndicator()));
    } else if (withExtra.isEmpty) {
      content = Text(
        arabic
            ? 'صلاحيات الأدوار الأساسية مطابقة للمفروض في النسخة الحالية.'
            : 'The starter roles match the current policy.',
        key: const Key('policyCheckClean'),
      );
    } else {
      content = SingleChildScrollView(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              arabic
                  ? 'الأدوار دي عندها صلاحيات زيادة عن الصلاحيات المفروضة للمحاسب في النسخة الحالية. مفيش حاجة اتغيّرت. الإزالة بتتم بضغطة منك فقط.'
                  : 'These roles hold permissions beyond the current policy. Nothing has changed. Removal happens only when you press the button.',
            ),
            for (final role in withExtra) ...[
              const SizedBox(height: 12),
              Text(
                '${text(role, 'nameAr')} (${text(role, 'code')}): ${_codes(role['extra']).length}',
                style: const TextStyle(fontWeight: FontWeight.bold),
              ),
              SelectableText(_codes(role['extra']).join('\n'), style: const TextStyle(fontSize: 12)),
              // one role with extras puts its button beside «إغلاق», so the two read as one row
              if (fixable == null)
                Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: FilledButton(
                    key: Key('policyFix-${text(role, 'code')}'),
                    style: FilledButton.styleFrom(minimumSize: const Size(140, 44)),
                    onPressed: _busy ? null : () => _fix(role),
                    child: Text(arabic ? 'إزالة الزيادة' : 'Remove the extra'),
                  ),
                ),
            ],
          ],
        ),
      );
    }
    return AlertDialog(
      title: Text(arabic ? 'فحص الأدوار الأساسية' : 'Starter roles check'),
      content: SizedBox(width: 520, child: content),
      actions: [
        if (fixable != null)
          FilledButton(
            key: Key('policyFix-${text(fixable, 'code')}'),
            style: FilledButton.styleFrom(minimumSize: const Size(140, 44)),
            onPressed: _busy ? null : () => _fix(fixable),
            child: Text(arabic ? 'إزالة الزيادة' : 'Remove the extra'),
          ),
        OutlinedButton(
          style: OutlinedButton.styleFrom(minimumSize: const Size(140, 44)),
          onPressed: () => Navigator.of(context).pop(),
          child: Text(arabic ? 'إغلاق' : 'Close'),
        ),
      ],
    );
  }
}
