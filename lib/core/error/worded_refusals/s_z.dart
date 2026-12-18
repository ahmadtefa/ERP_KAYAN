/// Reviewed refusal sentences, codes starting with s–z.
library;

const Map<String, List<String>> wordedRefusalsStoZ = {
  'SUPER_ADMIN_CAN_ACTIVATE_E007': [
    'هذه العملية متاحة لمدير البرنامج فقط (حساب المسؤول الأعلى). سجّل الدخول بحساب مدير البرنامج ثم أعد المحاولة.',
    'Only the program administrator (the super admin account) can do this. Sign in with that account and try again.',
  ],
  'SYSTEM_RESTORE_RESTORE_E100': [
    'لم تُكتب كلمة التأكيد. اكتب كلمة RESTORE لتأكيد أنك تريد استبدال كل البيانات.',
    'The confirmation word is missing. Type the word RESTORE to confirm that you want to replace all data.',
  ],
  'SYSTEM_RESTORE_RESTORE_E102': [
    'هذا الملف أرشيف قاعدة بيانات فقط وليس نسخة نظام كاملة. استخدم قسم استعادة أرشيف قاعدة البيانات.',
    'This file is a database-only archive, not a complete system backup. Use the database archive restore section instead.',
  ],
  'STOCK_DOCUMENTS_CREATE_E133': [
    'مستند الإعدام يتطلب سببًا. أدخل السبب قبل الحفظ.',
    'A write-off document needs a reason. Enter the reason before saving.',
  ],
  'STOCK_DOCUMENTS_CREATE_E134': [
    'مستند المخزون يحتاج سطرًا واحدًا على الأقل. أضف سطرًا، ثم أعد المحاولة.',
    'A stock document needs at least one line. Add a line, then try again.',
  ],
  'STOCK_DOCUMENTS_CREATE_E135': [
    'الإعدام يُخرج البضاعة من المخزن، لذا يجب أن تكون كميته سالبة. أدخل الكمية بالسالب، ثم أعد المحاولة.',
    'A write-off removes stock from the warehouse, so its quantity must be negative. Enter the quantity as a negative number, then try again.',
  ],
  'STOCK_DOCUMENTS_CREATE_E136': [
    'التحويل يحتاج الفرع الذي تخرج منه البضاعة. حدد فرع المصدر، ثم أعد المحاولة.',
    'A transfer needs the branch the stock leaves. Select the source branch, then try again.',
  ],
  'STOCK_DOCUMENTS_CREATE_E137': [
    'التحويل يحتاج فرعين مختلفين، أو مخزنين مختلفين في الفرع نفسه. عدّل المصدر والوجهة، ثم أعد المحاولة.',
    'A transfer needs two different branches, or two different warehouses in the same branch. Adjust the source and destination, then try again.',
  ],
  'STOCK_DOCUMENTS_CREATE_E138': [
    'التحويل يحتاج مخزنين مختلفين. اختر مخزنين مختلفين، ثم أعد المحاولة.',
    'A transfer needs two different warehouses. Select two different warehouses, then try again.',
  ],
  'STOCK_DOCUMENTS_APPROVE_E139': [
    'الاعتماد مطلوب لمستند الإعدام فقط. رحّل هذا المستند مباشرة دون اعتماد.',
    'Only a write-off needs an approval. Post this document directly without approval.',
  ],
  'STOCK_DOCUMENTS_POST_E141': [
    'رحّل شخص آخر هذا المستند للتو. حدّث الصفحة للاطلاع على أحدث نسخة.',
    'This document has just been posted by someone else. Refresh the page to see the latest version.',
  ],
  'STOCK_DOCUMENTS_POST_E142': [
    'يجب اعتماد مستند الإعدام قبل ترحيله. اعتمده أولًا، ثم رحّله.',
    'A write-off must be approved before it is posted. Approve it first, then post it.',
  ],
  'STOCK_DOCUMENTS_POST_E143': [
    'الدفعة لا تحمل الكمية المطلوبة. خفّض الكمية أو اختر دفعة أخرى، ثم أعد المحاولة.',
    'The lot does not hold enough for that quantity. Reduce the quantity or choose another lot, then try again.',
  ],
  'STOCK_DOCUMENTS_REVERSE_E144': [
    'لا يمكن عكس مستند مخزون إلا بعد ترحيله. رحّل المستند أولًا، ثم اعكسه.',
    'Only a posted stock document can be reversed. Post it first, then reverse it.',
  ],
  'STOCK_DOCUMENTS_REVERSE_E145': [
    'عدّل شخص آخر هذا المستند للتو. حدّث الصفحة، وراجع أحدث نسخة، ثم أعد المحاولة.',
    'This document has just been changed by someone else. Refresh the page, review the latest version, and try again.',
  ],
  'STOCK_DOCUMENTS_REVERSE_E146': [
    'حركات المخزون الأصلية لا تطابق المستند، فلا يمكن عكسه تلقائيًا. صحّح الوضع بتسوية مخزون يدوية بدلًا من ذلك.',
    'The original stock movements do not match the document, so it cannot be reversed automatically. Correct it with a manual stock adjustment instead.',
  ],
  'STOCK_DOCUMENTS_MOVE_LOTS_E147': [
    'تغيّرت الدفعة أثناء ترحيل التحويل. أعد المحاولة.',
    'The lot changed while the transfer was being posted. Try again.',
  ],
  'STOCK_TAKES_ADD_LOCATION_E148': [
    'لم تختر الصنف أو موقع التخزين. اختر الاثنين ثم أعد المحاولة.',
    'The item or the storage location is missing. Choose both and try again.',
  ],
  'STOCK_TAKES_RECORD_E150': [
    'الكمية المعدودة لا يمكن أن تكون سالبة. أدخل صفرًا أو رقمًا موجبًا.',
    'A counted quantity cannot be negative. Enter zero or a positive number.',
  ],
  'STOCK_BALANCES_E153': [
    'إجماليات المخزون على مستوى الفرع غير متاحة مع تقييد صلاحيات المخازن. استخدم عرض أرصدة المخازن بدلًا من ذلك.',
    'Branch-wide stock totals are unavailable with restricted warehouse access. Use the warehouse balance view instead.',
  ],
  'UNIT_INPUT_X_E156': [
    'يجب أن تُدخل الوحدات على هيئة قائمة. صحّح بيانات الوحدات، ثم أعد المحاولة.',
    'The units must be entered as a list. Correct the units data, then try again.',
  ],
  'UNIT_INPUT_X_E157': [
    'كل سطر وحدة يجب أن يحتوي بيانات مكتملة. راجع أسطر الوحدات وأكملها.',
    'Every unit row must contain complete data. Review the unit rows and complete them.',
  ],
  'UNIT_INPUT_X_E158': [
    'كل وحدة تحتاج اسمًا. أدخل اسمًا لكل وحدة، ثم أعد المحاولة.',
    'Every unit needs a name. Enter a name for each unit, then try again.',
  ],
  'UNIT_INPUT_X_E164': [
    'معامل الوحدة الأساسية يجب أن يكون 1. اضبطه على 1، ثم أعد المحاولة.',
    'The base unit factor must be 1. Set it to 1, then try again.',
  ],
  'WAREHOUSE_ACCESS_SET_FOR_USER_E165': [
    'لا يمكن لمسؤول الفرع إزالة آخر قيد للمخازن. يجب أن يبقى قيد واحد على الأقل.',
    'A branch manager cannot remove the last warehouse restriction. At least one restriction must remain.',
  ],
  'STOCKTAKE_NOT_COUNTING': [
    'هذا الجرد لم يعد مفتوحًا للعد، فلم تُحفظ الأرقام التي أدخلتها. أعد فتح العد أو ابدأ جردًا جديدًا، ثم أعد إدخال الأرقام.',
    'This count is no longer open for counting, so the figures you entered were not saved. Reopen the count or start a new one, then enter the figures again.',
  ],
  'STOCKTAKE_ALREADY_APPROVED': [
    'هذا الجرد معتمد من قبل ولا يمكن اعتماده مرة ثانية. حدّث الصفحة لرؤية حالته الحالية. لم يتغير شيء.',
    'This count was already approved and cannot be approved again. Refresh the page to see its current status. Nothing changed.',
  ],
  'STOCKTAKE_ALREADY_POSTED': [
    'هذا الجرد مُرحَّل من قبل ولا يمكن ترحيله مرة ثانية. حدّث الصفحة لرؤية حالته الحالية. لم يتغير شيء.',
    'This count was already posted and cannot be posted again. Refresh the page to see its current status. Nothing changed.',
  ],
  'STOCKTAKE_POST_STAGE': [
    'لا يُرحَّل الجرد إلا بعد اعتماده. اعتمد الجرد أولًا من شخص لديه صلاحية الاعتماد، ثم رحّله. لم يتغير شيء.',
    'A count can be posted only after it is approved. Have a person with approval permission approve it first, then post it. Nothing changed.',
  ],
  'YEAR_END_BLOCKED': [
    'لا يمكن إقفال السنة الآن لأن هناك أمورًا لم تُنجز بعد. افتح معاينة الإقفال وعالج كل بند ظاهر فيها، ثم أعد محاولة الإقفال. لم يتغير شيء.',
    'The year cannot be closed yet because some items are still open. Open the closing preview, resolve each item listed there, then try closing again. Nothing changed.',
  ],
  'WITHHOLDING_RATE_FORMAT': [
    'نسبة الخصم من المنبع ليست رقمًا مقبولًا. اكتب رقمًا مثل 1 أو 5 أو 0.5، ثم أعد المحاولة. لم يُحفظ شيء.',
    'The withholding rate is not an accepted number. Enter a number such as 1, 5 or 0.5, then try again. Nothing was saved.',
  ],
  'WITHHOLDING_RATE_RANGE': [
    'نسبة الخصم من المنبع يجب أن تكون أكبر من صفر ولا تزيد على 100. اكتب نسبة ضمن هذا النطاق، ثم أعد المحاولة. لم يُحفظ شيء.',
    'The withholding rate must be above zero and no more than 100. Enter a rate in that range, then try again. Nothing was saved.',
  ],
  'WITHHOLDING_AMOUNT_NOT_POSITIVE': [
    'مبلغ السند يجب أن يكون أكبر من صفر حتى يُحسب عليه الخصم من المنبع. اكتب مبلغًا صحيحًا، ثم أعد المحاولة. لم يُحفظ شيء.',
    'The voucher amount must be above zero for withholding to be calculated. Enter a valid amount, then try again. Nothing was saved.',
  ],
  'WAREHOUSE_ACCESS_DENIED': [
    'لا تملك صلاحية {actionAr} هذا المخزن. اطلب من مدير النظام منحك صلاحية الوصول إلى هذا المخزن، أو استخدم مخزنًا مصرّحًا لك به. لم يتغير شيء.',
    'You do not have permission to {actionEn} this warehouse. Ask the system administrator to give you access to this warehouse, or use a warehouse you are allowed to use. Nothing was changed.',
  ],
  'VOUCHER_FX_ALLOC_EXACT': [
    'سند القبض بعملة أجنبية يجب توزيع مبلغه كاملًا على فواتير بنفس العملة. وزّع المبلغ كله على الفواتير أو قلّل مبلغ السند ثم أعد المحاولة. لم يُحفظ شيء.',
    'A receipt in a foreign currency must be allocated in full to invoices in that currency. Allocate the whole amount to invoices or lower the receipt amount, then try again. Nothing was saved.',
  ],
  'SALES_INVOICES_REVERSE_E204': [
    'لا يمكن عكس فاتورة صنف يتطلب دفعات لأن حركات الدفعات الأصلية غير مسجلة. صحّح الوضع بمرتجع أو تسوية بدلًا من العكس.',
    'A lot-controlled invoice cannot be reversed because its original lot movements are missing. Correct it with a return or an adjustment instead.',
  ],
  'SALES_INVOICES_REVERSE_E205': [
    'إحدى الدفعات الأصلية لم تعد موجودة، فلا يمكن إعادة كميتها. اختر دفعة أخرى أو تواصل مع الدعم.',
    'An original lot no longer exists, so its quantity cannot be given back. Choose another lot or contact support.',
  ],
  'SALES_INVOICES_REVERSE_E206': [
    'حركات الصنف الأصلية مسجّلة بتكلفة صفر والفاتورة مسجّلة بتكلفة أكبر، فإلغاؤها كان سيسيب فرقًا بين رصيد المخزون ومجموع حركاته. سجّل تسوية تكلفة للصنف بالقيمة الصحيحة ثم أعد إلغاء الفاتورة. لم يتغير شيء.',
    'The original movements of this item carry no cost while the invoice carries a cost, so reversing it would leave the stock balance disagreeing with its movements. Set the item cost with a cost adjustment, then reverse the invoice again. Nothing changed.',
  ],
  'STOCK_LEDGER_APPLY_BRANCH_E024': [
    'الرصيد غير كافٍ في هذا الفرع: المتاح {available} والمطلوب {requested}. خفّض الكمية أو انقل رصيدًا إلى الفرع، ثم أعد المحاولة. لم يتغير شيء.',
    'There is not enough stock in this branch: {available} available and {requested} requested. Reduce the quantity or transfer stock into the branch, then try again. Nothing changed.',
  ],
  'STOCK_DOCUMENTS_CREATE_E132': [
    'لا تملك صلاحية تنفيذ هذا الإجراء. اطلب من مدير النظام منح الصلاحية لدورك من شاشة الأدوار والصلاحيات. لم يتغير شيء.',
    'You do not have permission to perform this action. Ask the system administrator to grant it to your role from the Roles and Permissions screen. Nothing changed.',
  ],
  'STOCK_DOCUMENTS_APPROVE_E140': [
    'تم اعتماد مستند الإعدام هذا مسبقًا ({documentNumber}). لا حاجة لاعتماده مرة أخرى.',
    'This write-off was already approved ({documentNumber}). It does not need to be approved again.',
  ],
  'UNIT_INPUT_X_E159': [
    'اسم الوحدة {unit} أطول من {max} حرفًا. اختصر الاسم، ثم أعد المحاولة.',
    'The unit name {unit} is longer than {max} characters. Shorten the name, then try again.',
  ],
  'UNIT_INPUT_X_E160': [
    'الوحدة {unit} مكررة داخل الصنف نفسه. احذف التكرار، ثم أعد المحاولة.',
    'The unit {unit} is listed twice inside the same item. Remove the duplicate, then try again.',
  ],
  'UNIT_INPUT_X_E161': [
    'الوحدة {unit} تحتاج معامل تحويل. أدخل معامل التحويل، ثم أعد المحاولة.',
    'The unit {unit} needs a conversion factor. Enter the factor, then try again.',
  ],
  'UNIT_INPUT_X_E162': [
    'معامل تحويل الوحدة {unit} ليس رقمًا صالحًا. أدخل رقمًا صالحًا.',
    'The conversion factor of the unit {unit} is not a valid number. Enter a valid number.',
  ],
  'UNIT_INPUT_X_E163': [
    'معامل تحويل الوحدة {unit} يجب أن يكون أكبر من صفر. أدخل رقمًا أكبر من صفر.',
    'The conversion factor of the unit {unit} must be greater than zero. Enter a number above zero.',
  ],
  'SALES_INVOICES_X_E197': [
    'السطر {line}: كمية الموقع غير صالحة. اكتب رقمًا أكبر من صفر.',
    'Line {line}: a location quantity is not valid. Enter a number above zero.',
  ],
  'SALES_INVOICES_X_E198': [
    'السطر {line}: كمية الموقع يجب أن تكون أكبر من صفر. احذف الموقع أو اكتب كمية.',
    'Line {line}: each location quantity must be above zero. Remove that location or enter a quantity.',
  ],
  'SALES_INVOICES_X_E199': [
    'السطر {line}: الموقع نفسه مكرر. اجمع الكميتين في صف واحد.',
    'Line {line}: the same location is listed twice. Combine the two quantities into one row.',
  ],
  'SALES_INVOICES_X_E200': [
    'السطر {line}: مجموع كميات المواقع {sum} لا يساوي كمية السطر {lineQuantity}. عدّل كميات المواقع حتى يتساوى المجموع مع كمية السطر.',
    'Line {line}: the location quantities add up to {sum} but the line quantity is {lineQuantity}. Change the location quantities so they add up to the line quantity.',
  ],
  'SALES_INVOICES_POST_E201': [
    'السطر {line}: مجموع المواقع {allocated} لا يساوي الكمية {quantity}. عدّل السطر، ثم رحّل مرة أخرى.',
    'Line {line}: the locations add up to {allocated} but the quantity is {quantity}. Edit the line, then post again.',
  ],
  'SALES_INVOICES_POST_E202': [
    'السطر {line}: حُدد موقع لكن هذا الفرع بلا مخزن. احذف المواقع من السطر، أو أضف مخزنًا للفرع.',
    'Line {line} names a location, but this branch has no warehouse. Remove the locations from the line, or add a warehouse to the branch.',
  ],
  'SYSTEM_RESTORE_STATUS_E099': [
    'تعذّرت قراءة سجل الاستعادة. راجع حالة الاستعادة قبل متابعة العمليات.',
    'The restore record cannot be read. Review the restore status before resuming operations.',
  ],
  'SYSTEM_RESTORE_RESTORE_E103': [
    'هناك استعادة سابقة توقفت ويجب استردادها أولًا. نفّذ خيار الاسترداد، ثم أعد المحاولة.',
    'A previous restore was interrupted and must be recovered first. Run the recovery option, then try again.',
  ],
  'SYSTEM_RESTORE_RESTORE_E107': [
    'تعذّر التحقق من سجل الاستعادة، وما يزال النظام في وضع الصيانة. لا تُدخل بيانات، وتواصل مع الدعم.',
    'The restore record cannot be verified, and the system is still in maintenance mode. Do not enter data, and contact support.',
  ],
  'SYSTEM_RESTORE_RESTORE_E108': [
    'سجل أمان الاستعادة مفقود أو غير مكتمل، وما يزال النظام في وضع الصيانة. لا تُدخل بيانات، وتواصل مع الدعم.',
    'The restore safety record is missing or incomplete, and the system is still in maintenance mode. Do not enter data, and contact support.',
  ],
  'SYSTEM_RESTORE_RESUME_RECOVERY_E110': [
    'سجل الاسترداد هذا يخص قاعدة بيانات أخرى. تأكد من أنك تعمل على قاعدة البيانات الصحيحة، وتواصل مع الدعم. لم تتغير أي بيانات.',
    'This recovery record belongs to a different database. Make sure you are working on the correct database, and contact support. No data was changed.',
  ],
  'SYSTEM_RESTORE_RESUME_RECOVERY_E111': [
    'استعادة متوقفة ربما غيّرت بيانات دون تسجيل نسخة أمان، وما يزال النظام في وضع الصيانة. لا تُدخل بيانات، وتواصل مع الدعم.',
    'An interrupted restore may have changed data and no safety backup is recorded; the system is still in maintenance mode. Do not enter data, and contact support.',
  ],
  'SYSTEM_RESTORE_RESUME_RECOVERY_E112': [
    'الاسترداد من أرشيف قاعدة البيانات غير متاح، وما يزال النظام في وضع الصيانة. لا تُدخل بيانات، وتواصل مع الدعم.',
    'Recovery from a database archive is unavailable, and the system is still in maintenance mode. Do not enter data, and contact support.',
  ],
  'SYSTEM_RESTORE_RESTORE_E101': [
    'استعادة سابقة توقفت قبل أن تكتمل ولم تُعالج. نفّذ خيار استكمال الاسترداد أولًا حتى تُعاد نسخة الأمان، ثم أعد المحاولة. لم يتغير شيء.',
    'An earlier restore stopped before it finished and has not been resolved. Run the resume recovery option first so the safety backup is put back, then try again. Nothing was changed.',
  ],
  'SYSTEM_RESTORE_RESTORE_E109': [
    'لم تكتمل الاستعادة، وأُعيدت البيانات السابقة تلقائيًا من نسخة الأمان {backup}، ولم تُفقد أي بيانات. ما يزال النظام في وضع الصيانة؛ تواصل مع الدعم.',
    'The restore did not finish, and the previous data was put back automatically from the safety backup {backup}; no data was lost. The system is still in maintenance mode; contact support.',
  ],
  'VOUCHER_FX_NO_PARTY': [
    'لا يمكن ربط سند على حساب بعملة أجنبية بعميل أو مورد أو بفواتير، لأن أرصدة العملاء والموردين تُحفظ بالجنيه. اختر حسابًا مقابلًا بدل العميل أو المورد ثم أعد الحفظ. لم يُحفظ شيء.',
    'A voucher on a foreign-currency account cannot name a customer, a supplier or invoices, because customer and supplier balances are kept in pounds. Choose a counter account instead of the customer or supplier, then save again. Nothing was saved.',
  ],
  'VOUCHER_FX_WITHHOLDING': [
    'لا تُطبَّق ضريبة الخصم على سند بعملة أجنبية. أزل ضريبة الخصم من السند ثم رحّله. لم يتغير شيء.',
    'Withholding tax cannot be applied to a voucher in a foreign currency. Remove the withholding from the voucher, then post it. Nothing was changed.',
  ],
};
