part of '../admin_screen.dart';

class _PermissionsDialog extends ConsumerStatefulWidget {
  const _PermissionsDialog({
    required this.title,
    required this.selected,
    this.inherited = const <String>{},
    required this.exitRelay,
    required this.onSubmit,
  });

  final String title;
  final Set<String> selected;

  /// Permissions the person already has through a job role: shown ticked and
  /// locked, never sent as a direct grant.
  final Set<String> inherited;
  final DraftExitRelay exitRelay;
  final Future<void> Function(Set<String>) onSubmit;

  @override
  ConsumerState<_PermissionsDialog> createState() => _PermissionsDialogState();
}

class _PermissionsDialogState extends ConsumerState<_PermissionsDialog> {
  late final Set<String> _selected = {...widget.selected};
  bool _saving = false, _uncertain = false, _confirmingExit = false;

  @override
  void initState() {
    super.initState();
    widget.exitRelay.attach(_leaveForRoute);
  }

  @override
  void dispose() {
    widget.exitRelay.detach(_leaveForRoute);
    super.dispose();
  }

  Future<bool> _canLeave() async {
    if (_saving || _confirmingExit) return false;
    if (_uncertain ||
        _selected.length != widget.selected.length ||
        !widget.selected.containsAll(_selected)) {
      _confirmingExit = true;
      try {
        final arabic = Localizations.localeOf(context).languageCode == 'ar';
        final ok = await confirmAction(
          context,
          title: arabic ? 'تغييرات غير محفوظة' : 'Unsaved changes',
          message: _uncertain
              ? (arabic
                    ? 'قد تكون العملية قد اكتملت. راجع الصلاحيات قبل التكرار.'
                    : 'The operation may have completed. Review permissions before retrying.')
              : (arabic
                    ? 'الخروج دون حفظ المدخلات؟'
                    : 'Leave without saving your changes?'),
          confirmLabel: arabic ? 'الخروج دون حفظ' : 'Discard changes',
          destructive: true,
        );
        if (!ok || !mounted) return false;
      } finally {
        _confirmingExit = false;
      }
    }
    return mounted;
  }

  Future<void> _close() async {
    if (await _canLeave() && mounted) Navigator.of(context).pop();
  }

  Future<bool> _leaveForRoute() async {
    if (!await _canLeave() || !mounted) return false;
    Navigator.of(context).pop();
    return true;
  }

  bool _validCatalogue(Json? catalogue) {
    final raw = catalogue?['items'];
    if (raw is! List) return false;
    final items = listOf(raw);
    if (raw.length != items.length ||
        items.any((item) => text(item, 'code').isEmpty)) {
      return false;
    }
    return {for (final item in items) text(item, 'code')}.length ==
        items.length;
  }

