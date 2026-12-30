import '../../core/error/app_error_text.dart';

import 'dart:convert';

import 'package:flutter/material.dart';

import '../../app/router/draft_exit_guard.dart';
import '../../app/theme/design_tokens.dart';
import '../../core/json/json_utils.dart';
import '../../core/text/western_digits.dart';
import '../../core/error/failure.dart';
import '../extensions/l10n_extension.dart';
import '../utils/today.dart';
import 'confirm_dialog.dart';
import 'app_error_dialog.dart';
import 'field_option.dart';
import 'searchable_select_field.dart';
import '../../core/text/search_text.dart';

export 'field_option.dart' show FieldOption;

/// What kind of input a field collects.
enum FieldKind {
  text,
  multiline,
  decimal,
  integer,
  date,
  toggle,
  select,
  multiSelect,
}

/// Declarative description of one input in a [showFormSheet].
///
/// Screens describe their fields and get a validated map back, so every form
/// in the application validates, lays out and cancels the same way.
class FieldSpec {
  const FieldSpec(
    this.key,
    this.label, {
    this.kind = FieldKind.text,
    this.defaultToday = false,
    this.required = false,
    this.helper,
    this.options = const [],
    this.searchable = false,
    this.maxLines = 1,
    this.emptyValue,
    this.clearable = false,
    this.obscure = false,
    this.validator,
    this.maxLength,
    this.minLength,
    this.email = false,
    this.minInteger,
    this.maxInteger,
    this.nullWhenEmpty = false,
    this.dependsOn,
    this.optionsBy = const {},
    this.showWhenField,
    this.showWhenValues = const {},
    this.section,
  });

  /// A heading shown above this field, to group a long form into a few parts.
  /// It is display only: it adds no value to the form.
  final String? section;

  /// Additional source-grounded domain constraints, applied before submit.
  final String? Function(String value)? validator;
  final int? maxLength, minLength, minInteger, maxInteger;
  final bool email;

  /// Send explicit null to clear a nullable optional API field.
  final bool nullWhenEmpty;

  final String key;
  final String label;

  /// A date field that records something happening now starts at today's date
  /// instead of empty: the date of a voucher, a claim, a purchase. A planned
  /// date - a due date, an end, an expected date - leaves it false and starts
  /// empty, because a default there would be a wrong answer waiting to be
  /// saved.
  final FieldKind kind;
  final bool required;
  final String? helper;
  final List<FieldOption> options;

  /// A select whose choices depend on another select's value: [optionsBy] maps
  /// the other field's value to this field's choices. Changing the other field
  /// clears this one, so a choice from the old parent is never submitted.
  final String? dependsOn;
  final Map<String, List<FieldOption>> optionsBy;

  /// Shown only while the select named [showWhenField] holds one of
  /// [showWhenValues]. A hidden field is not validated and not submitted.
  final String? showWhenField;
  final Set<String> showWhenValues;

  /// Use a searchable name picker instead of a dropdown for long reference lists.
  final bool searchable;
  final int maxLines;

  /// Explicit payload when an optional field is blank; null keeps omission.
  final String? emptyValue;

  /// Optional date fields can expose a clear button in addition to the picker.
  final bool clearable;

  /// A date field that records something happening now starts at today's date
  /// instead of empty: the date of a voucher, a claim, a purchase. A planned
  /// date - a due date, an end, an expected date - leaves it false and starts
  /// empty, because a default there would be a wrong answer waiting to be
  /// saved.
  final bool defaultToday;

  /// Sensitive fields must not be shown in clear text or offered to the IME.
  final bool obscure;
}

/// The server may have committed a non-idempotent submission despite an
/// error response. The caller must refresh the relevant lists before throwing
/// this, and the form will prevent an immediate blind retry.
class UncertainFormSubmission implements Exception {
  const UncertainFormSubmission(this.cause);
  final Object cause;
}

