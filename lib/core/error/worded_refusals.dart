/// Reviewed sentences (wording drafted by the second assistant, checked against
/// the agreed format and against each original sentence): what happened and how
/// to fix it, `[Arabic, English]`.
///
/// The entries live in three files beside this one, split by the first letter of
/// the code so the table stays readable; together they are one table.
library;

import 'worded_refusals/a_i.dart';
import 'worded_refusals/j_r.dart';
import 'worded_refusals/s_z.dart';

const Map<String, List<String>> wordedRefusals = {
  ...wordedRefusalsAtoI,
  ...wordedRefusalsJtoR,
  ...wordedRefusalsStoZ,
};
