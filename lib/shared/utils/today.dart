import 'package:flutter/material.dart';

/// The date a document is written on, as the program stores dates.
///
/// A person opening a new invoice, voucher, order or add-on form is recording
/// something that happened now. The date field is therefore already today's,
/// so the common case is a keystroke less and the field never blocks a save for
/// being empty. Planned dates (a due date, an expected harvest, a next
/// vaccination) and report filters are not this: those are about the future or
/// about a range, and they keep starting empty.
String isoToday([DateTime? clock]) {
  final now = clock ?? DateTime.now();
  return '${now.year.toString().padLeft(4, '0')}-'
      '${now.month.toString().padLeft(2, '0')}-'
      '${now.day.toString().padLeft(2, '0')}';
}

/// Whether a stored value is empty, so a default may fill it.
bool isBlankDate(String? value) => (value ?? '').trim().isEmpty;

/// A calendar for a date a person is typing into a text field.
///
/// The field keeps accepting the date as text - a person copying it from a
/// paper invoice types it faster than they click - and the calendar is offered
/// beside it for everyone else. Returns the date as the program stores it, or
/// null when the calendar was dismissed.
Future<String?> pickIsoDate(
  BuildContext context, {
  String? current,
  DateTime? first,
  DateTime? last,
}) async {
  final now = DateTime.now();
  final parsed = DateTime.tryParse((current ?? '').trim());
  final initial = parsed ?? now;
  final picked = await showDatePicker(
    context: context,
    initialDate: initial,
    firstDate: first ?? DateTime(now.year - 5),
    lastDate: last ?? DateTime(now.year + 5, 12, 31),
  );
  if (picked == null) return null;
  return isoToday(picked);
}