/// A nested confirmation was cancelled before a request was sent. Leave the
/// form open without treating the cancellation as a server error.
class FormSubmissionCancelled implements Exception {
  const FormSubmissionCancelled();
}

/// Opens a modal form built from [fields].
///
/// Returns the entered values keyed by [FieldSpec.key], or null if the user
/// cancelled. Amounts are returned as the exact text the user typed; nothing
/// is converted to a double.
Future<Json?> showFormSheet(
  BuildContext context, {
  required String title,
  required List<FieldSpec> fields,
  Json? initial,
  String? submitLabel,
  bool readOnly = false,
  Future<void> Function(Json values)? onSubmit,
  DraftExitRelay? exitRelay,
}) {
  return showDialog<Json>(
    context: context,
    barrierDismissible: false,
    builder: (context) => _FormSheet(
      title: title,
      fields: fields,
      initial: initial ?? const {},
      submitLabel: submitLabel,
      readOnly: readOnly,
      onSubmit: onSubmit,
      exitRelay: exitRelay,
    ),
  );
}

class _FormSheet extends StatefulWidget {
  const _FormSheet({
    required this.title,
    required this.fields,
    required this.initial,
    this.submitLabel,
    this.readOnly = false,
    this.onSubmit,
    this.exitRelay,
  });

  final String title;
  final List<FieldSpec> fields;
  final Json initial;
  final String? submitLabel;
  final bool readOnly;
  final Future<void> Function(Json values)? onSubmit;
  final DraftExitRelay? exitRelay;

  @override
  State<_FormSheet> createState() => _FormSheetState();
}

class _FormSheetState extends State<_FormSheet> {
  final _formKey = GlobalKey<FormState>();
  final _controllers = <String, TextEditingController>{};
  final _toggles = <String, bool>{};
  final _selections = <String, String?>{};
  final _multiSelections = <String, Set<String>>{};
  final _multiSearch = <String, String>{};
  final _fieldErrors = <String, String>{};
  final _fieldKeys = <String, GlobalKey<FormFieldState>>{};
  final _focusNodes = <String, FocusNode>{};
  late final String _initialSnapshot;
  bool _confirmingExit = false, _saving = false, _uncertain = false;

  @override
  void initState() {
    super.initState();
    for (final field in widget.fields) {
      _fieldKeys[field.key] = GlobalKey<FormFieldState>();
      _focusNodes[field.key] = FocusNode();
      final raw = widget.initial[field.key];
      switch (field.kind) {
        case FieldKind.toggle:
          _toggles[field.key] = raw is bool ? raw : false;
        case FieldKind.select:
          _selections[field.key] = raw?.toString();
        case FieldKind.multiSelect:
          _multiSelections[field.key] = raw is List
              ? raw.map((value) => value.toString()).toSet()
              : <String>{};
        case FieldKind.date:
          // A new record starts on today's date when the field records
          // something happening now; an existing record keeps its own date.
          final stored = raw?.toString().split('T').first ?? '';
          _controllers[field.key] = TextEditingController(
            text: isBlankDate(stored) && field.defaultToday
                ? isoToday()
                : stored,
          );
        default:
          _controllers[field.key] = TextEditingController(
            text: raw?.toString() ?? '',
          );
      }
    }
    _initialSnapshot = _snapshot();
    widget.exitRelay?.attach(_leaveForRoute);
  }

  String _snapshot() => jsonEncode({
    'text': {
      for (final entry in _controllers.entries) entry.key: entry.value.text,
    },
    'toggles': _toggles,
    'selections': _selections,
    'multi': {
      for (final entry in _multiSelections.entries)
        entry.key: (entry.value.toList()..sort()),
    },
  });

