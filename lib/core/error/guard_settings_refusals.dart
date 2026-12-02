/// Reviewed sentences for access guards, exports, cheques, setup, print and
/// company settings, licences and warehouse ledger refusals: what happened and
/// how to fix it, `[Arabic, English]`.
const Map<String, List<String>> guardSettingsRefusals = {
  'BRANCH_OUTSIDE_ASSIGNMENT': [
    'هذا الفرع خارج الفروع المخصصة لك. اختر فرعًا من فروعك. لم يُحفظ شيء.',
    'This branch is outside your assignment. Choose one of your branches. Nothing was saved.',
  ],
  'WAREHOUSE_OUTSIDE_ASSIGNMENT': [
    'هذا المخزن خارج الفروع المخصصة لك. اختر مخزنًا من فروعك. لم يُحفظ شيء.',
    'This warehouse is outside your assignment. Choose a warehouse of your branches. Nothing was saved.',
  ],
  'SUPER_ADMIN_ONLY': [
    'هذا الإجراء للمدير الأعلى للبرنامج فقط. اطلب ذلك منه. لم يتغير شيء.',
    'Only the program administrator can do this. Ask the administrator to do it. Nothing changed.',
  ],
  'PRICE_PERMISSION_REQUIRED_TO_EDIT': [
    'لا تملك صلاحية رؤية الأسعار في هذه الفاتورة، لذلك لا يمكنك تعديلها حتى لا تُمسح أسعارها. اطلب من المدير صلاحية «عرض الأسعار» لدورك ثم أعد المحاولة. لم يتغير شيء.',
    'You cannot see the prices on this invoice, so you cannot edit it without wiping them. Ask an administrator to give your role the permission to view prices and try again. Nothing changed.',
  ],
  'INVOICE_HAS_PAYMENTS_REVERSE_FIRST': [
    'لا يمكن عكس هذه الفاتورة لأن عليها مدفوعات مسجلة. اعكس المدفوعات أولًا من شاشة السندات ثم اعكس الفاتورة. لم يتغير شيء.',
    'This invoice cannot be reversed because payments are recorded against it. Reverse its payments first from the vouchers screen, then reverse the invoice. Nothing changed.',
  ],
  'JOURNAL_ENTRY_BELONGS_TO_DOCUMENT': [
    'هذا القيد أنشأه مستند (فاتورة أو سند أو غيره)، فلا يُعكس وحده. اعكس المستند نفسه من شاشته ليُعكس القيد معه. لم يتغير شيء.',
    'This entry was created by a document such as an invoice or a voucher, so it cannot be reversed on its own. Reverse the document itself from its screen and the entry is reversed with it. Nothing changed.',
  ],
  'STOCK_FROZEN_BY_COUNT': [
    'هذا الصنف قيد الجرد في الجرد {code}، فلا يمكن إدخال كمية إليه أو إخراجها منه الآن حتى لا تُحسب الكمية مرتين أو تظهر زيادة غير حقيقية. رحِّل الجرد أو ألغه (الإلغاء يملكه من لديه صلاحية الجرد) ثم أعد المحاولة. لم يتغير شيء.',
    'This item is being counted in stock count {code}, so stock cannot be added to it or taken from it now, or the quantity would be counted twice or show a false surplus. Post the count or cancel it (anyone allowed to manage counts can cancel) and try again. Nothing changed.',
  ],
  'EOS_EMPLOYEE_NOT_LEFT': [
    'لا تُصرف مكافأة نهاية الخدمة إلا لموظف ترك العمل. سجّل تاريخ ترك العمل في ملف الموظف وغيّر حالته إلى «ترك العمل» ثم أعد المحاولة. لم يتغير شيء.',
    'End-of-service is paid only to an employee who has left. Record the leaving date on the employee file and set the status to left, then try again. Nothing changed.',
  ],
  'DEPRECIATION_NOT_LATEST': [
    'لا يمكن عكس هذا الإهلاك لأن الأصل {asset} أُهلك بعده عن شهر لاحق. اعكس الشهر الأحدث أولًا ثم هذا الشهر. لم يتغير شيء.',
    'This depreciation cannot be reversed because asset {asset} was depreciated for a later month. Reverse the latest month first, then this one. Nothing changed.',
  ],
  'DEPRECIATION_ASSET_DISPOSED': [
    'لا يمكن عكس هذا الإهلاك لأن الأصل {asset} استُبعد بعده. لا تُعكس مسيّرات إهلاك أصل مستبعد. لم يتغير شيء.',
    'This depreciation cannot be reversed because asset {asset} was disposed of after it. A run that includes a disposed asset cannot be reversed. Nothing changed.',
  ],
  'PERMISSION_MISSING': [
    'لا تملك الصلاحية اللازمة لهذا الإجراء. اطلبها من المدير ثم أعد المحاولة. لم يتغير شيء.',
    'You do not have the permission this action needs. Ask an administrator for it and try again. Nothing changed.',
  ],
  'MASTER_BACKUP_TYPE_UNKNOWN': [
    'نوع نسخة البيانات الأساسية غير معروف. اختر نوعًا من القائمة. لم يتغير شيء.',
    'The master-data backup type is not known. Choose a type from the list. Nothing changed.',
  ],
  'MASTER_BACKUP_RESTORE_PERMISSION': [
    'استعادة هذا النوع تحتاج صلاحيتين معًا. اطلبهما من المدير ثم أعد المحاولة. لم يتغير شيء.',
    'Restoring this kind needs two permissions together. Ask an administrator for both and try again. Nothing changed.',
  ],
  'BUDGET_REPORT_RESTRICTED': [
    'أرقام الموازنة على مستوى الشركة تحتاج صلاحية «إجماليات الشركة». اطلب من المسؤول منح هذه الصلاحية لحسابك، أو اطلب التقرير من مدير المالية. لم يتغير شيء.',
    'Company-wide budget figures need the "company totals" permission. Ask the administrator to grant it to your account, or ask the finance manager for the report. Nothing changed.',
  ],
  'CREDIT_APPROVAL_UNAVAILABLE': [
    'اعتماد الائتمان غير متاح في هذا الإصدار. لم يتغير شيء.',
    'Credit approval is not available in this version. Nothing changed.',
  ],
  'CHEQUE_DIRECTION_INVALID': [
    'اتجاه الشيك يجب أن يكون مستلَمًا أو مُصدَرًا. اختر أحدهما ثم أعد المحاولة. لم يتغير شيء.',
    'The cheque direction must be received or issued. Choose one and try again. Nothing changed.',
  ],
  'CHEQUE_STATUS_INVALID': [
    'حالة الشيك المختارة غير صالحة. اخترها من القائمة ثم أعد المحاولة. لم يتغير شيء.',
    'The chosen cheque status is not valid. Choose it from the list and try again. Nothing changed.',
  ],
  'SETUP_LOCAL_ONLY': [
    'لا يمكن إجراء الإعداد الأول إلا من جهاز الخادم نفسه. افتح البرنامج على الجهاز الذي يعمل عليه الخادم وأعد المحاولة. لم يتغير شيء.',
    'The first setup can only be done from the server computer itself. Open the program on the computer that runs the server and try again. Nothing changed.',
  ],
  'SETUP_CLOSED': [
    'التثبيت يحتوي بيانات شركة أو مستخدمين بالفعل، فالإعداد الأول مغلق. استخدم المسار المعتمد لإضافة شركة أو استعادة بيانات. لم يتغير شيء.',
    'This installation already has company or user data, so the first setup is closed. Use the approved way to add a company or restore data. Nothing changed.',
  ],
  'COMPANY_CREATE_DISABLED': [
    'هذا التثبيت غير مرخّص لأكثر من شركة واحدة، فلا يمكن إضافة شركة الآن. فعّل ترخيص الشركات المتعددة من المورّد ثم أعد المحاولة. لم تُضف شركة.',
    'This installation is not licensed for more than one company, so a company cannot be added now. Get the multi-company licence from the vendor and try again. No company was added.',
  ],
  'COMPANY_KEY_REQUIRED': [
    'إضافة شركة جديدة تتطلب مفتاح شركة من المورّد لهذا الجهاز. أدخل المفتاح في شاشة الترخيص ثم أعد المحاولة. لم تُضف شركة.',
    'Adding a company needs a company key from the vendor for this computer. Enter the key on the licence screen and try again. No company was added.',
  ],
  'COMPANY_CODE_TAKEN': [
    'رمز الشركة مستخدم لشركة أخرى بالفعل. اكتب رمزًا مختلفًا للشركة الجديدة. لم تُضف شركة.',
    'This company code is already used by another company. Enter a different code for the new company. No company was added.',
  ],
  'PRINT_SETTINGS_TOO_MANY': [
    'عدد إعدادات الطباعة في الطلب أكبر من المسموح. احفظ على دفعات أصغر. لم يُحفظ شيء.',
    'There are too many print settings in one request. Save in smaller batches. Nothing was saved.',
  ],
  'PRINT_SETTINGS_DUPLICATE': [
    'نوع الطباعة مكرر في الطلب. أبقِ إعدادًا واحدًا لكل نوع ثم احفظ. لم يُحفظ شيء.',
    'A print type is listed twice. Keep one setting per type and save. Nothing was saved.',
  ],
  'VALUATION_METHOD_UNSUPPORTED': [
    'طريقة تقييم المخزون المختارة غير مدعومة في هذا التثبيت. اختر طريقة من القائمة. لم يُحفظ شيء.',
    'The chosen stock valuation method is not supported on this installation. Choose a method from the list. Nothing was saved.',
  ],
  'VALUATION_METHOD_LOCKED': [
    'لا تتغير طريقة تقييم المخزون ما دام في المخزن رصيد، حتى لا تختلف الأرقام قبل التغيير وبعده. صفّر الرصيد أو اتركها كما هي. لم يُحفظ شيء.',
    'The valuation method cannot change while there is stock on hand, so figures before and after do not disagree. Clear the stock or leave it as it is. Nothing was saved.',
  ],
  'STOCK_VALUE_NEGATIVE': [
    'هذه الحركة تجعل قيمة مخزون الصنف سالبة مع بقاء كمية، وهذا يفسد متوسط التكلفة. راجع تكلفة الحركة أو أعد إدخال المستند الأصلي بتكلفته الصحيحة ثم أعد المحاولة. لم يتغير شيء.',
    'This movement would leave the item with a negative stock value while quantity remains, which corrupts the average cost. Check the movement cost or re-enter the original document at its correct cost, then try again. Nothing changed.',
  ],
  'STOCK_SHORT_IN_WAREHOUSE': [
    'الكمية المتاحة في المخزن المختار أقل من المطلوبة. اكتب كمية أقل أو استلم الرصيد أولًا. لم يتغير شيء.',
    'The selected warehouse holds less than the quantity asked for. Enter a smaller quantity or receive the stock first. Nothing changed.',
  ],
  'LEDGER_REBUILD_NEEDS_WAREHOUSE': [
    'إعادة بناء الأرصدة تحتاج تحديد مخزن. اختر المخزن ثم أعد المحاولة. لم يتغير شيء.',
    'Rebuilding balances needs a warehouse. Choose the warehouse and try again. Nothing changed.',
  ],
  'WAREHOUSE_FIELD_REQUIRED': [
    'حقل مطلوب في بيانات المخزن ناقص. أكمل الحقول المطلوبة ثم احفظ. لم يُحفظ شيء.',
    'A required warehouse field is missing. Fill the required fields and save. Nothing was saved.',
  ],
  'AUDIT_PURGE_NOT_ALLOWED': [
    'لا يُنفَّذ تنظيف سجل التدقيق إلا من عمليات مسموح لها بذلك. نفّذه من الشاشة المعتمدة. لم يتغير شيء.',
    'An audit purge can run only from the operations allowed to do it. Run it from the approved screen. Nothing changed.',
  ],
  'USER_CHANGED_RELOAD': [
    'تغيّر المستخدم المسجَّل دخوله. حدّث الصفحة وأعد المحاولة. لم يتغير شيء.',
    'The signed-in user changed. Reload the page and try again. Nothing changed.',
  ],
  'LICENCE_SUPER_ADMIN_ONLY': [
    'تطبيق مفتاح الترخيص يغيّر التثبيت كله، فيقوم به المدير الأعلى فقط. اطلب ذلك منه. لم يتغير شيء.',
    'Applying a licence key changes the whole installation, so only a super administrator may do it. Ask one to do it. Nothing changed.',
  ],
  'LICENCE_ID_INVALID': [
    'معرّف الترخيص غير صالح. اخترْه من قائمة التراخيص ثم أعد المحاولة. لم يتغير شيء.',
    'The licence identifier is not valid. Choose it from the licences list and try again. Nothing changed.',
  ],
  'LICENSE_KEY_MALFORMED': [
    'مفتاح الترخيص غير مكتمل أو منسوخ بشكل خاطئ. انسخ المفتاح كاملاً كما أرسله المورّد وألصقه دون مسافات إضافية.',
    'The licence key is incomplete or was copied wrongly. Copy the whole key exactly as the supplier sent it and paste it without extra characters.',
  ],
  'LICENSE_KEY_UNSUPPORTED_VERSION': [
    'صيغة مفتاح الترخيص هذه لا يدعمها هذا الإصدار من البرنامج. اطلب من المورّد مفتاحاً بالصيغة المناسبة لإصدارك.',
    'This licence key format is not supported by this version of the program. Ask the supplier for a key that matches your version.',
  ],
  'LICENSE_KEY_BAD_FIELD': [
    'بيانات داخل مفتاح الترخيص غير صالحة. لا تعدّل المفتاح، واطلب من المورّد إصدار مفتاح جديد.',
    'A field inside the licence key is not valid. Do not edit the key, and ask the supplier to issue a new one.',
  ],
  'LICENSE_KEY_NO_PUBLIC_KEY': [
    'تعذّر التحقق من المفتاح لأن مفتاح التحقق المعتمد غير متاح في هذا التثبيت. تواصل مع المورّد لاستعادته، فبياناتك محفوظة.',
    'The key could not be checked because the approved verification key is not available in this installation. Contact the supplier to restore it; your data is safe.',
  ],
  'LICENSE_KEY_BAD_SIGNATURE': [
    'توقيع مفتاح الترخيص غير صحيح، فالمفتاح مزيّف أو تالف أو معدَّل. استخدم المفتاح الأصلي كما أصدره المورّد.',
    'The licence key signature is not valid, so the key is forged, damaged or edited. Use the original key exactly as the supplier issued it.',
  ],
  'LICENSE_KEY_ALREADY_USED': [
    'هذا المفتاح استُخدم من قبل ولا يمكن تطبيقه مرة ثانية. اطلب من المورّد مفتاحاً جديداً للعملية المطلوبة.',
    'This key was already used and cannot be applied twice. Ask the supplier for a new key for the operation you need.',
  ],
  'LICENSE_KEY_FUTURE': [
    'تاريخ إصدار المفتاح بعد تاريخ هذا الجهاز. صحّح تاريخ الجهاز ثم أعد المحاولة، أو تواصل مع المورّد.',
    'The key was issued after this computer\'s date. Correct the computer date and try again, or contact the supplier.',
  ],
  'LICENSE_KEY_INCOMPLETE': [
    'مفتاح الترخيص ينقصه جزء من بياناته. انسخ المفتاح كاملاً أو اطلب من المورّد إعادة إرساله.',
    'The licence key is missing part of its data. Copy the whole key or ask the supplier to send it again.',
  ],
  'LICENSE_KEY_WRONG_LICENSE': [
    'هذا المفتاح مخصص لترخيص آخر غير المثبّت هنا. تأكد من أنه مفتاح هذه الشركة أو اطلب من المورّد المفتاح الصحيح.',
    'This key belongs to a different licence than the one installed here. Check that it is this company\'s key or ask the supplier for the right one.',
  ],
  'LICENSE_KEY_WRONG_MACHINE': [
    'هذا المفتاح مخصص لجهاز آخر. أرسل للمورّد كود الطلب من شاشة الترخيص في هذا الجهاز ليصدر لك مفتاحاً مناسباً.',
    'This key is for a different computer. Send the supplier the request code shown on the licence screen of this computer so a matching key can be issued.',
  ],
  'LICENSE_KEY_WRONG_TYPE': [
    'نوع هذا المفتاح لا يناسب حالة الترخيص الحالية، كأن يكون مفتاح تجديد قبل التفعيل. اسأل المورّد عن المفتاح الصحيح لحالتك.',
    'This key type does not fit the current licence state, for example a renewal key before activation. Ask the supplier which key your situation needs.',
  ],
  'LICENSE_SEATS_BELOW_USED': [
    'عدد المقاعد في هذا المفتاح أقل من الحسابات المستخدمة فعلاً، والحساب المحذوف لا يُرجع مقعده. اطلب من المورّد مفتاحاً يغطي عدد الحسابات الحالي على الأقل. لم يتغير شيء.',
    'The seat count in this key is lower than the accounts already in use, and a removed account never returns its seat. Ask the supplier for a key that covers at least the current number of accounts. Nothing changed.',
  ],
  'BACKUP_RESTORE_COMPANY_NOT_LICENSED': [
    'هذه الشركة ليس لها مفتاح تفعيل على هذا الجهاز، فلا يمكن استعادة مستخدميها. من شاشة الترخيص أدخل مفتاح تفعيل هذه الشركة (الذي تُصدره أنت من أداة الترخيص)، ثم أعد الاستعادة. لم تُستعد أي بيانات.',
    'This company has no activation key on this computer, so its users cannot be restored. On the licence screen enter this company\'s activation key, then restore again. Nothing was restored.',
  ],
  'BACKUP_RESTORE_SEATS_EXCEEDED': [
    'ملف النسخة يحوي حسابات مستخدمين أكثر من عدد مقاعد الترخيص (عدد المستخدمين في الملف يظهر في شاشة فحص الملف)، فلم تُستعد أي بيانات. اطلب من المورّد مفتاح مقاعد إضافية وطبّقه من شاشة الترخيص، ثم أعد الاستعادة. لم يتغير شيء.',
    'The backup file holds more user accounts than the licence allows, so nothing was restored. Ask the supplier for a seats key, apply it on the licence screen, and restore again. Nothing changed.',
  ],
  'LICENSE_V2_UNAVAILABLE': [
    'ميزة الترخيص لكل شركة غير متاحة في هذه النسخة من البرنامج، وما زال الترخيص الحالي سارياً. استخدم الترخيص العادي، أو اطلب من المورّد نسخة تدعم هذه الميزة.',
    'The per-company licence feature is not available in this build, and the current licence is still enforced. Use the normal licence, or ask the supplier for a build that supports it.',
  ],
  'LICENSE_SEATS_EXHAUSTED': [
    'استُهلكت كل مقاعد الترخيص، فلا يمكن إنشاء حساب جديد. اطلب من المورّد مفتاح مقاعد إضافية ثم أعد المحاولة.',
    'All licence seats are in use, so a new account cannot be created. Ask the supplier for an extra seats key and try again.',
  ],
  'LICENSE_ALREADY_ACTIVE': [
    'الترخيص مفعّل بالفعل على هذا الجهاز. لتمديده استخدم مفتاح تجديد، ولنقله اطلب مفتاح نقل من المورّد.',
    'The licence is already active on this computer. Use a renewal key to extend it, or ask the supplier for a transfer key to move it.',
  ],
  'LICENSE_NOT_INSTALLED': [
    'لا يوجد ترخيص مفعّل على هذا الجهاز. أدخل مفتاح التفعيل الذي أصدره المورّد من شاشة الترخيص.',
    'No licence is activated on this computer. Enter the activation key the supplier issued from the licence screen.',
  ],
  'LICENSE_NOT_FOUND_FOR_COMPANY': [
    'لا يوجد ترخيص مفعّل لهذه الشركة. أدخل مفتاح تفعيل هذه الشركة من شاشة الترخيص أو اطلبه من المورّد.',
    'No licence is activated for this company. Enter this company\'s activation key from the licence screen or ask the supplier for it.',
  ],
  'LICENSE_STATE_DAMAGED': [
    'ملف حالة الترخيص تالف. لا تحذفه، وتواصل مع المورّد لاستعادته؛ بياناتك محفوظة.',
    'The licence state file is damaged. Do not delete it, and contact the supplier to restore it; your data is safe.',
  ],
  'LICENSE_CLOCK_STILL_BEHIND': [
    'تاريخ الجهاز ما زال أقدم من آخر استخدام مسجّل للترخيص. صحّح تاريخ ووقت الجهاز ثم أعد المحاولة.',
    'The computer date is still earlier than the last recorded use of the licence. Correct the computer date and time and try again.',
  ],
  'LICENSE_RECONCILE_STALE': [
    'تغيّرت حالة الترخيص أثناء العملية. أغلق شاشة الترخيص وافتحها من جديد ثم أعد المحاولة.',
    'The licence state changed during the operation. Close the licence screen, open it again and retry.',
  ],
  'LICENSE_STATE_WRITE_FAILED': [
    'تعذّر حفظ حالة الترخيص على القرص. تأكد من وجود مساحة كافية وصلاحية الكتابة ثم أعد المحاولة. لم يُستهلك المفتاح.',
    'The licence state could not be saved to disk. Check that there is free space and write permission, then try again. The key was not consumed.',
  ],
  'LICENSE_PUBLIC_KEY_MISSING': [
    'تعذّر التحقق من الترخيص لأن مفتاح التحقق المعتمد غير متاح. احتفظ بالبيانات وتواصل مع المورّد لاستعادته.',
    'The licence could not be checked because the approved verification key is unavailable. Keep the data and contact the supplier to restore it.',
  ],
  'LICENSE_STATUS_INVALID': [
    'حالة الترخيص المسجلة غير صالحة. تواصل مع المورّد، وبياناتك محفوظة.',
    'The recorded licence status is not valid. Contact the supplier; your data is safe.',
  ],
  'LICENSE_EXPIRED': [
    'انتهى الترخيص. أدخل مفتاح تجديد من شاشة الترخيص لمتابعة العمل، وبياناتك ونسخك الاحتياطية محفوظة.',
    'The licence has expired. Enter a renewal key on the licence screen to continue; your data and backups are safe.',
  ],
  'LICENSE_REQUIRED': [
    'لا يوجد ترخيص ساري لهذا التثبيت. أدخل مفتاح التفعيل من شاشة الترخيص.',
    'There is no valid licence for this installation. Enter the activation key on the licence screen.',
  ],
  'LICENSE_REVOKED': [
    'أُلغي هذا الترخيص. تواصل مع المورّد، وبياناتك محفوظة.',
    'This licence was revoked. Contact the supplier; your data is safe.',
  ],
  'LICENSE_WRONG_MACHINE': [
    'الترخيص مخصص لجهاز آخر. اطلب من المورّد نقلاً معتمداً، وبياناتك محفوظة.',
    'The licence belongs to another computer. Ask the supplier for an authorised transfer; your data is safe.',
  ],
  'LICENSE_NOT_YET_VALID': [
    'لم يبدأ سريان الترخيص بعد. تحقق من تاريخ الجهاز وصحّحه أو تواصل مع المورّد.',
    'The licence has not started yet. Check and correct the computer date, or contact the supplier.',
  ],
  'LICENSE_CLOCK_TAMPERED': [
    'تاريخ الجهاز تراجع عن آخر استخدام مسجّل فتوقف العمل. أعد ضبط التاريخ الصحيح، وإن استمر ذلك فتواصل مع المورّد.',
    'The computer date went back past the last recorded use, so work stopped. Set the correct date, and contact the supplier if it continues.',
  ],
  'EDITION_MODULE_DISABLED': [
    'هذه الشاشة ليست ضمن «نسخة المخازن فقط» المفعّلة لهذه الشركة، ولذلك أغلقها الخادم. يستطيع المدير العام إعادة النسخة الكاملة من إعدادات الشركة. لم يتغير شيء.',
    'This screen is not part of the warehouse-only edition set for this company, so the server closed it. The super administrator can switch back to the full edition in the company settings. Nothing changed.',
  ],
};
