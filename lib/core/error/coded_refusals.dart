/// Reviewed sentences for refusals that used to travel without a code:
/// what happened and how to fix it, `[Arabic, English]`. Values arrive as
/// `params` and fill the `{name}` slots.
const Map<String, List<String>> codedRefusals = {
  'WAREHOUSE_CODE_TAKEN': [
    'رمز المخزن {code} مستخدم لمخزن آخر. اكتب رمزًا مختلفًا ثم احفظ. لم يُحفظ شيء.',
    'The warehouse code {code} is already used by another warehouse. Enter a different code and save. Nothing was saved.',
  ],
  'WAREHOUSE_PURPOSE_INVALID': [
    'غرض المخزن لازم يكون «عام» أو «مواد خام» أو «منتج تام». اختر واحدًا من القائمة ثم احفظ. لم يُحفظ شيء.',
    'A store purpose must be general, raw materials or finished goods. Choose one of the three and save. Nothing was saved.',
  ],
  'ITEM_TYPE_INVALID': [
    'نوع الصنف لازم يكون «عام» أو «مادة خام» أو «منتج تام». اختر واحدًا من القائمة ثم احفظ. لم يُحفظ شيء.',
    'An item type must be general, raw material or finished product. Choose one of the three and save. Nothing was saved.',
  ],
  'ITEM_OPENING_WAREHOUSE_FORBIDDEN': [
    'ليس لك صلاحية استلام مخزون في أي مخزن نشط في فرعك، فلا يُحفظ الرصيد الافتتاحي. اطلب من المدير إضافة مخزن إلى صلاحياتك أو احفظ الصنف بلا رصيد. لم يُحفظ شيء.',
    'You are not allowed to receive stock into any active warehouse of your branch, so the opening stock cannot be saved. Ask the administrator to add a warehouse to your access, or save the item without opening stock. Nothing was saved.',
  ],
  'STOCK_DOC_VERSION_CHANGED': [
    'تغيّر المستند بعد أن فتحته. أعد تحميله ثم أعد التصحيح. لم يُحفظ شيء.',
    'The document changed after you opened it. Reload it and correct again. Nothing was saved.',
  ],
  'STOCKTAKE_QUANTITY_SCALE': [
    'الكمية المعدودة لا تتجاوز أربع خانات عشرية. صحّح الرقم ثم أعد الحفظ. لم يُحفظ شيء.',
    'A counted quantity can have at most four decimal places. Correct the figure and save again. Nothing was saved.',
  ],
  'STOCKTAKE_REJECT_STAGE': [
    'لا يمكن إرجاع الجرد إلى العد إلا وهو بانتظار المراجعة. أعد تحميل الجرد واختر الإجراء المناسب لحالته الحالية. لم يتغير شيء.',
    'A count can be sent back to counting only while it waits for review. Reload the count and choose the action that fits its current stage. Nothing changed.',
  ],
  'STOCKTAKE_REVIEW_CHANGED': [
    'تغيّر الجرد بعد أن فتحته: عالجه شخص آخر قبل لحظة. أعد تحميله ثم أعد المحاولة. لم يتغير شيء.',
    'The count changed after you opened it: someone else handled it a moment ago. Reload it and try again. Nothing changed.',
  ],
  'STOCK_TAKE_NOT_COUNTING': [
    'لا يمكن إضافة موقع لأن الجرد ليس في مرحلة العد. افتح جردًا في مرحلة العد أو ابدأ جردًا جديدًا. ما أدخلته محفوظ.',
    'A location cannot be added because the count is not open for counting. Open a count that is in the counting stage or start a new count. What you entered is kept.',
  ],
  'STOCK_TAKE_ITEM_NOT_IN_SESSION': [
    'هذا الصنف ليس ضمن هذا الجرد. اختر صنفًا من الجرد أو أضفه عند فتح جرد جديد. لم يُحفظ شيء.',
    'This item is not part of this count. Choose an item that is in the count, or include it when you open a new count. Nothing was saved.',
  ],
  'STOCK_TAKE_LOCATION_NOT_FOUND': [
    'موقع التخزين غير موجود. اختر موقعًا نشطًا من مخزن الجرد. ما عددته محفوظ.',
    'The storage location was not found. Choose an active location of the counted warehouse. What you counted is kept.',
  ],
  'STOCK_TAKE_LOCATION_INACTIVE': [
    'موقع التخزين غير مفعّل. فعّله من شاشة المواقع أو اختر موقعًا نشطًا من مخزن الجرد. ما عددته محفوظ.',
    'The storage location is inactive. Activate it in the Locations screen or choose an active location of the counted warehouse. What you counted is kept.',
  ],
  'STOCK_TAKE_LOCATION_WRONG_WAREHOUSE': [
    'الموقع المختار يتبع مخزنًا آخر غير مخزن الجرد. اختر موقعًا من مخزن الجرد. ما عددته محفوظ.',
    'The chosen location belongs to a warehouse other than the counted one. Choose a location of the counted warehouse. What you counted is kept.',
  ],
  'STOCK_TAKE_LOT_REQUIRED': [
    'هذا الصنف له دفعات. اختر الدفعة التي وجدتها على الموقع ثم احفظ. لم يُحفظ شيء.',
    'This item is lot-tracked. Choose the lot you found on the shelf and save. Nothing was saved.',
  ],
  'STOCK_TAKE_LOT_NOT_IN_SESSION': [
    'هذه الدفعة ليست ضمن هذا الجرد لهذا الصنف. اختر دفعة من الجرد. لم يُحفظ شيء.',
    'This lot is not part of this count for the item. Choose a lot that is in the count. Nothing was saved.',
  ],
  'STOCK_TAKE_LOCATION_ALREADY_COUNTED': [
    'هذا الموقع موجود بالفعل في الجرد لنفس الصنف. سجّل الكمية على سطره بدل إضافته مرة ثانية. لم يُحفظ شيء.',
    'This location is already a row of the count for the item. Enter the quantity on that row instead of adding it again. Nothing was saved.',
  ],
  'ITEM_CODE_RETIRED': [
    'كود الصنف {code} كان لصنف محذوف ويبقى محجوزًا لمستنداته وحركاته القديمة. اكتب كودًا آخر ثم احفظ. لم يُحفظ شيء.',
    'The item code {code} belonged to a deleted item and stays reserved for its old documents and movements. Enter a different code and save. Nothing was saved.',
  ],
  'WAREHOUSE_DEFAULT_INACTIVE': [
    'المخزن {code} موقوف فلا يصلح أن يكون المخزن الافتراضي لفرعه، والمستندات تُرحَّل على الافتراضي. فعّل المخزن أولًا أو اجعل مخزنًا آخر هو الافتراضي. لم يتغير شيء.',
    'The warehouse {code} is disabled and cannot be the default of its branch, where documents post. Activate the warehouse first or make another warehouse the default. Nothing changed.',
  ],
  'STOCKVOUCHER_LOT_QUARANTINE': [
    'الدفعة المختارة في الحجر ولا يجوز صرفها بإذن صرف. اختر دفعة أخرى أو أخرجها من الحجر أولًا ثم أعد المحاولة. لم يُرحَّل شيء.',
    'The selected lot is in quarantine and cannot be issued on an issue voucher. Choose another lot or release it from quarantine first, then try again. Nothing was posted.',
  ],
  'IMPORT_ITEM_HAS_STOCK': [
    'الصنف {code} له حركات مخزون، فلا تتغير وحدته الأساسية ولا تتبع مخزونه عن طريق الاستيراد. احذف عمود الوحدة أو التتبع من الملف أو أبقِ قيمته كما هي ثم أعد الاستيراد. لم يُحفظ شيء.',
    'The item {code} has stock movements, so its base unit and stock tracking cannot be changed by import. Remove the unit or tracking column from the file or keep its current value, then import again. Nothing was saved.',
  ],
  'WAREHOUSE_CODE_RETIRED': [
    'الرمز {code} كان لمخزن محذوف ويبقى محجوزًا لسجلاته. اكتب رمزًا جديدًا ثم احفظ. لم يُحفظ شيء.',
    'The code {code} belonged to a deleted warehouse and stays reserved for its records. Enter a new code and save. Nothing was saved.',
  ],
  'WAREHOUSE_BRANCH_CHANGE_DEFAULT': [
    'المخزن {code} هو المخزن الافتراضي لفرعه فلا ينقل إلى فرع آخر. اجعل مخزنًا آخر هو الافتراضي أولًا ثم انقله. لم يتغير شيء.',
    'The warehouse {code} is the default warehouse of its branch and cannot be moved to another branch. Make another warehouse the default first, then move it. Nothing changed.',
  ],
  'WAREHOUSE_BRANCH_CHANGE_HAS_HISTORY': [
    'المخزن {code} فيه رصيد أو حركات مخزون، ونقله إلى فرع آخر يغيّر نسبة سجلاته. أنشئ مخزنًا جديدًا في الفرع المطلوب وانقل إليه الرصيد بإذن تحويل. لم يتغير شيء.',
    'The warehouse {code} has stock or stock movements, and moving it to another branch would change which branch its records belong to. Create a new warehouse in the branch you want and move the stock with a transfer. Nothing changed.',
  ],
  'WAREHOUSE_CODE_FORMAT': [
    'رمز المخزن غير صالح، فيجب ألا يزيد على 20 حرفًا وألا يحوي مسافات. اكتب رمزًا قصيرًا بلا مسافات ثم احفظ. لم يُحفظ شيء.',
    'The warehouse code is not valid. It must be at most 20 characters with no spaces. Enter a short code without spaces and save. Nothing was saved.',
  ],
  'WAREHOUSE_ASOF_INVALID': [
    'تاريخ التقرير غير صالح. اكتب التاريخ بصيغة سنة-شهر-يوم ثم أعد المحاولة. لم يتغير شيء.',
    'The report date is not valid. Enter the date as year-month-day and try again. Nothing changed.',
  ],
  'BRANCH_HAS_ACTIVE_CHILDREN': [
    'تحت هذه الوحدة {count} وحدة نشطة فلا توقف. أوقف الوحدات التي تحتها أولًا ثم أوقفها. لم يتغير شيء.',
    'This unit still has {count} active units under it and cannot be deactivated. Deactivate the units under it first, then deactivate it. Nothing changed.',
  ],
  'BRANCH_HAS_STOCK': [
    'مخازن هذه الوحدة ما زال فيها رصيد في {count} بندًا فلا توقف. انقل الرصيد بإذن تحويل أو أخرجه ثم أوقف الوحدة. لم يتغير شيء.',
    'The warehouses of this unit still hold stock in {count} items and the unit cannot be deactivated. Move the stock with a transfer, or issue it, then deactivate the unit. Nothing changed.',
  ],
  'WAREHOUSE_HAS_OPEN_DOCUMENTS': [
    'المخزن {code} عليه {count} مستند غير مرحّل أو جرد مفتوح فلا يُوقف. رحّل هذه المستندات أو ألغها وأنهِ الجرد ثم أوقف المخزن. لم يتغير شيء.',
    'The warehouse {code} has {count} unposted documents or an open stock count and cannot be deactivated. Post or cancel them and finish the count, then deactivate the warehouse. Nothing changed.',
  ],
  'WAREHOUSE_HAS_OPEN_TRANSFERS': [
    'المخزن {code} طرف في {count} إذن تحويل لم يكتمل فلا يُوقف. استلم هذه التحويلات أو أغلقها أو ألغها ثم أوقف المخزن. لم يتغير شيء.',
    'The warehouse {code} is part of {count} stock transfers that have not finished and cannot be deactivated. Receive, close or cancel those transfers, then deactivate the warehouse. Nothing changed.',
  ],
  'WAREHOUSE_HAS_STOCK': [
    'المخزن {code} ما زال فيه رصيد في {count} صنفًا فلا يُوقف. انقل الرصيد إلى مخزن آخر بإذن تحويل أو أخرجه ثم أوقف المخزن. لم يتغير شيء.',
    'The warehouse {code} still holds stock in {count} items and cannot be deactivated. Move the stock to another warehouse with a transfer, or issue it, then deactivate the warehouse. Nothing changed.',
  ],
  'WAREHOUSE_OTHER_BRANCH': [
    'المخزن {code} يتبع فرعًا آخر، ولا ينقل المستند بضاعة بين الفروع. اختر مخزنًا من فرع المستند. لم يُحفظ شيء.',
    'The warehouse {code} belongs to another branch, and a document cannot move goods between branches. Choose a warehouse of the document branch. Nothing was saved.',
  ],
  'WAREHOUSE_DOC_INACTIVE': [
    'المخزن {code} متوقف. فعّله من شاشة المخازن أو اختر مخزنًا آخر. لم يُحفظ شيء.',
    'The warehouse {code} is inactive. Activate it in the Warehouses screen or choose another warehouse. Nothing was saved.',
  ],
  'ACCOUNT_MAP_MISSING': [
    'حساب النظام المطلوب {code} غير موجود في دليل حسابات الشركة. أضف حسابًا بهذا الرمز في دليل الحسابات ثم أعد المحاولة. لم يُحفظ شيء.',
    'The required system account {code} does not exist in the chart of accounts of the company. Add an account with this code in the chart of accounts, then try again. Nothing was saved.',
  ],
  'ACCOUNT_MAP_GROUPING': [
    'الحساب {code} المربوط بالنظام حساب تجميعي ولا يقبل قيودًا. اربط حسابًا فرعيًا بدلًا منه ثم أعد المحاولة. لم يُحفظ شيء.',
    'The account {code} linked to the system is a grouping account and cannot receive entries. Link a sub-account instead, then try again. Nothing was saved.',
  ],
  'ACCOUNT_MAP_INACTIVE': [
    'الحساب {code} المربوط بالنظام متوقف. فعّله من دليل الحسابات ثم أعد المحاولة. لم يُحفظ شيء.',
    'The account {code} linked to the system is inactive. Activate it in the chart of accounts, then try again. Nothing was saved.',
  ],
  'BUDGET_CENTER_INACTIVE': [
    'مركز التكلفة {code} متوقف ولا يقبل ميزانية جديدة. فعّله من شاشة مراكز التكلفة أو اختر مركزًا آخر. لم تُحفظ الميزانية.',
    'The cost center {code} is inactive and cannot take a new budget. Activate it in the Cost Centers screen or choose another center. The budget was not saved.',
  ],
  'BUDGET_ACCOUNT_HEADING': [
    'الحساب {code} حساب رئيسي ولا تُسجَّل عليه ميزانية. اختر حسابًا فرعيًا من حسابات الإيرادات أو المصروفات. لم تُحفظ الميزانية.',
    'The account {code} is a heading account and cannot take a budget. Choose a sub-account from the revenue or expense accounts. The budget was not saved.',
  ],
  'BUDGET_ACCOUNT_TYPE': [
    'الحساب {code} ليس حساب إيراد أو مصروف، والميزانية تُسجَّل لهذين النوعين فقط. اختر حساب إيراد أو مصروف. لم تُحفظ الميزانية.',
    'The account {code} is not a revenue or expense account, and a budget is kept for those two types only. Choose a revenue or expense account. The budget was not saved.',
  ],
  'COST_CENTER_CODE_TAKEN': [
    'رمز مركز التكلفة {code} مستخدم بالفعل. اكتب رمزًا مختلفًا ثم احفظ. لم يُحفظ شيء.',
    'The cost center code {code} is already used. Enter a different code and save. Nothing was saved.',
  ],
  'COST_CENTER_POST_INACTIVE': [
    'مركز التكلفة {code} متوقف ولا يقبل قيودًا جديدة. فعّله من شاشة مراكز التكلفة أو اختر مركزًا آخر. لم يُحفظ شيء.',
    'The cost center {code} is inactive and takes no new entries. Activate it in the Cost Centers screen or choose another center. Nothing was saved.',
  ],
  'COST_CENTER_OUT_OF_DATES': [
    'مركز التكلفة {code} غير صالح في تاريخ {day}. اختر تاريخًا داخل فترة صلاحية المركز أو مركزًا آخر. لم يُحفظ شيء.',
    'The cost center {code} is not valid on {day}. Choose a date inside its validity dates or another center. Nothing was saved.',
  ],
  'PERIOD_RANGE_OVERLAP': [
    'المدة المدخلة تتداخل مع الفترة {code} (من {from} إلى {to}). اختر مدة لا تتقاطع مع فترة موجودة. لم تُحفظ الفترة.',
    'The range you entered overlaps the period {code} (from {from} to {to}). Choose a range that does not cross an existing period. The period was not saved.',
  ],
  'REVERSAL_DATE_INVALID': [
    'تاريخ العكس غير صحيح. اختر تاريخًا حقيقيًا من التقويم ثم أعد العكس. لم يُعكس شيء.',
    'The reversal date is not valid. Choose a real date from the calendar and reverse again. Nothing was reversed.',
  ],
  'REVERSAL_DATE_RANGE': [
    'تاريخ العكس لا يسبق تاريخ القيد ({day}) ولا يكون بعد اليوم. اختر تاريخًا بينهما ثم أعد العكس. لم يُعكس شيء.',
    'The reversal date cannot be before the entry date ({day}) or after today. Choose a date between them and reverse again. Nothing was reversed.',
  ],
  'PERIOD_CLOSED_REVERSAL': [
    'الفترة {code} مغلقة فلا يمكن تسجيل العكس بتاريخ {day}. اعكس القيد مرة أخرى واختر تاريخ عكس داخل فترة مفتوحة، فالفترة المقفلة لا تُعاد فتحها في البرنامج. لم يُعكس شيء.',
    'The period {code} is closed, so the reversal cannot be dated {day}. Reverse the entry again and choose a reversal date inside an open period, because a closed period cannot be reopened in the program. Nothing was reversed.',
  ],
  'OPENING_ITEM_HAS_STOCK': [
    'الصنف {code} له رصيد افتتاحي أُدخل من نموذج الصنف عند إنشائه، ولا يجوز إدخاله مرة ثانية في مستند الأرصدة الافتتاحية. اختر طريقة واحدة: اترك هذا الصنف خارج المستند ليبقى رصيده كما أُدخل، أو احذف رصيده من الصنف ثم أدخله هنا مع بقية الأصناف. لم يُحفظ شيء.',
    'The item {code} already has opening stock entered on its own form when it was created, so it cannot be entered again in the opening-balance document. Choose one way: leave this item out of the document so its stock stays as entered, or remove its stock from the item and enter it here with the other items. Nothing was saved.',
  ],
  'OPENING_ACCOUNT_GROUPING': [
    'السطر {line}: الحساب {code} تجميعي ولا يحمل رصيدًا. اختر حسابًا فرعيًا لهذا السطر. لم يُحفظ شيء.',
    'Line {line}: the account {code} is a grouping account and cannot carry a balance. Choose a sub-account for this line. Nothing was saved.',
  ],
  'OPENING_ACCOUNT_INACTIVE': [
    'السطر {line}: الحساب {code} متوقف. فعّله من دليل الحسابات أو اختر حسابًا آخر. لم يُحفظ شيء.',
    'Line {line}: the account {code} is inactive. Activate it in the chart of accounts or choose another account. Nothing was saved.',
  ],
  'OPENING_ACCOUNT_CURRENCY': [
    'السطر {line}: عملة الحساب {code} هي {currency} بينما عملة المستند {expected}. اختر حسابًا بعملة المستند. لم يُحفظ شيء.',
    'Line {line}: the account {code} uses {currency} while the document uses {expected}. Choose an account in the document currency. Nothing was saved.',
  ],
  'CASH_CODE_TAKEN': [
    'رمز الحساب النقدي {code} مستخدم بالفعل. اكتب رمزًا مختلفًا ثم احفظ. لم يُحفظ شيء.',
    'The cash account code {code} is already used. Enter a different code and save. Nothing was saved.',
  ],
  'CASH_LEDGER_GROUPING': [
    'الحساب {code} تجميعي ولا يصلح لصندوق أو بنك. اختر حسابًا فرعيًا. لم يُحفظ شيء.',
    'The account {code} is a grouping account and cannot serve as a cash box or bank. Choose a sub-account. Nothing was saved.',
  ],
  'CASH_LEDGER_INACTIVE': [
    'الحساب {code} متوقف. فعّله من دليل الحسابات أو اختر حسابًا آخر. لم يُحفظ شيء.',
    'The account {code} is inactive. Activate it in the chart of accounts or choose another account. Nothing was saved.',
  ],
  'CASH_LEDGER_TAKEN': [
    'الحساب {code} مربوط بالفعل بالحساب النقدي {cashCode}. اختر حسابًا آخر غير مربوط. لم يُحفظ شيء.',
    'The account {code} is already linked to the cash account {cashCode}. Choose another account that is not linked. Nothing was saved.',
  ],
  'VOUCHER_COST_CENTER_INACTIVE': [
    'مركز التكلفة {code} متوقف. فعّله من شاشة مراكز التكلفة أو اختر مركزًا آخر للسند. لم يُحفظ شيء.',
    'The cost center {code} is inactive. Activate it in the Cost Centers screen or choose another center for the voucher. Nothing was saved.',
  ],
  'VOUCHER_COUNTER_GROUPING': [
    'الحساب المقابل {code} تجميعي ولا يقبل قيودًا. اختر حسابًا فرعيًا كحساب مقابل. لم يُحفظ شيء.',
    'The counter account {code} is a grouping account and cannot receive entries. Choose a sub-account as the counter account. Nothing was saved.',
  ],
  'VOUCHER_COUNTER_INACTIVE': [
    'الحساب المقابل {code} متوقف. فعّله من دليل الحسابات أو اختر حسابًا آخر. لم يُحفظ شيء.',
    'The counter account {code} is inactive. Activate it in the chart of accounts or choose another account. Nothing was saved.',
  ],
  'COMPANY_CODE_IN_USE': [
    'رمز الشركة {code} تستخدمه شركة أخرى. اكتب رمزًا مختلفًا ثم احفظ. لم يتغير شيء.',
    'The company code {code} is used by another company. Enter a different code and save. Nothing changed.',
  ],
  'BRANCH_CODE_TAKEN': [
    'رمز الفرع {code} موجود بالفعل في هذه الشركة. اكتب رمزًا مختلفًا ثم احفظ. لم يُحفظ شيء.',
    'The branch code {code} already exists in this company. Enter a different code and save. Nothing was saved.',
  ],
  'COMPANY_HQ_EXISTS': [
    'للشركة مقر رئيسي بالفعل (الرمز {code}) ولا يجوز أكثر من مقر واحد. اجعل هذا الفرع فرعًا عاديًا أو غيّر نوع المقر الحالي أولًا. لم يُحفظ شيء.',
    'The company already has a headquarters (code {code}) and only one is allowed. Make this branch a regular branch or change the type of the current headquarters first. Nothing was saved.',
  ],
  'ASSET_ACCOUNT_UNPOSTABLE': [
    'الحساب {code} لا يقبل قيودًا لأنه تجميعي أو متوقف. اختر حسابًا فرعيًا نشطًا. لم يُحفظ شيء.',
    'The account {code} cannot receive entries because it is a grouping account or inactive. Choose an active sub-account. Nothing was saved.',
  ],
  'IMPORT_ACCOUNT_CHANGED': [
    'تغيّر الحساب {code} أثناء استيراد الملف. أعد قراءة الملف ثم كرر الاستيراد. لم يُحفظ شيء.',
    'The account {code} changed while the file was being imported. Read the file again and repeat the import. Nothing was saved.',
  ],
  'BATCH_ITEM_NOT_TRACKED': [
    'الصنف {code} غير مخزني فلا تُسجَّل له دفعات. اختر صنفًا مخزنيًا. لم يُحفظ شيء.',
    'The item {code} is not stock-tracked, so no lots are kept for it. Choose a stock-tracked item. Nothing was saved.',
  ],
  'CATEGORY_FIELDS_REQUIRED': [
    'بيانات التصنيف ناقصة. اكتب الرمز والاسم بالعربية والاسم بالإنجليزية ثم احفظ. لم يُحفظ شيء.',
    'The category data is incomplete. Enter the code, the Arabic name and the English name, then save. Nothing was saved.',
  ],
  'CATEGORY_CODE_TAKEN': [
    'رمز التصنيف {code} مستخدم بالفعل. اكتب رمزًا مختلفًا ثم احفظ. لم يُحفظ شيء.',
    'The category code {code} is already used. Enter a different code and save. Nothing was saved.',
  ],
  'CATEGORY_CODE_RETIRED': [
    'رمز التصنيف {code} كان يخص تصنيفًا محذوفًا ويظل محجوزًا لسجلاته. اكتب رمزًا مختلفًا ثم احفظ. لم يُحفظ شيء.',
    'The category code {code} belonged to a deleted category and stays reserved for its records. Enter a different code and save. Nothing was saved.',
  ],
  'ITEM_UNIT_NAME_TAKEN': [
    'للصنف {code} وحدة باسم {unit} بالفعل. اختر اسمًا مختلفًا للوحدة. لم يُحفظ شيء.',
    'The item {code} already has a unit named {unit}. Choose a different name for the unit. Nothing was saved.',
  ],
  'UNIT_BASE_FACTOR': [
    'معامل الوحدة الأساسية للصنف {code} يجب أن يساوي 1. اكتب 1 لهذه الوحدة أو اجعلها وحدة غير أساسية. لم يُحفظ شيء.',
    'The factor of the base unit of the item {code} must be 1. Enter 1 for this unit or make it a non-base unit. Nothing was saved.',
  ],
  'STOCKDOC_CHANGED_RELOAD': [
    'عُدّل هذا المستند بعد أن فتحته، فلم يُحذف حتى لا يضيع تعديل زميلك. أعد تحميل المستند، راجع التعديلات، ثم احذفه إن كان ما زال مطلوبًا.',
    'This document changed after you opened it, so it was not discarded and your colleague\'s edit is kept. Reload it, review the changes, then discard it if it is still not needed.',
  ],
  'ITEM_CHANGED_RELOAD': [
    'غيّر مستخدم آخر هذا الصنف أثناء تعديلك، فلم يُحفظ ما كتبته حتى لا يطمس تعديله. حدّث شاشة الأصناف، راجع القيم الجديدة، ثم أعد إدخال تعديلك واحفظه.',
    'Someone else changed this item while you were editing it, so your change was not saved over theirs. Refresh the items screen, review the new values, then enter your change again and save.',
  ],
  'STOCKVOUCHER_LOT_REQUIRED': [
    'هذا الصنف يخضع للتتبع بالتشغيلات، ولا يجوز إضافة رصيد منه بسند دون تحديد التشغيلة. استلمه من شاشة التشغيلات، أو اختر في هذا السطر تشغيلة موجودة ثم احفظ السند.',
    'This item is lot-controlled, so stock cannot be added to it on a voucher without naming a lot. Receive it from the lots screen, or choose an existing lot on this line and save the voucher again.',
  ],
  'LOT_REQUEST_KEY_INVALID': [
    'رمز الطلب المرسل غير صالح، فلم يُسجَّل الاستلام. أعد فتح الشاشة ثم أعد المحاولة، وإن تكرر ذلك فأبلغ الدعم الفني.',
    'The request code sent is not valid, so the receipt was not recorded. Reopen the screen and try again, and contact support if it happens again.',
  ],
  'BARCODE_TAKEN_ITEM': [
    'الباركود {barcode} مستخدم في الصنف {code}. اكتب باركودًا مختلفًا أو أزله من الصنف الآخر أولًا. لم يُحفظ شيء.',
    'The barcode {barcode} is already used by the item {code}. Enter a different barcode or remove it from the other item first. Nothing was saved.',
  ],
  'BARCODE_DUPLICATE_ON_SCAN': [
    'الباركود {barcode} مسجل على أكثر من صنف أو وحدة، فلا يمكن تحديد الصنف المقصود. افتح شاشة الأصناف وغيّر الباركود المكرر حتى يصبح لكل صنف ولكل وحدة باركود مختلف، ثم أعد المسح. لم يتغير شيء.',
    'The barcode {barcode} is on more than one item or unit, so the intended item cannot be told. Open the items screen and change the repeated barcode so each item and unit has its own. Then scan again. Nothing was changed.',
  ],
  'BARCODE_TAKEN_UNIT': [
    'الباركود {barcode} مستخدم في الوحدة {unit} من الصنف {code}. اكتب باركودًا مختلفًا أو أزله من تلك الوحدة أولًا. لم يُحفظ شيء.',
    'The barcode {barcode} is already used by the unit {unit} of the item {code}. Enter a different barcode or remove it from that unit first. Nothing was saved.',
  ],
  'BARCODE_REPEATED_ON_ITEM': [
    'الباركود {barcode} مكرر داخل الصنف نفسه. اترك الباركود في وحدة واحدة فقط. لم يُحفظ شيء.',
    'The barcode {barcode} appears twice on the same item. Keep it on one unit only. Nothing was saved.',
  ],
  'ITEM_CODE_TAKEN': [
    'رمز الصنف {code} مستخدم بالفعل. اكتب رمزًا مختلفًا ثم احفظ. لم يُحفظ شيء.',
    'The item code {code} is already used. Enter a different code and save. Nothing was saved.',
  ],
  'STOCK_DOC_ITEM_NOT_TRACKED': [
    'السطر {line}: الصنف {code} غير مخزني فلا تدخل حركته في مستند مخزني. اختر صنفًا مخزنيًا. لم يُحفظ شيء.',
    'Line {line}: the item {code} is not stock-tracked and cannot appear in a stock document. Choose a stock-tracked item. Nothing was saved.',
  ],
  'LOCATION_CODE_TAKEN': [
    'رمز الموقع {code} مستخدم في هذا المخزن. اكتب رمزًا مختلفًا ثم احفظ. لم يُحفظ شيء.',
    'The location code {code} is already used in this warehouse. Enter a different code and save. Nothing was saved.',
  ],
  'BACKUP_CODE_REPEATED': [
    'الرمز {code} ظهر أكثر من مرة في النسخة الاحتياطية. أنشئ النسخة من جديد ثم أعد المحاولة. لم يُستعد شيء.',
    'The code {code} appears more than once in the backup. Create the backup again, then retry. Nothing was restored.',
  ],
  'CUSTOMER_CODE_TAKEN': [
    'رمز العميل {code} مستخدم لعميل آخر. اكتب رمزًا مختلفًا ثم احفظ. لم يُحفظ شيء.',
    'The customer code {code} is already used by another customer. Enter a different code and save. Nothing was saved.',
  ],
  'CUSTOMER_CODE_RETIRED': [
    'الرمز {code} كان لعميل محذوف ويبقى محجوزًا لسجلاته. اكتب رمزًا جديدًا ثم احفظ. لم يُحفظ شيء.',
    'The code {code} belonged to a deleted customer and stays reserved for its records. Enter a new code and save. Nothing was saved.',
  ],
  'SUPPLIER_CODE_RETIRED': [
    'الرمز {code} كان لمورد محذوف ويبقى محجوزًا لسجلاته. اكتب رمزًا جديدًا ثم احفظ. لم يُحفظ شيء.',
    'The code {code} belonged to a deleted supplier and stays reserved for its records. Enter a new code and save. Nothing was saved.',
  ],
  'SUPPLIER_CODE_TAKEN': [
    'رمز المورد {code} مستخدم لمورد آخر. اكتب رمزًا مختلفًا ثم احفظ. لم يُحفظ شيء.',
    'The supplier code {code} is already used by another supplier. Enter a different code and save. Nothing was saved.',
  ],
  'PURCHASE_ITEM_NOT_TRACKED': [
    'الصنف {code} غير مخزني فلا يُشترى بفاتورة شراء. سجّله بقيد يومية بدلًا من ذلك. لم يُحفظ شيء.',
    'The item {code} is not stock-tracked and cannot be bought on a purchase invoice. Record it with a journal entry instead. Nothing was saved.',
  ],
  'PURCHASE_ORDER_SUPPLIER_INACTIVE': [
    'المورد {code} متوقف. فعّله من شاشة الموردين أو اختر موردًا آخر. لم يُحفظ شيء.',
    'The supplier {code} is inactive. Activate it in the Suppliers screen or choose another supplier. Nothing was saved.',
  ],
  'PURCHASE_ORDER_ITEM_INACTIVE': [
    'السطر {line}: الصنف {code} متوقف. فعّله من شاشة الأصناف أو احذف السطر. لم يُحفظ شيء.',
    'Line {line}: the item {code} is inactive. Activate it in the Items screen or remove the line. Nothing was saved.',
  ],
  'PRICE_LIST_CODE_TAKEN': [
    'رمز قائمة الأسعار {code} مستخدم بالفعل. اكتب رمزًا مختلفًا ثم احفظ. لم يُحفظ شيء.',
    'The price list code {code} is already used. Enter a different code and save. Nothing was saved.',
  ],
  'PRICE_LIST_INACTIVE': [
    'قائمة الأسعار {code} متوقفة. اطلب من المسؤول تفعيلها أو استخدم قائمة أسعار سارية أخرى. لم يُحفظ شيء.',
    'The price list {code} is inactive. Ask an administrator to activate it or use another price list that is in force. Nothing was saved.',
  ],
  'PRICE_LIST_EXPIRED': [
    'قائمة الأسعار {code} انتهت مدتها. اطلب من المسؤول تمديد تاريخ انتهائها أو استخدم قائمة سارية. لم يُحفظ شيء.',
    'The price list {code} has expired. Ask an administrator to extend its end date or use a list that is in force. Nothing was saved.',
  ],
  'SALES_LOT_NO_WAREHOUSE': [
    'الصنف {code} يخضع للدفعات ولا يوجد مخزن للفرع يُصرف منه. أضف مخزنًا للفرع ثم رحّل الفاتورة. بيانات الفاتورة محفوظة.',
    'The item {code} is lot-controlled and the branch has no warehouse to issue it from. Add a warehouse to the branch, then post the invoice. The invoice data is kept.',
  ],
  'SALES_LOCATION_LINE_REFUSED': [
    'تعذّر صرف الكمية المطلوبة من الموقع {location} في السطر {line} (الصنف {code}). غيّر الكمية أو اختر موقعًا آخر ثم رحّل. بيانات الفاتورة محفوظة.',
    'The requested quantity could not be issued from the location {location} on line {line} (item {code}). Change the quantity or choose another location, then post. The invoice data is kept.',
  ],
  'SALES_ORDER_CUSTOMER_INACTIVE': [
    'العميل {code} متوقف. فعّله من شاشة العملاء أو اختر عميلًا آخر. لم يُحفظ شيء.',
    'The customer {code} is inactive. Activate it in the Customers screen or choose another customer. Nothing was saved.',
  ],
  'SALES_ORDER_ITEM_INACTIVE': [
    'السطر {line}: الصنف {code} متوقف. فعّله من شاشة الأصناف أو احذف السطر. لم يُحفظ شيء.',
    'Line {line}: the item {code} is inactive. Activate it in the Items screen or remove the line. Nothing was saved.',
  ],
  'VOUCHER_NOT_AN_INVOICE': [
    'المستند {number} مستند مرتجع وليس فاتورة، ولا يُحصَّل أو يُسدَّد بسند. اختر الفاتورة الأصلية التي يخصها المرتجع. لم يُحفظ شيء.',
    'The document {number} is a return and not an invoice, so a voucher cannot collect or pay it. Choose the original invoice that the return belongs to. Nothing was saved.',
  ],
  'RETURN_CANCEL_NOT_DRAFT': [
    'لا يُلغى إلا المرتجع في حالة مسودة، وهذا المرتجع رُحِّل أو أُلغي بالفعل. حدّث الشاشة لترى حالته، وإن كان مرحّلًا فاعكسه بدل إلغائه. لم يتغير شيء.',
    'Only a draft return can be cancelled, and this one was already posted or cancelled. Reload the screen to see its state, and reverse it instead if it is posted. Nothing changed.',
  ],
};
