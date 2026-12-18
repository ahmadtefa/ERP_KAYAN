/// Stock document refusals.
///
/// Reviewed sentences for stock document refusals: the code picks the text, the server body is never shown, and the only server value used is a plain line number.
library;

/// Reviewed client-side sentences for stock document refusals. The server
/// body is never shown for these codes: only the code selects the text, and
/// the only server value used is a plain line number. Each sentence says
/// what is wrong and how to fix it, and that the data is kept.
const stockDocumentRefusalSentences = <String, List<String>>{
  'WRITE_OFF_SELF_APPROVAL': [
    'لا يمكنك اعتماد مستند إعدام أنشأته أنت لأن الفصل بين المهام مفعّل. اطلب من شخص آخر لديه صلاحية الاعتماد أن يعتمده، أو أوقف الفصل بين المهام من إعدادات الشركة. المستند محفوظ كما هو.',
    'You cannot approve a write-off you created yourself while segregation of duties is on. Ask another person with approval permission to approve it, or turn segregation of duties off in the company settings. The document is unchanged.',
  ],
  'WRITE_OFF_SELF_POST': [
    'لا يمكنك ترحيل مستند إعدام أنشأته أنت لأن الفصل بين المهام مفعّل. اطلب من شخص آخر لديه صلاحية الترحيل أن يرحّله، أو أوقف الفصل بين المهام من إعدادات الشركة. المستند محفوظ كما هو.',
    'You cannot post a write-off you created yourself while segregation of duties is on. Ask another person with posting permission to post it, or turn segregation of duties off in the company settings. The document is unchanged.',
  ],
  'WRITE_OFF_NOT_APPROVED': [
    'لا يمكن ترحيل مستند الإعدام قبل اعتماده. يجب أن يعتمده أولًا شخص آخر غير من أنشأه، ثم يُرحَّل. المستند محفوظ كما هو.',
    'A write-off cannot be posted before it is approved. A person other than its creator must approve it first, then it can be posted. The document is unchanged.',
  ],
  'STOCK_DOC_APPROVED': [
    'المستند تمت مراجعته أو اعتماده فلا تُعدَّل مواقعه. أعده للمسودة أو أنشئ مستندًا جديدًا. بياناتك محفوظة.',
    'This document was reviewed or approved, so its locations cannot be changed. Return it to draft or create a new document. Your data is kept.',
  ],
  'STOCK_DOC_LINE_UNKNOWN': [
    'السطر غير موجود في المستند أو مكرر. أعد فتح المستند وحاول مرة أخرى. لم تُحفظ التصحيحات والمسودة كما هي.',
    'The line is not in this document or is repeated. Reopen the document and try again. The correction was not saved and the draft is unchanged.',
  ],
  'STOCK_DOC_LOCATIONS_EMPTY': [
    'لم تُرسل أي أسطر لتصحيح مواقعها. اختر سطرًا واحدًا على الأقل وحاول مرة أخرى.',
    'No lines were sent to correct. Choose at least one line and try again.',
  ],
  'STOCK_DOC_LOCATION_INACTIVE': [
    'الموقع المختار غير مفعّل ولا يستقبل بضاعة. فعّل الموقع أو اختر موقعًا مفعّلًا. بياناتك محفوظة ولم يتغير أي رصيد.',
    'The chosen location is inactive and cannot receive goods. Activate it or choose an active location. Your data is kept and no balance changed.',
  ],
  'STOCK_DOC_LOCATION_INVALID': [
    'الموقع المختار ليس في مخزن المستند. اختر موقعًا من نفس المخزن. بياناتك محفوظة.',
    'The chosen location is not in the document warehouse. Pick a location of that warehouse. Your data is kept.',
  ],
  'STOCK_DOC_LOCATION_NOT_LEAF': [
    'الموقع المختار يحتوي مواقع أصغر منه، ولا تُوضع البضاعة إلا في الموقع الأدنى. اختر أحد المواقع التي بداخله. بياناتك محفوظة.',
    'The chosen location has smaller locations inside it, and goods can only be put on the lowest level. Choose one of the locations inside it. Your data is kept.',
  ],
  'STOCK_DOC_LOCATION_REQUIRED': [
    'الصنف مخزَّن على أكثر من موقع. اختر الموقع الذي يخرج منه الصنف في هذا السطر ثم رحّل مرة أخرى. بياناتك محفوظة ولم يتغير أي رصيد.',
    'The item is stored on several locations. Choose the location this line takes from, then post again. Your data is kept and no balance changed.',
  ],
  'STOCK_DOC_LOT_INVALID': [
    'الدفعة المختارة لا تصلح لهذا الصنف في المخزن المحوَّل منه (قد تكون مشطوبة أو محذوفة). اختر دفعة أخرى. لم تُحفظ التصحيحات والمسودة كما هي.',
    'The chosen lot cannot be used for this item in the source warehouse (it may be written off or deleted). Choose another lot. The correction was not saved and the draft is unchanged.',
  ],
  'STOCK_DOC_LOT_SHORT': [
    'الدفعة المختارة تحمل أقل من الكمية المطلوبة. خفّض الكمية أو وزّعها على دفعات أخرى. لم تُحفظ التصحيحات والمسودة كما هي.',
    'The chosen lot holds less than the quantity needed. Lower the quantity or split it over other lots. The correction was not saved and the draft is unchanged.',
  ],
  'STOCK_DOC_LOT_TRANSFER_ONLY': [
    'اختيار الدفعة وتقسيم الكمية متاحان لمستند التحويل فقط، وهذا المستند من نوع آخر. أزل اختيار الدفعة أو التقسيم ثم احفظ. بياناتك محفوظة.',
    'Choosing a lot and splitting the quantity are available on a transfer document only, and this document is of another type. Remove the lot choice or the split and save. Your data is kept.',
  ],
  'STOCK_DOC_NOT_DRAFT': [
    'لا يمكن تعديل مواقع مستند تم ترحيله. استخدم العكس ثم أنشئ مستندًا جديدًا.',
    'The locations of a posted document cannot be edited. Reverse it, then create a new document.',
  ],
  'STOCK_DOC_REVERSE_LOT_AMBIGUOUS': [
    'تعذر عكس المستند لأن الدفعة التي نُقلت غير محددة. لم يتغير أي رصيد. راجع المحاسب أو المدير.',
    'The document cannot be reversed because the lot that was moved cannot be identified. No balance changed. Ask the accountant or a manager.',
  ],
  'STOCK_DOC_REVERSE_LOT_COST_UNPROVABLE': [
    'تعذر عكس المستند لأن تكلفة الدفعة وقت الاستلام غير موثقة بشكل متسق (مستند قديم أو دفعة مختلفة). لم يتغير أي رصيد. راجع المحاسب أو المدير.',
    'The document cannot be reversed because the lot cost at receipt cannot be proven consistently (older document or a different lot). No balance changed. Ask the accountant or a manager.',
  ],
  'STOCK_DOC_REVERSE_LOT_SHELF_SHORT': [
    'تعذر عكس المستند لأن موقع الاستلام لم يعد يحمل الكمية. لم يتغير أي رصيد. أعد الكمية إلى موقعها أو راجع المحاسب.',
    'The document cannot be reversed because the receiving location no longer holds the quantity. No balance changed. Move the stock back or ask the accountant.',
  ],
  'STOCK_DOC_REVERSE_LOT_SHORT': [
    'تعذر عكس المستند لأن دفعة الاستلام تحمل أقل من الكمية. لم يتغير أي رصيد. أعد الكمية إلى الدفعة أو راجع المحاسب.',
    'The document cannot be reversed because the receiving lot holds less than the quantity. No balance changed. Move the stock back or ask the accountant.',
  ],
  'STOCK_DOC_REVERSE_SHELF_SHORT': [
    'تعذر عكس المستند لأن موقع الاستلام لم يعد يحمل الكمية. لم يتغير أي رصيد. أعد الكمية إلى موقعها أو راجع المحاسب.',
    'The document cannot be reversed because the receiving location no longer holds the quantity. No balance changed. Move the stock back or ask the accountant.',
  ],
  'STOCK_DOC_SHELF_SHORT': [
    'الموقع المختار يحتوي أقل من الكمية المطلوبة. اختر موقعًا آخر أو خفّض الكمية. بياناتك محفوظة ولم يتغير أي رصيد.',
    'The chosen location holds less than the quantity needed. Choose another location or lower the quantity. Your data is kept and no balance changed.',
  ],
  'STOCK_DOC_SPLIT_INVALID': [
    'التقسيم غير صحيح: أرسل من 2 إلى 20 جزءًا، لكل جزء دفعة وكمية أكبر من صفر. لم تُحفظ التصحيحات والمسودة كما هي.',
    'The split is not valid: send 2 to 20 parts, each with a lot and a quantity above zero. The correction was not saved and the draft is unchanged.',
  ],
  'STOCK_DOC_SPLIT_TOTAL': [
    'مجموع الأجزاء لا يساوي كمية السطر. عدّل الأجزاء ليصبح مجموعها مساويًا للكمية. لم تُحفظ التصحيحات والمسودة كما هي.',
    'The parts do not add up to the line quantity. Adjust them so the total equals the line quantity. The correction was not saved and the draft is unchanged.',
  ],
  'STOCK_DOC_TARGET_LOCATION_INVALID': [
    'موقع الاستلام يجب أن يكون في المخزن المحوَّل إليه وفي مستند تحويل فقط. اختر موقعًا صحيحًا. بياناتك محفوظة.',
    'The receiving location must be in the destination warehouse and only on a transfer document. Choose a valid location. Your data is kept.',
  ],
  'STOCK_DOC_TRANSFER_LOT_COVERAGE': [
    'الكمية تتوزع على أكثر من دفعة أو لا تغطيها دفعة واحدة. اختر دفعة واحدة تغطي الكمية أو قسّم السطر إلى أسطر بدفعة لكل سطر. لم يتغير أي رصيد والمسودة محفوظة.',
    'The quantity spans several lots or is not fully covered by one lot. Pick one lot that covers it, or split the line into one line per lot. No balance changed and the draft is kept.',
  ],
  'LOCATION_KIND_LOCKED': [
    'نوع الموقع ثابت بعد إنشائه. أنشئ موقعًا جديدًا بالنوع الصحيح وانقل إليه البضاعة، أو اترك النوع كما هو. لم يتغير شيء.',
    'A location keeps its type after it is created. Create a new location with the right type and move the goods there, or keep the current type. Nothing changed.',
  ],
  'STOCK_DOC_TRANSFER_LOT_SHORT': [
    'الدفعة المختارة لا تغطي كمية السطر، فقد تكون فرغت أو حُجزت أو أُعدمت بعد حفظ المسودة. اختر دفعة أخرى أو عدّل كمية السطر ثم احفظ ورحّل من جديد. لم يتغير أي رصيد والمسودة محفوظة.',
    'The chosen lot does not cover the quantity on this line: it may have been emptied, quarantined or written off since the draft was saved. Choose another lot or correct the line quantity, then save and post again. No balance changed and the draft is kept.',
  ],
  'STOCK_DOC_VERSION_REQUIRED': [
    'أعد فتح المستند وحاول مرة أخرى. بياناتك محفوظة.',
    'Reopen the document and try again. Your data is kept.',
  ],
};