  Future<bool> _canLeave() async {
    if (_confirmingExit || _saving) return false;
    if (!widget.readOnly && (_uncertain || _snapshot() != _initialSnapshot)) {
      _confirmingExit = true;
      try {
        final arabic = Localizations.localeOf(context).languageCode == 'ar';
        final discard = await confirmAction(
          context,
          title: arabic ? 'تغييرات غير محفوظة' : 'Unsaved changes',
          message: _uncertain
              ? (arabic
                    ? 'قد تكون العملية قد اكتملت. أغلق النموذج وراجع القائمة قبل إنشاء سجل آخر.'
                    : 'The operation may have completed. Close this form and review the list before creating another record.')
              : (arabic
                    ? 'الخروج دون حفظ المدخلات؟'
                    : 'Leave without saving your changes?'),
          confirmLabel: arabic ? 'الخروج دون حفظ' : 'Discard changes',
          destructive: true,
        );
        if (!discard || !mounted) return false;
      } finally {
        _confirmingExit = false;
      }
    }
    return mounted;
  }

  Future<void> _close() async {
    if (await _canLeave() && mounted) Navigator.of(context).pop();
  }

  /// A routed navigation or sign-out must also remove the dialog after the
  /// user confirms. Otherwise it can remain on top of the destination page.
  Future<bool> _leaveForRoute() async {
    if (!await _canLeave() || !mounted) return false;
    Navigator.of(context).pop();
    return true;
  }

  @override
  void dispose() {
    widget.exitRelay?.detach(_leaveForRoute);
    for (final controller in _controllers.values) {
      controller.dispose();
    }
    for (final node in _focusNodes.values) {
      node.dispose();
    }
    super.dispose();
  }

  bool _visible(FieldSpec field) =>
      field.showWhenField == null ||
      field.showWhenValues.contains(_selections[field.showWhenField]);

  /// The refusal names the field. "This field is required" on a form with
  /// fourteen boxes tells the person that something is missing and nothing
  /// about which one, and the box is not always the one they were looking at.
  String _requiredMessage(FieldSpec field) {
    final ar = Localizations.localeOf(context).languageCode == 'ar';
    return ar ? '«${field.label}» مطلوب' : '${field.label} is required';
  }

  String? _validate(FieldSpec field, String? value) {
    if (_fieldErrors.containsKey(field.key)) return _fieldErrors[field.key];
    final text = value?.trim() ?? '';
    if (field.required && text.isEmpty) return _requiredMessage(field);
    if (text.isEmpty) return null;
    final ar = Localizations.localeOf(context).languageCode == 'ar';
    if (field.maxLength != null && text.length > field.maxLength!) {
      return ar
          ? 'الحد الأقصى ${field.maxLength} حرفًا'
          : 'Use no more than ${field.maxLength} characters';
    }
    if (field.minLength != null && text.length < field.minLength!) {
      return ar
          ? 'أدخل ${field.minLength} أحرف على الأقل'
          : 'Use at least ${field.minLength} characters';
    }
    if (field.email && !RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$').hasMatch(text)) {
      return ar ? 'أدخل بريدًا إلكترونيًا صحيحًا' : 'Enter a valid email';
    }
    if (field.minInteger != null || field.maxInteger != null) {
      final number = int.tryParse(text);
      if (number == null ||
          (field.minInteger != null && number < field.minInteger!) ||
          (field.maxInteger != null && number > field.maxInteger!)) {
        final low = field.minInteger;
        final high = field.maxInteger;
        if (low != null && high != null) {
          return ar
              ? 'أدخل عددًا صحيحًا بين $low و$high.'
              : 'Enter a whole number between $low and $high.';
        }
        if (low != null) {
          return ar ? 'أدخل عددًا صحيحًا لا يقل عن $low.' : 'Enter a whole number of $low or more.';
        }
        return ar ? 'أدخل عددًا صحيحًا لا يزيد على $high.' : 'Enter a whole number of $high or less.';
      }
    }
    final reason = field.validator?.call(text);
    if (reason != null) return reason;
    switch (field.kind) {
      case FieldKind.decimal:
        // Amounts stay text all the way to the API, so validate the shape
        // rather than parsing into a double.
        if (!RegExp(r'^\d{1,15}(\.\d{1,4})?$').hasMatch(text)) {
          return context.l10n.invalidNumber;
        }
      case FieldKind.integer:
        if (!RegExp(r'^\d{1,9}$').hasMatch(text)) {
          return context.l10n.invalidNumber;
        }
      default:
        break;
    }
    return null;
  }