  Future<void> _submit() async {
    if (_saving ||
        _uncertain ||
        _confirmingExit ||
        !_validCatalogue(ref.read(permissionsProvider).asData?.value)) {
      return;
    }
    if (_selected.length == widget.selected.length &&
        widget.selected.containsAll(_selected)) {
      // A no-op must not replace newer grants read by another administrator.
      Navigator.of(context).pop(true);
      return;
    }
    setState(() => _saving = true);
    try {
      // The warnings come from the rules the server published with the
      // catalogue, applied here as the boxes are ticked, so the preview costs
      // no request and cannot disagree with the server: both read one list.
      final warnings = _warningsFor(_selected);
      if (warnings.isNotEmpty && mounted) {
        final proceed = await _confirmWarnings(warnings);
        if (!proceed) {
          setState(() => _saving = false);
          return;
        }
      }
      await widget.onSubmit(Set<String>.from(_selected));
      if (mounted) Navigator.of(context).pop(true);
    } catch (error) {
      if (mounted) {
        setState(() => _uncertain = true);
        await showAppError(context, error);
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  /// The warnings the server's published rules give for this set, in the
  /// person's language. A rule is an exact code or a prefix ending in a dot,
  /// and the catalogue is the only place those rules are written down.
  List<String> _warningsFor(Set<String> codes) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final catalogue = ref.read(permissionsProvider).asData?.value;
    final warnings = <String>[];
    for (final rule in listOf(catalogue?['warnings'])) {
      final match = text(rule, 'match');
      if (match.isEmpty) continue;
      final hit = match.endsWith('.')
          ? codes.any((code) => code.startsWith(match))
          : codes.contains(match);
      if (!hit) continue;
      final message = arabic
          ? text(rule, 'messageAr', fallback: text(rule, 'messageEn'))
          : text(rule, 'messageEn', fallback: text(rule, 'messageAr'));
      if (message.isNotEmpty && !warnings.contains(message)) {
        warnings.add(message);
      }
    }
    return warnings;
  }

  Future<bool> _confirmWarnings(List<String> warnings) async {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final answer = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(arabic ? 'راجع هذه الصلاحيات' : 'Review these permissions'),
        content: SizedBox(
          width: 460,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                arabic
                    ? 'هذه المجموعة تمنح ${_selected.length} صلاحية، ومنها ما يستحق مراجعة:'
                    : 'This set grants ${_selected.length} permission(s), and some deserve a second look:',
              ),
              const SizedBox(height: 8),
              for (final warning in warnings)
                Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Icon(Icons.warning_amber_rounded, size: 18),
                      const SizedBox(width: 8),
                      Expanded(child: Text(warning)),
                    ],
                  ),
                ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(context.l10n.cancel),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(arabic ? 'متابعة الحفظ' : 'Save anyway'),
          ),
        ],
      ),
    );
    return answer ?? false;
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final async = ref.watch(permissionsProvider);

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _close();
      },
      child: AlertDialog(
        title: Text(widget.title),
        content: SizedBox(
          width: 520,
          height: 480,
          child: async.when(
            loading: () => const LoadingView(),
            error: (error, _) => ErrorView(
              message: error,
              onRetry: () => ref.invalidate(permissionsProvider),
            ),
            data: (catalogue) {
              if (!_validCatalogue(catalogue)) {
                return ErrorView(
                  message: const FormatException(),
                  onRetry: () => ref.invalidate(permissionsProvider),
                );
              }
              final items = listOf(catalogue['items']);
              final grouped = listOf(catalogue['modules']);
              final isArabic =
                  Localizations.localeOf(context).languageCode == 'ar';
              final sections = grouped.isNotEmpty
                  ? grouped
                        .map(
                          (m) => (text(m, 'module'), listOf(m['permissions'])),
                        )
                        .toList(growable: false)
                  : [
                      for (final module in {
                        for (final p in items) text(p, 'module'),
                      })
                        (
                          module,
                          items
                              .where((p) => text(p, 'module') == module)
                              .toList(growable: false),
                        ),
                    ];

              final known = {for (final item in items) text(item, 'code')};
              final unavailable = _selected.difference(known).toList()..sort();
              return AbsorbPointer(
                absorbing: _saving || _uncertain,
                child: Column(
                  children: [
                    if (_uncertain)
                      Text(
                        isArabic
                            ? 'قد تكون العملية قد اكتملت. راجع الصلاحيات قبل تكرار الحفظ.'
                            : 'The operation may have completed. Review permissions before saving again.',
                      ),
                    Wrap(
                      spacing: 8,
                      children: [
                        TextButton(
                          onPressed: () => setState(() {
                            _selected.addAll(
                              items
                                  .map((p) => text(p, 'code'))
                                  .where((c) => !widget.inherited.contains(c)),
                            );
                          }),
                          child: Text(l10n.selectAll),
                        ),
                        TextButton(
                          onPressed: () => setState(_selected.clear),
                          child: Text(l10n.clearAll),
                        ),
                        Padding(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 8,
                            vertical: 12,
                          ),
                          child: Text(
                            isArabic
                                ? '${_selected.length} محددة'
                                : '${_selected.length} selected',
                          ),
                        ),
                      ],
                    ),
                    if (_warningsFor(_selected).isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 8),
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            const Icon(Icons.warning_amber_rounded, size: 18),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                isArabic
                                    ? '${_warningsFor(_selected).length} من الصلاحيات المختارة تستحق مراجعة قبل الحفظ.'
                                    : '${_warningsFor(_selected).length} of the selected permissions deserve a second look before saving.',
                              ),
                            ),
                          ],
                        ),
                      ),
                    Expanded(
                      child: ListView(
                        children: [
                          for (final code in unavailable)
                            CheckboxListTile(
                              value: true,
                              title: Text(
                                isArabic
                                    ? 'صلاحية غير متاحة'
                                    : 'Unavailable permission',
                              ),
                              subtitle: Text(code),
                              onChanged: (_) =>
                                  setState(() => _selected.remove(code)),
                            ),
                          for (final section in sections)
                            _moduleSection(section.$1, section.$2, isArabic),
                        ],
                      ),
                    ),
                  ],
                ),
              );
            },
          ),
        ),
        actions: [
          TextButton(
            onPressed: _saving ? null : _close,
            child: Text(l10n.cancel),
          ),
          FilledButton(
            onPressed:
                _saving || _uncertain || !_validCatalogue(async.asData?.value)
                ? null
                : _submit,
            child: Text(l10n.save),
          ),
        ],
      ),
    );
  }

  Widget _moduleSection(String module, List<Json> permissions, bool isArabic) {
    final l10n = context.l10n;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 12, bottom: 4),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  module,
                  style: Theme.of(context).textTheme.titleSmall,
                ),
              ),
              TextButton(
                onPressed: () => setState(() {
                  for (final p in permissions) {
                    if (!widget.inherited.contains(text(p, 'code'))) {
                      _selected.add(text(p, 'code'));
                    }
                  }
                }),
                child: Text(l10n.selectAll),
              ),
              TextButton(
                onPressed: () => setState(() {
                  for (final p in permissions) {
                    _selected.remove(text(p, 'code'));
                  }
                }),
                child: Text(l10n.clearAll),
              ),
            ],
          ),
        ),
        for (final permission in permissions)
          CheckboxListTile(
            dense: true,
            contentPadding: EdgeInsets.zero,
            value:
                _selected.contains(text(permission, 'code')) ||
                widget.inherited.contains(text(permission, 'code')),
            title: Text(
              isArabic
                  ? text(
                      permission,
                      'nameAr',
                      fallback: text(permission, 'code'),
                    )
                  : text(
                      permission,
                      'nameEn',
                      fallback: text(permission, 'code'),
                    ),
            ),
            subtitle: Text(
              widget.inherited.contains(text(permission, 'code'))
                  ? '${text(permission, 'code')} — ${isArabic ? 'من الدور الوظيفي' : 'from the job role'}'
                  : text(permission, 'code'),
            ),
            onChanged: widget.inherited.contains(text(permission, 'code'))
                ? null
                : (checked) => setState(() {
              final code = text(permission, 'code');
              if (checked ?? false) {
                _selected.add(code);
              } else {
                _selected.remove(code);
              }
            }),
          ),
      ],
    );
  }
}

// ═════════════════════════════════════════════════════════ audit trail
