/// Reviewed sentences for document refusals that used to fall through to the
/// generic "the submitted data is not valid" dialog.
///
/// Each code here is one the server really sends with a machine-readable code,
/// but which no dictionary held, so the person saw the catch-all sentence and
/// had no idea which field or rule refused them. Each entry is
/// `[Arabic, English]`, says what is wrong, what to do next, and whether
/// anything was saved.
const Map<String, List<String>> documentRefusals = {
  'CUSTOMER_PAYMENT_TERM_EXCEEDED': [
    'لم تُرحّل الفاتورة: العميل عدّى مدة السداد المتفق عليها وعليه فواتير متأخرة، فترحيلها محتاج موافقة. اطلب من شخص عنده صلاحية الموافقة على تجاوز مدة السداد أن يوافق على الفاتورة دي، وبعدها رحّل. الفاتورة لسه مسودة ولم يتغير أي رصيد.',
    'Invoice not posted: this customer is past the agreed payment period with overdue invoices, so posting needs approval. Ask someone allowed to approve payment-period overrides to approve this invoice, then post it. The invoice is still a draft and no balance changed.',
  ],
  'CUSTOMER_CREDIT_LIMIT_EXCEEDED': [
    'لم تُرحّل الفاتورة: ترحيلها يخلي رصيد العميل فوق حد الائتمان، فمحتاجة موافقة الأول. اطلب من شخص عنده صلاحية الموافقة على تجاوز حد الائتمان أن يوافق على الفاتورة دي، وبعدها رحّل. الفاتورة لسه مسودة ولم يتغير أي رصيد.',
    'Invoice not posted: posting it would take the customer above their credit limit, so it needs approval first. Ask someone allowed to approve credit-limit overrides to approve this invoice, then post it. The invoice is still a draft and no balance changed.',
  ],
  'CASH_ACCOUNT_REQUIRED': [
    'الفاتورة معلّمة «كاش» ومحددتش خزينة أو بنك. اختار الخزينة من جانب الخانة، أو حدّد خزينة افتراضية مرة واحدة من الإعدادات. لم يُحفظ شيء.',
    'This invoice is marked as cash but names no cash box or bank. Choose one beside the tick box, or set a default cash account once in the settings. Nothing was saved.',
  ],
  'STOCK_DOC_UNIT_COST_REQUIRED': [
    'لم يُرحَّل المستند: السطر بيضيف كمية على رصيد صفري، والدفاتر ما تعرفش للصنف أي تكلفة، ومفيش سعر كتالوج. اكتب تكلفة الوحدة على السطر ثم رحّل من جديد؛ لم يتغير أي رصيد.',
    'Document not posted: this line adds quantity on a zero balance, and nothing in the books prices the item — no cost history and no catalogue price. Enter the unit cost on the line and post again; no balance changed.',
  ],
  'STOCK_DOC_REVERSE_VALUE_SHORT': [
    'مش ممكن نعكس المستند: البضاعة اللي دخلت بيه مابقيتش بقيمتها، فقيمة المخزن أقل من اللي إرجاع الحساب كما كان بيحتاجه. لم يتغير أي رصيد. راجع المحاسب، أو صحّح بصرف أو تسوية الأول وبعدها اعكس.',
    'The document cannot be reversed: the goods it brought in no longer hold their value, so the warehouse carries less than the exact reversal needs. No balance changed. Ask the accountant, or correct it with an issue or an adjustment first, then reverse.',
  ],
  'VOUCHER_SELF_APPROVAL': [
    'مش ممكن تعتمد مستند نقدية أنت اللي عملته، لأن الفصل بين المهام مفعّل. اطلب من شخص آخر عنده صلاحية الاعتماد أن يعتمده، أو أوقف الفصل بين المهام من إعدادات الشركة. المستند محفوظ كما هو.',
    'You cannot approve a cash voucher you created yourself while segregation of duties is on. Ask another person with approval permission to approve it, or turn segregation of duties off in the company settings. The document is unchanged.',
  ],
  'VOUCHER_APPROVAL_REQUIRED': [
    'مستند النقدية محتاج اعتماد قبل التنفيذ، وحسابك مش عنده صلاحية الاعتماد. اطلب من شخص عنده صلاحية اعتماد مستندات النقدية أن يعتمده، وبعدها ينفّذ. المستند محفوظ كما هو.',
    'This cash voucher needs approval before it takes effect, and your account cannot approve cash vouchers. Ask someone with that permission to approve it, then it can proceed. The document is unchanged.',
  ],
};