  Future<void> _pickDate(FieldSpec field) async {
    final controller = _controllers[field.key]!;
    final now = DateTime.now();
    final initial = DateTime.tryParse(controller.text) ?? now;
    final defaultFirst = DateTime(now.year - 5);
    final defaultLast = DateTime(now.year + 5, 12, 31);
    // Historical or future records must remain editable; showDatePicker
    // asserts when its initial value lies outside the supplied range.
    final first = initial.isBefore(defaultFirst)
        ? DateTime(initial.year)
        : defaultFirst;
    final last = initial.isAfter(defaultLast)
        ? DateTime(initial.year, 12, 31)
        : defaultLast;
    final picked = await showDatePicker(
      context: context,
      initialDate: initial,
      firstDate: first,
      lastDate: last,
    );
    if (picked != null && mounted) {
      setState(() {
        controller.text =
            '${picked.year.toString().padLeft(4, '0')}-'
            '${picked.month.toString().padLeft(2, '0')}-'
            '${picked.day.toString().padLeft(2, '0')}';
        _fieldErrors.remove(field.key);
      });
      _fieldKeys[field.key]?.currentState?.validate();
    }
  }

  Future<void> _submit() async {
    if (_saving ||
        _uncertain ||
        _confirmingExit ||
        !(_formKey.currentState?.validate() ?? false)) {
      return;
    }
    final result = <String, dynamic>{};
    for (final field in widget.fields) {
      if (!_visible(field)) continue;
      switch (field.kind) {
        case FieldKind.toggle:
          result[field.key] = _toggles[field.key] ?? false;
        case FieldKind.select:
          final value = _selections[field.key];
          if (value != null && value.isNotEmpty) result[field.key] = value;
        case FieldKind.multiSelect:
          // Sent even when empty, because clearing every choice is a
          // meaningful edit: a user with no roles, a role with no rights.
          result[field.key] = (_multiSelections[field.key] ?? <String>{})
              .toList(growable: false);
        default:
          final text = _controllers[field.key]!.text.trim();
          if (text.isNotEmpty) {
            result[field.key] = text;
          } else if (field.nullWhenEmpty) {
            result[field.key] = null;
          } else if (field.emptyValue != null) {
            result[field.key] = field.emptyValue;
          }
      }
    }
    if (widget.onSubmit == null) {
      Navigator.of(context).pop(result);
      return;
    }
    setState(() => _saving = true);
    try {
      await widget.onSubmit!(result);
      if (mounted) Navigator.of(context).pop(result);
    } catch (caught) {
      // A request wrapper must not hide an explicit validation refusal.
      // Only structured 400/422 field errors are safe to unwrap here; an
      // unknown transport/process outcome keeps its existing retry lock.
      final cause = caught is UncertainFormSubmission ? caught.cause : caught;
      final error =
          cause is ApiFailure &&
              const {400, 422}.contains(cause.statusCode) &&
              cause.fieldErrors.isNotEmpty
          ? cause
          : caught;
      // The analyzer only accepts a plain mounted check before a State context
      // is used across an await; a compound condition left this one flagged.
      if (error is FormSubmissionCancelled) return;
      if (mounted) {
        if (error is ApiFailure && error.fieldErrors.isNotEmpty) {
          setState(() {
            _fieldErrors
              ..clear()
              ..addAll(error.fieldErrors);
          });
          _formKey.currentState?.validate();
          final first = widget.fields
              .where((field) => _fieldErrors.containsKey(field.key))
              .firstOrNull;
          // Errors the server attached to something this form has no field
          // for (a nested line, a rule that spans fields) are not lost: they
          // are shown in the ordinary error dialog, separately from the fields.
          final known = widget.fields.map((field) => field.key).toSet();
          final unmatched = {
            for (final entry in error.fieldErrors.entries)
              if (!known.contains(entry.key)) entry.key: entry.value,
          };
          if (first != null) {
            final fieldContext = _fieldKeys[first.key]?.currentContext;
            // The context belongs to a field that the await above may have
            // taken off the screen; ask the context itself, not only the State.
            if (fieldContext != null && fieldContext.mounted) {
              Scrollable.ensureVisible(fieldContext);
              _focusNodes[first.key]?.requestFocus();
            }
            if (unmatched.isEmpty) return;
            await showAppErrorMessage(
              context,
              describeFieldErrors(
                unmatched,
                isArabic: Localizations.localeOf(context).languageCode == 'ar',
              ),
            );
            return;
          }
        }
        if (error is UncertainFormSubmission) setState(() => _uncertain = true);
        await showAppError(
          context,
          error is UncertainFormSubmission ? error.cause : error,
        );
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _close();
      },
      child: AlertDialog(
        title: Text(widget.title),
        content: SizedBox(
          width: 440,
          child: SingleChildScrollView(
            padding: const EdgeInsets.only(top: AppSpacing.xs),
            child: AbsorbPointer(
              absorbing: _saving || _uncertain,
              child: Form(
                key: _formKey,
                autovalidateMode: AutovalidateMode.onUserInteraction,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (_uncertain)
                      Padding(
                        padding: const EdgeInsets.only(bottom: AppSpacing.md),
                        child: Text(
                          Localizations.localeOf(context).languageCode == 'ar'
                              ? 'قد تكون العملية قد اكتملت. راجع القائمة قبل إنشاء سجل آخر؛ لا يمكن إعادة الإرسال من هذا النموذج.'
                              : 'The operation may have completed. Review the list before creating another record; this form cannot be resubmitted.',
                        ),
                      ),
                    for (final field in widget.fields)
                      if (_visible(field)) ...[
                        if (field.section != null)
                          Align(
                            alignment: AlignmentDirectional.centerStart,
                            child: Padding(
                              padding: const EdgeInsets.only(top: AppSpacing.md, bottom: AppSpacing.sm),
                              child: Text(
                                field.section!,
                                key: ValueKey('form-section-${field.key}'),
                                style: Theme.of(context).textTheme.titleSmall,
                              ),
                            ),
                          ),
                        _buildField(field),
                      ],
                  ],
                ),
              ),
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: _saving ? null : _close,
            child: Text(widget.readOnly ? l10n.close : l10n.cancel),
          ),
          if (!widget.readOnly)
            FilledButton(
              onPressed: _saving || _uncertain ? null : _submit,
              child: Text(widget.submitLabel ?? l10n.save),
            ),
        ],
      ),
    );
  }

  Widget _buildField(FieldSpec field) {
    final padding = const EdgeInsets.only(bottom: AppSpacing.md);
    switch (field.kind) {
      case FieldKind.toggle:
        return Padding(
          padding: padding,
          child: Focus(
            focusNode: _focusNodes[field.key],
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SwitchListTile(
                  key: _fieldKeys[field.key],
                  contentPadding: EdgeInsets.zero,
                  title: Text(field.label),
                  subtitle: field.helper == null ? null : Text(field.helper!),
                  value: _toggles[field.key] ?? false,
                  onChanged: widget.readOnly
                      ? null
                      : (value) => setState(() {
                          _toggles[field.key] = value;
                          _fieldErrors.remove(field.key);
                        }),
                ),
                if (_fieldErrors[field.key] case final error?)
                  Padding(
                    padding: const EdgeInsetsDirectional.only(
                      start: 16,
                      bottom: 8,
                    ),
                    child: Text(
                      error,
                      style: TextStyle(
                        color: Theme.of(context).colorScheme.error,
                      ),
                    ),
                  ),
              ],
            ),
          ),
        );
      case FieldKind.select:
        if (field.searchable) {
          return Padding(
            padding: padding,
            child: SearchableSelectField(
              fieldKey: _fieldKeys[field.key],
              value: _selections[field.key],
              options: field.options,
              enabled: !widget.readOnly,
              decoration: InputDecoration(
                labelText: field.label,
                helperText: field.helper,
                helperMaxLines: 4,
              ),
              validator: (value) {
                final serverError = _fieldErrors[field.key];
                if (serverError != null) return serverError;
                if (field.required && (value == null || value.isEmpty)) {
                  return _requiredMessage(field);
                }
                return null;
              },
              onChanged: (value) {
                setState(() {
                  _selections[field.key] = value;
                  _fieldErrors.remove(field.key);
                });
                _fieldKeys[field.key]?.currentState?.validate();
              },
            ),
          );
        }
        return Padding(
          padding: padding,
          child: DropdownButtonFormField<String>(
            key: field.dependsOn == null
                ? _fieldKeys[field.key]
                : ValueKey('${field.key}|${_selections[field.dependsOn]}'),
            focusNode: _focusNodes[field.key],
            isExpanded: true,
            initialValue: _selections[field.key],
            decoration: InputDecoration(
              labelText: field.label,
              helperText: field.helper,
              helperMaxLines: 4,
            ),
            items: [
              for (final option in field.dependsOn == null
                  ? field.options
                  : (field.optionsBy[_selections[field.dependsOn]] ??
                        const <FieldOption>[]))
                ...[
                  if (option.heading != null)
                    DropdownMenuItem<String>(
                      key: ValueKey('option-heading-${option.heading}'),
                      enabled: false,
                      child: Text(
                        option.heading!,
                        style: Theme.of(context).textTheme.labelMedium?.copyWith(
                          fontWeight: FontWeight.w700,
                          color: Theme.of(context).colorScheme.primary,
                        ),
                      ),
                    ),
                  DropdownMenuItem<String>(
                    value: option.value,
                    enabled: option.enabled,
                    child: Text(option.label),
                  ),
                ],
            ],
            validator: (value) {
              final serverError = _fieldErrors[field.key];
              if (serverError != null) return serverError;
              if (field.required && (value == null || value.isEmpty)) {
                return _requiredMessage(field);
              }
              return null;
            },
            onChanged: widget.readOnly
                ? null
                : (value) {
                    setState(() {
                      _selections[field.key] = value;
                      _fieldErrors.remove(field.key);
                      for (final other in widget.fields) {
                        if (other.dependsOn == field.key) {
                          _selections[other.key] = null;
                        }
                      }
                    });
                    _fieldKeys[field.key]?.currentState?.validate();
                  },
          ),
        );
      case FieldKind.multiSelect:
        return Padding(
          padding: padding,
          child: Focus(
            focusNode: _focusNodes[field.key],
            child: Column(
              key: _fieldKeys[field.key],
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  field.label,
                  style: Theme.of(context).textTheme.labelLarge?.copyWith(
                    color: Theme.of(context).colorScheme.onSurfaceVariant,
                  ),
                ),
                if (field.helper != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 2),
                    child: Text(
                      field.helper!,
                      style: Theme.of(context).textTheme.bodySmall?.copyWith(
                        color: Theme.of(context).colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ),
                const SizedBox(height: AppSpacing.sm),
                if (field.options.length > 5)
                  TextField(
                    decoration: InputDecoration(
                      isDense: true,
                      prefixIcon: const Icon(Icons.search_rounded),
                      hintText: MaterialLocalizations.of(context)
                          .searchFieldLabel,
                    ),
                    onChanged: (value) => setState(() {
                      _multiSearch[field.key] = value.trim().toLowerCase();
                    }),
                  ),
                Wrap(
                  spacing: AppSpacing.sm,
                  runSpacing: AppSpacing.xs,
                  children: [
                    for (final option in field.options.where((option) {
                      final query = _multiSearch[field.key] ?? '';
                      return query.isEmpty ||
                          option.label.containsSearch(query);
                    }))
                      FilterChip(
                        label: Text(option.label),
                        selected:
                            _multiSelections[field.key]?.contains(
                              option.value,
                            ) ??
                            false,
                        onSelected:
                            widget.readOnly ||
                                (!option.enabled &&
                                    !(_multiSelections[field.key]?.contains(
                                          option.value,
                                        ) ??
                                        false))
                            ? null
                            : (selected) => setState(() {
                                final chosen =
                                    _multiSelections[field.key] ?? <String>{};
                                if (selected) {
                                  chosen.add(option.value);
                                } else {
                                  chosen.remove(option.value);
                                }
                                _multiSelections[field.key] = chosen;
                                _fieldErrors.remove(field.key);
                              }),
                      ),
                  ],
                ),
                if (_fieldErrors[field.key] case final error?)
                  Padding(
                    padding: const EdgeInsetsDirectional.only(top: 8),
                    child: Text(
                      error,
                      style: TextStyle(
                        color: Theme.of(context).colorScheme.error,
                      ),
                    ),
                  ),
              ],
            ),
          ),
        );
      case FieldKind.date:
        return Padding(
          padding: padding,
          child: TextFormField(
            key: _fieldKeys[field.key],
            focusNode: _focusNodes[field.key],
            controller: _controllers[field.key],
            readOnly: true,
            decoration: InputDecoration(
              labelText: field.label,
              helperText: field.helper,
              helperMaxLines: 4,
              suffixIcon:
                  field.clearable &&
                      !widget.readOnly &&
                      _controllers[field.key]!.text.isNotEmpty
                  ? IconButton(
                      tooltip:
                          Localizations.localeOf(context).languageCode == 'ar'
                          ? 'مسح التاريخ'
                          : 'Clear date',
                      onPressed: () {
                        setState(() {
                          _controllers[field.key]!.clear();
                          _fieldErrors.remove(field.key);
                        });
                        _fieldKeys[field.key]?.currentState?.validate();
                      },
                      icon: const Icon(Icons.clear),
                    )
                  : const Icon(Icons.calendar_today_outlined),
            ),
            onTap: widget.readOnly ? null : () => _pickDate(field),
            validator: (value) => _validate(field, value),
          ),
        );
      default:
        return Padding(
          padding: padding,
          child: TextFormField(
            key: _fieldKeys[field.key],
            focusNode: _focusNodes[field.key],
            controller: _controllers[field.key],
            readOnly: widget.readOnly,
            obscureText: field.obscure,
            enableSuggestions: !field.obscure,
            autocorrect: !field.obscure,
            enableIMEPersonalizedLearning: !field.obscure,
            maxLines: field.kind == FieldKind.multiline ? field.maxLines : 1,
            inputFormatters: field.kind == FieldKind.decimal || field.kind == FieldKind.integer
                ? const [WesternDigitsFormatter()]
                : null,
            keyboardType: switch (field.kind) {
              FieldKind.decimal => const TextInputType.numberWithOptions(
                decimal: true,
              ),
              FieldKind.integer => TextInputType.number,
              _ => TextInputType.text,
            },
            decoration: InputDecoration(
              labelText: field.label,
              helperText: field.helper,
              helperMaxLines: 4,
            ),
            validator: (value) => _validate(field, value),
            onChanged: (_) => setState(() => _fieldErrors.remove(field.key)),
          ),
        );
    }
  }
}
