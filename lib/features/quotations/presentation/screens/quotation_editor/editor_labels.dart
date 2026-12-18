part of '../quotation_editor_screen.dart';

/// A date the way a reader says it: 5 يناير 2026, or 5 January 2026.
///
/// The value that travels to the server stays the plain yyyy-mm-dd string; only
/// what the button shows is spelled out.
String _dateLabel(BuildContext context, String raw) {
  final parsed = DateTime.tryParse(raw);
  if (parsed == null) return raw;
  return DateFormat.yMMMMd(Localizations.localeOf(context).toLanguageTag())
      .format(parsed);
}
