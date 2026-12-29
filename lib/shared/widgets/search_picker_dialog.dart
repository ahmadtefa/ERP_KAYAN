import 'package:flutter/material.dart';

import '../../core/text/search_text.dart';

/// One choice in a search picker: what is stored, what is read, and what the
/// search matches against.
class SearchPickerOption {
  const SearchPickerOption({
    required this.value,
    required this.label,
    this.subtitle,
    this.searchText,
  });

  /// What the screen stores when this row is picked.
  final String value;

  /// What the person reads, and what the search matches by default.
  final String label;

  /// A second line - a date, a balance, a warehouse - that the search also
  /// matches, because a shop types whichever part it remembers.
  final String? subtitle;

  /// Extra text the search should match (a barcode, a code that is not in the
  /// label). Defaults to label and subtitle.
  final String? searchText;
}

/// A list of choices with a search box that is ready to type in.
///
/// The program had two shapes for a long list: a picker window with a search
/// box, and a plain dropdown that grows to hundreds of rows and makes the
/// person scroll to find an item they could have typed. This is the one shape
/// for the second kind, so a screen that needs to choose from a long list does
/// not grow its own answer.
Future<String?> showSearchPicker(
  BuildContext context, {
  required String title,
  required List<SearchPickerOption> options,
  String? selected,
  String hint = '',
}) {
  return showDialog<String>(
    context: context,
    builder: (context) => _SearchPickerDialog(
      title: title,
      options: options,
      selected: selected,
      hint: hint,
    ),
  );
}

class _SearchPickerDialog extends StatefulWidget {
  const _SearchPickerDialog({
    required this.title,
    required this.options,
    required this.selected,
    required this.hint,
  });

  final String title;
  final List<SearchPickerOption> options;
  final String? selected;
  final String hint;

  @override
  State<_SearchPickerDialog> createState() => _SearchPickerDialogState();
}

class _SearchPickerDialogState extends State<_SearchPickerDialog> {
  final _search = TextEditingController();
  String _query = '';

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  List<SearchPickerOption> get _matches {
    if (_query.isEmpty) return widget.options;
    return widget.options
        .where((option) {
          final haystack = [
            option.label,
            option.subtitle ?? '',
            option.searchText ?? '',
          ].join(' ');
          return haystack.containsSearch(_query);
        })
        .toList(growable: false);
  }

  void _pick(SearchPickerOption option) => Navigator.of(context).pop(option.value);

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final matches = _matches;
    return AlertDialog(
      title: Text(widget.title),
      content: SizedBox(
        width: 620,
        height: 460,
        child: Column(
          children: [
            TextField(
              controller: _search,
              autofocus: true,
              decoration: InputDecoration(
                labelText: widget.hint.isEmpty ? widget.title : widget.hint,
                prefixIcon: const Icon(Icons.search),
                border: const OutlineInputBorder(),
                isDense: true,
              ),
              onChanged: (value) => setState(() => _query = value.trim()),
              onSubmitted: (_) {
                // Enter on a single match is the whole search: a barcode typed
                // in full should not need a second press.
                if (matches.length == 1) _pick(matches.single);
              },
            ),
            const SizedBox(height: 8),
            Expanded(
              child: matches.isEmpty
                  ? Center(
                      child: Text(
                        'لا يوجد ما يطابق البحث / nothing matches the search',
                        style: theme.textTheme.bodySmall,
                      ),
                    )
                  : ListView.builder(
                      itemCount: matches.length,
                      itemBuilder: (context, index) {
                        final option = matches[index];
                        final isSelected = option.value == widget.selected;
                        return ListTile(
                          dense: true,
                          selected: isSelected,
                          title: Text(option.label),
                          subtitle:
                              option.subtitle == null ? null : Text(option.subtitle!),
                          onTap: () => _pick(option),
                        );
                      },
                    ),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('إلغاء / Cancel'),
        ),
      ],
    );
  }
}

/// The same search window as a form field: it looks like the text fields
/// around it, keeps the form's validator and error text, and opens the search
/// window when pressed.
///
/// A screen that already validates a dropdown does not have to give that up to
/// gain a search box - which is why this exists rather than each screen
/// growing its own answer.
class SearchPickerFormField extends FormField<String> {
  SearchPickerFormField({
    super.key,
    required String label,
    required List<SearchPickerOption> options,
    super.initialValue,
    ValueChanged<String?>? onChanged,
    super.validator,
    String? errorText,
    String? helperText,
    bool enabled = true,
    String hint = '',
    super.autovalidateMode,
  }) : super(
         builder: (state) {
           final chosen = options
               .where((option) => option.value == state.value)
               .map((option) => option.label)
               .firstOrNull;
           return InkWell(
             onTap: enabled
                 ? () async {
                     final picked = await showSearchPicker(
                       state.context,
                       title: label,
                       hint: hint.isEmpty ? label : hint,
                       options: options,
                       selected: state.value,
                     );
                     if (picked == null) return;
                     state.didChange(picked);
                     onChanged?.call(picked);
                   }
                 : null,
             borderRadius: BorderRadius.circular(6),
             child: InputDecorator(
               decoration: InputDecoration(
                 labelText: label,
                 helperText: helperText,
                 helperMaxLines: 2,
                 border: const OutlineInputBorder(),
                 isDense: true,
                 suffixIcon: const Icon(Icons.search),
                 enabled: enabled,
                 errorText: errorText ?? state.errorText,
               ),
               child: Text(
                 chosen ?? '',
                 overflow: TextOverflow.ellipsis,
                 style: Theme.of(state.context).textTheme.bodyMedium,
               ),
             ),
           );
         },
       );
}
