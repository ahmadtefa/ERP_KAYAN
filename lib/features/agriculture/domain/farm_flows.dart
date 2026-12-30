/// The jobs a farm does, and what each one costs from the farm home.
///
/// The home screen builds its buttons from this table, so the numbers written
/// here are the numbers the program actually charges: a job that grows a step
/// without this table changing is a job the home screen no longer starts, and
/// `test/agriculture_ease_test.dart` fails before the build does.
///
/// A tap is a press that moves the person forward - opening a cycle, opening a
/// form, saving it. Typing is counted as fields, not taps. A field already
/// carried by the address (the cycle a harvest belongs to, the issue a return
/// comes from) is not counted, because the person does not fill it.
class FarmFlow {
  const FarmFlow({
    required this.id,
    required this.titleAr,
    required this.titleEn,
    required this.screenId,
    required this.taps,
    required this.fields,
    this.daily = false,
    this.needsCycle = false,
  });

  /// The add-on screen this job opens, e.g. `add-expense`.
  final String screenId;
  final String id;
  final String titleAr;
  final String titleEn;

  /// Taps from the farm home to the record being saved.
  final int taps;

  /// Fields the person fills, not counting the ones carried in.
  final int fields;

  /// A job done most days: it is held to the daily limits below.
  final bool daily;

  /// Whether the job belongs to one cycle, and so carries its number.
  final bool needsCycle;

  /// Where the job starts. A job that belongs to a cycle takes the cycle's
  /// number with it, so the cycle field arrives filled.
  String routeFor(String? cycleNumber) {
    const base = '/addons/agriculture';
    final screen = '$base/$screenId';
    if (!needsCycle || cycleNumber == null || cycleNumber.isEmpty) return screen;
    return '$screen?cycleNumber=${Uri.encodeQueryComponent(cycleNumber)}';
  }

  bool get withinLimits => !daily || (taps <= maxDailyTaps && fields <= maxDailyFields);
}

/// The ceiling a daily job may cost. A job that needs more than three taps is
/// a job the person does twice a day and dreads; five fields is the point
/// where a form starts asking for things the farm does not track.
const int maxDailyTaps = 3;
const int maxDailyFields = 5;

/// The eight jobs the farm home offers, in the order a farm year runs.
const List<FarmFlow> farmFlows = [
  FarmFlow(
    id: 'open-cycle',
    titleAr: 'الدورات الجارية',
    titleEn: 'Running cycles',
    screenId: 'cycles',
    taps: 1,
    fields: 0,
  ),
  FarmFlow(
    id: 'new-land',
    titleAr: 'أرض جديدة',
    titleEn: 'New land',
    screenId: 'new-land',
    taps: 2,
    fields: 4,
  ),
  FarmFlow(
    id: 'new-cycle',
    titleAr: 'دورة جديدة',
    titleEn: 'New cycle',
    screenId: 'new-cycle',
    taps: 2,
    fields: 5,
  ),
  FarmFlow(
    id: 'add-expense',
    titleAr: 'سجّل مصروف',
    titleEn: 'Record an expense',
    screenId: 'add-expense',
    taps: 3,
    fields: 5,
    daily: true,
    needsCycle: true,
  ),
  FarmFlow(
    id: 'issue-supply',
    titleAr: 'صرف مستلزمات',
    titleEn: 'Issue supplies',
    screenId: 'issue-supply',
    taps: 3,
    fields: 4,
    daily: true,
    needsCycle: true,
  ),
  FarmFlow(
    id: 'harvest',
    titleAr: 'سجّل حصاد',
    titleEn: 'Record a harvest',
    screenId: 'harvest',
    taps: 3,
    fields: 4,
    daily: true,
    needsCycle: true,
  ),
  FarmFlow(
    id: 'return-supply',
    titleAr: 'رجوع مستلزمات',
    titleEn: 'Return supplies',
    screenId: 'return-supply',
    taps: 2,
    fields: 2,
    daily: true,
    needsCycle: true,
  ),
  FarmFlow(
    id: 'cycle-cost',
    titleAr: 'تكلفة الدورات',
    titleEn: 'Cycle cost',
    screenId: 'report-cycles',
    taps: 1,
    fields: 0,
  ),
];

/// The jobs that belong to the cycle the person has open.
List<FarmFlow> get cycleFlows =>
    farmFlows.where((flow) => flow.needsCycle).toList(growable: false);

/// The jobs that start from the farm home itself.
List<FarmFlow> get homeFlows => farmFlows
    .where((flow) => !flow.needsCycle && flow.id != 'open-cycle')
    .toList(growable: false);
