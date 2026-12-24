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
