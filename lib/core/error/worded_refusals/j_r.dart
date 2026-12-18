/// Reviewed refusal sentences, codes starting with j–r.
library;

const Map<String, List<String>> wordedRefusalsJtoR = {
  'PERMISSIONS_CAN_ACTIVATE_E005': [
    'تعذّر التعرف على تسجيل دخولك، فلم تُنفّذ العملية. سجّل الدخول مرة أخرى ثم أعد المحاولة.',
    'Your sign-in could not be recognized, so the operation did not run. Sign in again, then try again.',
  ],
  'NORMALIZE_PICTURE_X_E011': [
    'تعذّر فتح الصورة؛ قد يكون الملف تالفًا. اختر ملف PNG أو JPEG أو WebP سليمًا ثم أعد المحاولة.',
    'The image could not be opened; the file may be damaged. Choose a valid PNG, JPEG or WebP file and try again.',
  ],
  'NORMALIZE_PICTURE_X_E013': [
    'تعذّر ضغط الصورة. اختر صورة صالحة وحاول مرة أخرى.',
    'The image could not be compressed. Choose a valid image and try again.',
  ],
  'NORMALIZE_PICTURE_X_E014': [
    'بقيت الصورة أكبر من الحجم المسموح حتى بعد الضغط. اختر صورة أصغر ثم أعد المحاولة.',
    'The image is still larger than the allowed size after compression. Choose a smaller image and try again.',
  ],
  'OPENING_BALANCES_REVERSE_E034': [
    'لا يمكن عكس رصيد افتتاحي إلا بعد ترحيله. رحّل الرصيد أولًا إن كنت تريد عكسه.',
    'Only a posted opening balance can be reversed. Post the balance first if you need to reverse it.',
  ],
  'RESTORE_AUTHORITY_X_E093': [
    'تغيّرت صلاحية الاستعادة أثناء الانتظار. اطلب من مدير النظام إعادة منح الصلاحية، ثم أعد المحاولة. لم تتغير أي بيانات.',
    'The restore permission changed while waiting. Ask the system administrator to grant the permission again, then try again. No data was changed.',
  ],
  'RATE_LIMITED': [
    'أُرسلت طلبات كثيرة في وقت قصير فأوقف الخادم الطلبات مؤقتًا لحماية النظام. انتظر دقيقة ثم أعد المحاولة، وإذا تكرر ذلك فأبلغ المسؤول ليرفع حد الطلبات.',
    'Too many requests were sent in a short time, so the server paused them to protect the system. Wait a minute and try again, and if it keeps happening tell the administrator so the request limit can be raised.',
  ],
  'PURCHASE_REVERSE_LOT_CHANGED': [
    'تغيّرت دفعة المخزون أثناء عكس الفاتورة، فلم يكتمل العكس. أعد المحاولة بعد لحظات، وإن تكرر ذلك فتأكد أن لا أحد يعدّل نفس الدفعة. لم يتغير شيء.',
    'The stock lot changed while the invoice was being reversed, so the reversal did not finish. Try again in a moment, and if it keeps happening make sure nobody else is editing the same lot. Nothing changed.',
  ],
  'RESTORE_ARCHIVE_NOT_VERIFIED': [
    'الملف المختار لم يجتز فحص الاستعادة، فقد يكون تالفًا أو ناقصًا أو ليس نسخة كاملة من هذا البرنامج. اختر ملفًا آخر أو أنشئ نسخة جديدة. لم يتغير شيء.',
    'The chosen file did not pass the restore check, so it may be damaged, incomplete, or not a complete backup from this program. Choose another file or create a new backup. Nothing was changed.',
  ],
  'RESTORE_SCRATCH_DB_FAILED': [
    'تعذّرت تجربة الاستعادة لأن خادم قاعدة البيانات لا يستطيع إنشاء قاعدة تجريبية. امنح حساب قاعدة البيانات صلاحية إنشاء قواعد البيانات، ثم أعد المحاولة. لم يتغير شيء.',
    'The restore could not be rehearsed because the database server cannot create a scratch database. Give the database account permission to create databases, then try again. Nothing was changed.',
  ],
  'RESTORE_SAFETY_BACKUP_FAILED': [
    'أُوقفت الاستعادة قبل استبدال أي شيء لأن نسخة الأمان لم تُكتب. تأكد من وجود مساحة كافية في مجلد النسخ الاحتياطية، ثم أعد المحاولة. بياناتك الحالية كما هي.',
    'The restore was stopped before anything was replaced because the safety backup could not be written. Make sure the backup folder has enough free space, then try again. Your current data is untouched.',
  ],
  'JOURNAL_CREATE_UNBALANCED': [
    'القيد غير متوازن: إجمالي المدين {totalDebit} وإجمالي الدائن {totalCredit} والفرق {difference}. عدّل الأسطر حتى يتساوى المدين والدائن، ثم احفظ. لم يُحفظ القيد.',
    'The journal entry is not balanced: total debit is {totalDebit}, total credit is {totalCredit}, and the difference is {difference}. Adjust the lines so debit equals credit, then save. The entry was not saved.',
  ],
  'OPENING_BALANCE_UNBALANCED': [
    'الأرصدة الافتتاحية غير متوازنة: إجمالي المدين {totalDebit} وإجمالي الدائن {totalCredit} والفرق {difference}. صحّح الأرصدة، أو اختر ترحيل الفرق إلى حساب حقوق الملكية للأرصدة الافتتاحية، ثم أعد المحاولة. لم يُحفظ شيء.',
    'The opening balances are not balanced: total debit is {totalDebit}, total credit is {totalCredit}, and the difference is {difference}. Correct the balances, or choose to post the difference to the opening-balance equity account, then try again. Nothing was saved.',
  ],
  'POSTING_UNBALANCED': [
    'لم يُرحَّل المستند لأن القيد الناتج غير متوازن: إجمالي المدين {totalDebit} وإجمالي الدائن {totalCredit} والفرق {difference}. راجع الإجماليات وإعداد الحسابات، أو اطلب المساعدة من مسؤول الحسابات، ثم أعد المحاولة. لم يتغير شيء.',
    'The document was not posted because its journal entry does not balance: total debit is {totalDebit}, total credit is {totalCredit}, and the difference is {difference}. Review the totals and account setup, or ask the accountant for help, then try again. Nothing changed.',
  ],
  'LOT_NUMBER_REQUIRED': [
    'هذا الصنف يتطلب رقم دفعة ولم يُدخل رقمها. اكتب رقم الدفعة، ثم أعد المحاولة. لم يُحفظ شيء.',
    'This item requires a lot number and none was entered. Enter the lot number, then try again. Nothing was saved.',
  ],
  'LOT_PRODUCTION_DATE_REQUIRED': [
    'هذا الصنف يتطلب تاريخ إنتاج ولم يُدخل. اكتب تاريخ الإنتاج، ثم أعد المحاولة. لم يُحفظ شيء.',
    'This item requires a production date and none was entered. Enter the production date, then try again. Nothing was saved.',
  ],
  'LOT_EXPIRY_DATE_REQUIRED': [
    'هذا الصنف يتطلب تاريخ صلاحية ولم يُدخل. اكتب تاريخ الصلاحية، ثم أعد المحاولة. لم يُحفظ شيء.',
    'This item requires an expiry date and none was entered. Enter the expiry date, then try again. Nothing was saved.',
  ],
  'LOT_EXPIRY_BEFORE_PRODUCTION': [
    'تاريخ الصلاحية يسبق تاريخ الإنتاج. راجع التاريخين وصحّح الخطأ، ثم أعد المحاولة. لم يُحفظ شيء.',
    'The expiry date is before the production date. Check both dates and correct the mistake, then try again. Nothing was saved.',
  ],
  'PICTURE_BAD_TYPE': [
    'نوع ملف {subjectAr} غير مقبول. اختر ملف صورة بصيغة PNG أو JPEG أو WebP، ثم أعد الرفع. لم يتغير شيء.',
    'The {subjectEn} file type is not accepted. Choose an image file in PNG, JPEG or WebP format, then upload again. Nothing was changed.',
  ],
  'PICTURE_EMPTY': [
    'ملف {subjectAr} فارغ. اختر ملف صورة سليمًا ثم أعد الرفع. لم يتغير شيء.',
    'The {subjectEn} file is empty. Choose a valid image file, then upload again. Nothing was changed.',
  ],
  'PICTURE_TOO_BIG': [
    'حجم ملف {subjectAr} يتجاوز {maxMb} ميجابايت. اختر صورة أصغر ثم أعد الرفع. لم يتغير شيء.',
    'The {subjectEn} file is larger than {maxMb} MB. Choose a smaller image, then upload again. Nothing was changed.',
  ],
  'PICTURE_BAD_SIZE': [
    'أبعاد {subjectAr} غير مناسبة: يجب ألا تقل عن 32 × 32 بكسل، ولا تكون متحركة، ولا تتجاوز الحد المسموح. اختر صورة مناسبة ثم أعد الرفع. لم يتغير شيء.',
    'The {subjectEn} size is not suitable: it must be at least 32 × 32 pixels, not animated, and within the pixel limit. Choose a suitable image, then upload again. Nothing was changed.',
  ],
  'LANDED_LINE_NEGATIVE': [
    'قيمة أحد أسطر الفاتورة سالبة، فلا يمكن توزيع تكاليف الشحن والجمارك عليها. راجع الكميات والأسعار والخصومات في الأسطر، ثم أعد المحاولة. لم يُحفظ شيء.',
    'The value of one invoice line is negative, so the shipping and customs costs cannot be spread over the lines. Check the quantities, prices and discounts on the lines, then try again. Nothing was saved.',
  ],
  'LANDED_COST_NEGATIVE': [
    'تكاليف الشحن والجمارك لا يمكن أن تكون سالبة. اكتب مبلغًا من صفر فأكثر، ثم أعد المحاولة. لم يُحفظ شيء.',
    'Shipping and customs costs cannot be negative. Enter an amount of zero or more, then try again. Nothing was saved.',
  ],
  'LANDED_NO_LINES': [
    'لا يمكن توزيع تكاليف الشحن والجمارك لأن الفاتورة بلا أسطر. أضف سطرًا واحدًا على الأقل، أو اجعل التكاليف صفرًا، ثم أعد المحاولة. لم يُحفظ شيء.',
    'Shipping and customs costs cannot be spread because the invoice has no lines. Add at least one line, or set the costs to zero, then try again. Nothing was saved.',
  ],
  'LANDED_NO_LINE_VALUE': [
    'لا يمكن توزيع تكاليف الشحن والجمارك لأن قيمة أسطر الفاتورة صفر. أدخل أسعارًا وكميات للأسطر، أو اجعل التكاليف صفرًا، ثم أعد المحاولة. لم يُحفظ شيء.',
    'Shipping and customs costs cannot be spread because the invoice lines have a total value of zero. Enter prices and quantities on the lines, or set the costs to zero, then try again. Nothing was saved.',
  ],
  'LANDED_ALLOCATION_FAILED': [
    'تعذّر توزيع تكاليف الشحن والجمارك على أسطر الفاتورة. راجع مبلغ التكاليف وأسطر الفاتورة، ثم أعد المحاولة. لم يُحفظ شيء.',
    'The shipping and customs costs could not be spread over the invoice lines. Check the cost amount and the invoice lines, then try again. Nothing was saved.',
  ],
  'LOGIN_COMPANY_CODE_REQUIRED': [
    'لم يتم تسجيل الدخول لأن البرنامج يضم أكثر من شركة ولم يُكتب كود الشركة. اكتب كود شركتك في خانة كود الشركة ثم أعد المحاولة.',
    'You were not signed in because the program holds more than one company and no company code was typed. Type your company code in the Company code field and try again.',
  ],
  'LOAN_FIRST_MONTH_BEFORE_LOAN': [
    'شهر أول خصم يسبق شهر السلفة، ولا يمكن البدء بخصم سلفة قبل صرفها. اختر شهر أول خصم مساويًا لشهر السلفة أو لاحقًا له ثم أعد المحاولة. لم يُحفظ شيء.',
    'The first deduction month is before the month of the loan, and a loan cannot be deducted before it is paid out. Choose a first deduction month equal to or after the loan month and try again. Nothing was saved.',
  ],
  'PAYROLL_MONTH_FUTURE': [
    'لا يمكن فتح مسير رواتب لشهر لم يبدأ بعد. اختر الشهر الحالي أو شهرًا سابقًا ثم أعد المحاولة. لم يُحفظ شيء.',
    'A payroll run cannot be opened for a month that has not started yet. Choose the current month or an earlier month and try again. Nothing was saved.',
  ],
  'PAYROLL_ACCOUNT_REQUIRED': [
    'لم تُختر كل حسابات الرواتب. اختر حسابًا لكل بند من البنود السبعة ثم احفظ. لم يُحفظ شيء.',
    'A payroll account has not been chosen. Choose an account for each of the seven items and save again. Nothing was saved.',
  ],
  'PAYROLL_ACCOUNT_INVALID': [
    'الحساب المختار لا يصلح لهذا البند، فهو إما متوقف أو غير قابل للترحيل أو من نوع مختلف. اختر حسابًا نشطًا من النوع المناسب ثم احفظ. لم يُحفظ شيء.',
    'The chosen account does not suit this item. It is inactive, not postable or of a different type. Choose an active account of the right type and save again. Nothing was saved.',
  ],
  'PAYROLL_ACCOUNTS_MISSING': [
    'لم تُحدَّد حسابات الرواتب بعد، فلا يمكن الترحيل. افتح إعدادات الرواتب واختر الحسابات ثم أعد المحاولة. لم يُرحَّل شيء.',
    'The payroll accounts have not been chosen yet, so nothing can be posted. Open the payroll settings, choose the accounts and try again. Nothing was posted.',
  ],
  'PAYROLL_BRANCH_MISSING': [
    'لا يوجد فرع تُرحَّل إليه قيود الرواتب. أضف فرعًا للشركة ثم أعد المحاولة. لم يُرحَّل شيء.',
    'There is no branch to post the payroll entries to. Add a branch to the company and try again. Nothing was posted.',
  ],
  'PAYROLL_RUN_NOT_FOUND': [
    'لم يُعثر على مسيّر الرواتب هذا. حدّث قائمة المسيّرات واخترها من جديد. لم يتغير شيء.',
    'This payroll run could not be found. Refresh the list of runs and choose it again. Nothing changed.',
  ],
  'PAYROLL_MONTH_EXISTS': [
    'يوجد مسيّر رواتب لهذا الشهر بالفعل ({month}). افتح المسيّر الموجود بدل إنشاء آخر. لم يُنشأ شيء.',
    'A payroll run already exists for this month ({month}). Open the existing run instead of creating another one. Nothing was created.',
  ],
  'PAYROLL_RUN_LOCKED': [
    'لا يمكن إعادة احتساب المسيّر بعد اعتماده. إن كان فيه خطأ فارحّله ثم اعكس الترحيل ليعود للاحتساب. لم يتغير شيء.',
    'A run cannot be recalculated after it has been approved. If it contains a mistake, post it and then reverse the posting to bring it back to calculation. Nothing changed.',
  ],
  'PAYROLL_SETTINGS_UNVERIFIED': [
    'مقادير التأمينات والضريبة لهذا الشهر ({month}) غير مكتوبة أو لم تُعتمد. اكتبها في إعدادات الرواتب واعتمدها ثم أعد المحاولة. لم يُنشأ مسيّر.',
    'The insurance and tax figures for this month ({month}) are missing or not confirmed. Enter them in the payroll settings, confirm them and try again. No run was created.',
  ],
  'PAYROLL_NO_EMPLOYEES': [
    'لا يوجد موظفون على رأس العمل في هذا الشهر ({month}). تأكد من تواريخ التعيين والمغادرة ثم أعد المحاولة. لم يُنشأ مسيّر.',
    'No employees were employed in this month ({month}). Check the hiring and leaving dates and try again. No run was created.',
  ],
  'PAYROLL_SALARY_MISSING': [
    'لبعض الموظفين ({employees}) لا يوجد مرتب مسجَّل لهذا الشهر ({month}). سجّل المرتب لكل منهم ثم أعد المحاولة. لم يُنشأ مسيّر.',
    'Some employees ({employees}) have no salary set for this month ({month}). Set a salary for each of them and try again. No run was created.',
  ],
  'PAYROLL_ATTENDANCE_MISSING': [
    'لم يُدخَل الحضور الشهري لبعض الموظفين ({employees}) عن شهر {month}. أدخل الحضور لكل موظف، ولو بصفر غياب، ثم أعد المحاولة. لم يُنشأ مسيّر.',
    'Monthly attendance has not been entered for some employees ({employees}) for {month}. Enter attendance for every employee, even with zero absence, and try again. No run was created.',
  ],
  'PAYROLL_RUN_STATE': [
    'لا يمكن تنفيذ هذه الخطوة على المسيّر في وضعه الحالي. افتح المسيّر واتبع الخطوة التالية المتاحة فيه، ثم أعد المحاولة. لم يتغير شيء.',
    'This step cannot be done while the run is in its current state. Open the run, follow the next step it allows, then try again. Nothing changed.',
  ],
  'PAYROLL_APPROVER_IS_PREPARER': [
    'لا يجوز لمن أعدّ المسيّر أن يعتمده بنفسه. اطلب من شخص آخر لديه صلاحية الاعتماد أن يعتمده. لم يتغير شيء.',
    'The person who prepared the run cannot approve it. Ask someone else who has approval permission to approve it. Nothing changed.',
  ],
  'PAYROLL_LOAN_CHANGED': [
    'تغيّر رصيد سلفة منذ احتساب المسيّر. أعد احتساب المسيّر ثم اعتمده وارحّله. لم يُرحَّل شيء.',
    'A loan balance changed since the run was calculated. Recalculate the run, then approve and post it again. Nothing was posted.',
  ],
  'PAYROLL_RUN_PAID': [
    'المسيّر مدفوع ولا يمكن عكسه مباشرة. اعكس قيد الدفع أولًا ثم أعد المحاولة. لم يتغير شيء.',
    'The run has been paid and cannot be reversed directly. Reverse the payment entry first, then try again. Nothing changed.',
  ],
  'PAYROLL_FUNDING_REQUIRED': [
    'لم يُختر حساب الصندوق أو البنك الذي سيُدفع منه. اختر الحساب ثم أعد المحاولة. لم يُسجَّل شيء.',
    'The cash or bank account to pay from has not been chosen. Choose the account and try again. Nothing was recorded.',
  ],
  'PAYROLL_FUNDING_INVALID': [
    'حساب الدفع المختار لا يصلح، فيجب أن يكون حساب أصول نشطًا وقابلًا للترحيل (حساب صندوق أو بنك عادةً). اختر حسابًا مناسبًا ثم أعد المحاولة. لم يُسجَّل شيء.',
    'The chosen paying account cannot be used. It must be an active, postable asset account (usually a cash or bank account). Choose a suitable account and try again. Nothing was recorded.',
  ],
  'PAYROLL_LOAN_INSTALMENTS': [
    'عدد أقساط السلفة غير صحيح. اكتب رقمًا صحيحًا من 1 إلى 120 ثم أعد المحاولة. لم تُسجَّل السلفة.',
    'The number of loan instalments is not valid. Enter a whole number from 1 to 120 and try again. The loan was not recorded.',
  ],
  'PAYROLL_NOT_EMPLOYED': [
    'لم يكن الموظف على رأس العمل في هذا الشهر. راجع تاريخ التعيين أو المغادرة ثم أعد المحاولة. لم يُحسب شيء.',
    'The employee was not employed in this month. Check the hiring or leaving date and try again. Nothing was calculated.',
  ],
  'PAYROLL_REVERSE_PAID_NEEDS_PAY_PERMISSION': [
    'هذا المسيّر مدفوع، وعكسه يعكس دفع الرواتب أيضًا ويُرجع المبلغ إلى الخزينة، وهذا يحتاج صلاحية «ربط الدفع بمسيرات الرواتب». اطلبها من المدير أو اطلب منه عكس المسيّر. لم يتغير شيء.',
    'This run is paid. Reversing it also reverses the salary payment and puts the money back, which needs the permission to link payment to payroll runs. Ask an administrator for it, or ask them to reverse the run. Nothing changed.',
  ],
  'PAYROLL_NEGATIVE_GROSS': [
    'الغياب والجزاءات أكبر من مستحقات الموظف ({employee}) هذا الشهر. راجع أيام الغياب والجزاءات المُدخلة ثم أعد المحاولة. لم يُنشأ مسيّر.',
    'Absence and penalties are more than employee {employee} earns this month. Check the absence days and penalties entered and try again. No run was created.',
  ],
  'PAYROLL_NEGATIVE_NET': [
    'الاستقطاعات أكبر من صافي ما يستحقه الموظف ({employee}) هذا الشهر. راجع الاستقطاعات وقسط السلفة ثم أعد المحاولة. لم يُنشأ مسيّر.',
    'Deductions are more than employee {employee} is owed this month. Check the deductions and the loan instalment and try again. No run was created.',
  ],
  'PAYROLL_PAYSLIP_NOT_FOUND': [
    'هذا الموظف ليس ضمن مسيّر الرواتب المفتوح، فلا توجد له قسيمة. افتح مسيّرًا يضم الموظف ثم أعد المحاولة. لم يتغير شيء.',
    'This employee is not part of the payroll run, so there is no payslip. Open a run that includes the employee and try again. Nothing changed.',
  ],
  'RETURNS_TAKE_BACK_FROM_RECEIPT_E177': [
    'تغيّرت الدفعة أثناء الترحيل. أعد المحاولة.',
    'The lot changed while posting. Try again.',
  ],
  'RETURNS_UNDO_RETURN_MOVEMENTS_E178': [
    'تغيّرت الدفعة أثناء العكس. أعد المحاولة.',
    'The lot changed during the reversal. Try again.',
  ],
  'RETURNS_POST_SALES_RETURN_E179': [
    'دفعة الفاتورة الأصلية لم تعد موجودة. اختر الدفعة التي سيُرجَع منها، ثم أعد المحاولة.',
    'The lot of the original invoice no longer exists. Choose the lot the return is taken from, then try again.',
  ],
  'QUOTATION_BACKGROUND_MEDIA_DESTROY_E182': [
    'يجب أن يكون حجم الملف بين 1 بايت و4 ميجابايت. اختر ملفًا صالحًا بحجم أصغر.',
    'The file must be between 1 byte and 4 megabytes. Choose a valid, smaller file.',
  ],
  'QUOTATION_BACKGROUND_MEDIA_DESTROY_E183': [
    'نوع الملف غير مدعوم. اختر ملف PDF أو صورة PNG أو JPG.',
    'The file type is not supported. Choose a PDF file or a PNG or JPG image.',
  ],
  'QUOTATION_BACKGROUND_MEDIA_DESTROY_E184': [
    'تعذّرت قراءة ملف PDF؛ فقد يكون مشفرًا أو تالفًا. استخدم ملف PDF سليمًا.',
    'The PDF file could not be read; it may be encrypted or damaged. Use a valid PDF file.',
  ],
  'QUOTATION_BACKGROUND_MEDIA_DESTROY_E185': [
    'ملف PDF لا يحتوي أي صفحات. اختر ملف PDF يحتوي صفحات.',
    'The PDF file contains no pages. Choose a PDF that has pages.',
  ],
  'QUOTATION_BACKGROUND_MEDIA_DESTROY_E187': [
    'تعذّر عرض صفحة PDF. جرّب حفظها مرة أخرى من البرنامج الأصلي، أو استخدم صورة.',
    'The PDF page could not be displayed. Try saving it again from the original program, or use an image.',
  ],
  'QUOTATION_BACKGROUND_MEDIA_DESTROY_E188': [
    'تعذّرت قراءة الصورة. استخدم ملف PNG أو JPG سليمًا.',
    'The image could not be read. Use a valid PNG or JPG file.',
  ],
  'QUOTATION_BACKGROUND_MEDIA_DESTROY_E189': [
    'الصورة صغيرة جدًا لتكون خلفية. استخدم صورة بعرض 200 بكسل على الأقل.',
    'The image is too small to be a background. Use an image at least 200 pixels wide.',
  ],
  'QUOTATIONS_COLUMN_DATA_E192': [
    'يوجد عمود بلا اسم. أعطِ كل عمود اسمًا قبل الحفظ.',
    'A column has no name. Name every column before saving.',
  ],
  'QUOTATIONS_COLUMN_DATA_E194': [
    'اسم أحد الأعمدة يحتوي محرفًا غير صالح. احذف ذلك المحرف من الاسم.',
    'A column name contains an invalid character. Remove that character from the name.',
  ],
  'QUOTATIONS_COLUMN_DATA_E196': [
    'أبقِ عمودًا واحدًا ظاهرًا على الأقل. أظهر عمودًا واحدًا على الأقل.',
    'Keep at least one column visible. Show at least one column.',
  ],
  'PERMISSIONS_CAN_ACTIVATE_E006': [
    'ليس لديك الصلاحية المطلوبة لتنفيذ هذا الإجراء. اطلب من مدير النظام منحها لدورك من شاشة الأدوار والصلاحيات. لم يتغير شيء.',
    'You do not have the required permission for this action. Ask the system administrator to grant it to your role from the Roles and Permissions screen. Nothing changed.',
  ],
  'OPENING_BALANCES_CREATE_E031': [
    'الرصيد الافتتاحي يحتاج عددًا من الأسطر بين {minimum} و5,000 سطر. عدّل عدد الأسطر ليقع ضمن هذا الحد، ثم أعد المحاولة.',
    'An opening balance needs between {minimum} and 5,000 lines. Adjust the number of lines to fall within this range, then try again.',
  ],
  'OPENING_BALANCES_POST_E033': [
    'يوجد لهذا الفرع رصيد افتتاحي مسجل بالفعل ({documentNumber} بتاريخ {date}). إن لزم، احذف الرصيد الحالي أو اعكسه قبل ترحيل رصيد جديد، حتى لا تتضاعف بداية الدفاتر.',
    'This branch already has a posted opening balance ({documentNumber}, dated {date}). If needed, delete or reverse the existing balance before posting a new one, so the start of the books is not doubled.',
  ],
  'OPENING_BALANCES_PREPARE_LINES_E035': [
    'السطر {line}: صنف المخزون يحتاج كمية أكبر من صفر. أدخل كمية صحيحة أو احذف السطر، ثم أعد المحاولة.',
    'Line {line}: a stock item needs a quantity greater than zero. Enter a valid quantity or remove the line, then try again.',
  ],
  'QUOTATION_BACKGROUND_MEDIA_DESTROY_E186': [
    'الملف يحتوي {count} صفحة، والصفحة {pageNumber} غير موجودة. اختر صفحة ضمن صفحات الملف.',
    'The file has {count} pages, and page {pageNumber} does not exist. Choose a page within the file\'s pages.',
  ],
  'QUOTATIONS_COLUMN_DATA_E193': [
    'اسم أحد الأعمدة أطول من {max} حرفًا. اختصره ليصبح عنوانًا.',
    'A column name is longer than {max} characters. Shorten it to a heading.',
  ],
  'QUOTATIONS_COLUMN_DATA_E195': [
    'العمود {key} مكرر؛ فالعمود، سواء كان مدمجًا أو مخصصًا، يظهر مرة واحدة فقط. احذف التكرار.',
    'The column {key} is listed twice; a column, whether built-in or custom, may appear only once. Remove the duplicate.',
  ],
  'MAINTENANCE_WAIT_FOR_BUSINESS_REQUESTS_E022': [
    'لم تنتهِ الطلبات السابقة قبل الموعد النهائي للاستعادة، فتوقفت الاستعادة. راجع حالة الاستعادة، ثم أعد المحاولة. لم تتغير قاعدة البيانات.',
    'The previous requests did not finish before the restore deadline, so the restore stopped. Check the restore status, then try again. The database was not changed.',
  ],
  'MAINTENANCE_INTERCEPT_E023': [
    'قاعدة البيانات في وضع الصيانة، والقراءة والكتابة متوقفتان الآن. راجع حالة الاستعادة قبل إعادة المحاولة.',
    'The database is in maintenance mode, and reads and writes are blocked. Check the restore status before trying again.',
  ],
  'RESTORE_LOCK_X_E094': [
    'تعذّر قفل الاستعادة لأن عنوان قاعدة البيانات غير مضبوط. اضبط عنوان قاعدة البيانات، ثم أعد تشغيل الخادم.',
    'The restore cannot be locked because the database address is not set. Set the database address, then restart the server.',
  ],
  'RESTORE_LOCK_X_E095': [
    'هناك استعادة سابقة توقفت وتحتاج استردادًا أولًا. نفّذ خيار الاسترداد، ثم أعد المحاولة.',
    'A previous restore was interrupted and needs recovery first. Run the recovery option, then try again.',
  ],
  'RESTORE_LOCK_X_E096': [
    'تعذّر قفل قاعدة البيانات بأمان للاستعادة أو الاسترداد. انتظر قليلًا ثم أعد المحاولة، وتواصل مع الدعم إن استمرت المشكلة. لم تتغير أي بيانات.',
    'The database could not be safely locked for the restore or recovery. Wait a moment and try again, and contact support if the problem continues. No data was changed.',
  ],
  'RESTORE_STATE_START_E097': [
    'هناك استعادة أخرى تحتاج استردادًا أولًا. أكمل ذلك الاسترداد، ثم أعد المحاولة.',
    'A different restore needs recovery first. Complete that recovery, then try again.',
  ],
  'RESTORE_STATE_FINISH_E098': [
    'مالك الاستعادة المسجَّل لا يطابق. تواصل مع الدعم قبل إعادة المحاولة. لم تتغير أي بيانات.',
    'The recorded restore owner does not match. Contact support before trying again. No data was changed.',
  ],
  'PDF_RENDER_E114': [
    'هذا الخادم لا يحتوي متصفحًا، فلا يستطيع إنشاء ملف PDF بنفسه. استخدم زر الطباعة واختر "حفظ بتنسيق PDF"؛ فالنتيجة هي الملف نفسه.',
    'This server has no browser, so it cannot create a PDF by itself. Use the print button and choose "Save as PDF"; the result is the same file.',
  ],
  'PDF_RENDER_E115': [
    'تعذّر تحويل التقرير إلى ملف PDF على هذا الجهاز. استخدم زر الطباعة واختر "حفظ بتنسيق PDF".',
    'The report could not be turned into a PDF on this machine. Use the print button and choose "Save as PDF".',
  ],
  'RETENTION_RELEASE_TOO_HIGH': [
    'مبلغ الصرف أكبر من المحتجز المتبقي ({held}). اكتب مبلغًا أقل من المحتجز أو يساويه ثم أعد الحفظ. لم يُحفظ شيء.',
    'The release amount is above the retention still held ({held}). Enter an amount not more than the retention held, then save again. Nothing was saved.',
  ],
};
