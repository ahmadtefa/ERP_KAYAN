/// Names of the record kinds a backup counts, `[Arabic, English]`.
///
/// The server counts by internal table name; people read these as chips on the
/// backup screen, so each name is written out once here in both languages.
const Map<String, List<String>> backupRecordLabels = {
  'branch': ['الفروع', 'branches'],
  'role': ['الأدوار', 'roles'],
  'rolePermission': ['صلاحيات الأدوار', 'role permissions'],
  'user': ['المستخدمون', 'users'],
  'userPermission': ['صلاحيات المستخدمين', 'user permissions'],
  'userRole': ['أدوار المستخدمين', 'user roles'],
  'userBranch': ['فروع المستخدمين', 'user branches'],
  'userProfilePhoto': ['صور المستخدمين', 'user photos'],
  'fiscalPeriod': ['الفترات المالية', 'fiscal periods'],
  'account': ['الحسابات', 'accounts'],
  'costCenter': ['مراكز التكلفة', 'cost centres'],
  'notificationSetting': ['إعدادات الإشعارات', 'notification settings'],
  'approvalPolicy': ['سياسات الاعتماد', 'approval policies'],
  'approvalLevel': ['مستويات الاعتماد', 'approval levels'],
  'approvalDecision': ['قرارات الاعتماد', 'approval decisions'],
  'budget': ['الموازنات', 'budgets'],
  'companySetting': ['إعدادات الشركة', 'company settings'],
  'printPriceSetting': ['إعدادات أسعار الطباعة', 'print price settings'],
  'quotationTermTemplate': ['قوالب شروط العروض', 'quotation term templates'],
  'quotationColumnTemplate': ['قوالب أعمدة العروض', 'quotation column templates'],
  'priceList': ['قوائم الأسعار', 'price lists'],
  'itemCategory': ['تصنيفات الأصناف', 'item categories'],
  'customer': ['العملاء', 'customers'],
  'supplier': ['الموردون', 'suppliers'],
  'item': ['الأصناف', 'items'],
  'itemImage': ['صور الأصناف', 'item images'],
  'itemUnit': ['وحدات الأصناف', 'item units'],
  'warehouse': ['المخازن', 'warehouses'],
  'storageLocation': ['مواقع التخزين', 'storage locations'],
  'itemWarehouseSetting': ['إعدادات الأصناف في المخازن', 'item warehouse settings'],
  'itemBatch': ['الدفعات', 'lots'],
  'warehouseStockBalance': ['أرصدة المخازن', 'warehouse balances'],
  'itemCostHistory': ['سجل تكلفة الأصناف', 'item cost history'],
  'userWarehouseAccess': ['صلاحيات المخازن للمستخدمين', 'user warehouse access'],
  'stockTakeSession': ['جلسات الجرد', 'stock counts'],
  'stockTakeLine': ['بنود الجرد', 'stock count lines'],
  'notification': ['الإشعارات', 'notifications'],
  'whatsAppMessage': ['رسائل واتساب', 'WhatsApp messages'],
  'priceListItem': ['أسعار الأصناف', 'price list items'],
  'stockBalance': ['أرصدة المخزون', 'stock balances'],
  'stockMovement': ['حركات المخزون', 'stock movements'],
  'journalEntry': ['قيود اليومية', 'journal entries'],
  'journalLine': ['بنود القيود', 'journal lines'],
  'journalLineAllocation': ['توزيعات بنود القيود', 'journal line allocations'],
  'salesOrder': ['أوامر البيع', 'sales orders'],
  'salesOrderLine': ['بنود أوامر البيع', 'sales order lines'],
  'orderCreationRequest': ['طلبات إنشاء الأوامر', 'order creation requests'],
  'purchaseOrder': ['أوامر الشراء', 'purchase orders'],
  'purchaseOrderLine': ['بنود أوامر الشراء', 'purchase order lines'],
  'salesInvoice': ['فواتير المبيعات', 'sales invoices'],
  'salesInvoiceLine': ['بنود فواتير المبيعات', 'sales invoice lines'],
  'purchaseInvoice': ['فواتير المشتريات', 'purchase invoices'],
  'purchaseInvoiceLine': ['بنود فواتير المشتريات', 'purchase invoice lines'],
  'partyOffset': ['سندات مقاصة الطرفين', 'party offsets'],
  'partyOffsetLine': ['بنود مقاصة الطرفين', 'party offset lines'],
  'stockTransfer': ['تحويلات المخزون', 'stock transfers'],
  'stockTransferLine': ['بنود تحويلات المخزون', 'stock transfer lines'],
  'stockTransferAction': ['إجراءات تحويلات المخزون', 'stock transfer actions'],
  'stockDocument': ['مستندات المخزون', 'stock documents'],
  'stockDocumentLine': ['بنود مستندات المخزون', 'stock document lines'],
  'stockDocumentCreationRequest': ['طلبات إنشاء مستندات المخزون', 'stock document creation requests'],
  'quotation': ['عروض الأسعار', 'quotations'],
  'quotationTable': ['جداول عروض الأسعار', 'quotation tables'],
  'quotationLine': ['بنود عروض الأسعار', 'quotation lines'],
  'quotationEvent': ['أحداث عروض الأسعار', 'quotation events'],
  'openingBalance': ['الأرصدة الافتتاحية', 'opening balances'],
  'openingBalanceLine': ['بنود الأرصدة الافتتاحية', 'opening balance lines'],
  'cashAccount': ['حسابات النقدية', 'cash accounts'],
  'bankReconciliation': ['تسويات البنوك', 'bank reconciliations'],
  'cashVoucher': ['سندات النقدية', 'cash vouchers'],
  'cashTransfer': ['تحويلات النقدية', 'cash transfers'],
  'cashVoucherAllocation': ['توزيعات سندات النقدية', 'cash voucher allocations'],
  'fixedAsset': ['الأصول الثابتة', 'fixed assets'],
  'depreciationRun': ['عمليات الإهلاك', 'depreciation runs'],
  'assetDepreciation': ['إهلاك الأصول', 'asset depreciation'],
  'posDevice': ['أجهزة الكاشير', 'cashier devices'],
  'posSale': ['مبيعات الكاشير', 'cashier sales'],
  'posSyncBatch': ['دفعات مزامنة الكاشير', 'cashier sync batches'],
  'posReturn': ['مرتجعات الكاشير', 'cashier returns'],
  'documentSequence': ['تسلسل المستندات', 'document sequences'],
  'auditLog': ['سجل التدقيق', 'audit trail'],
  // The restore preview counts by the table's own name, so the same kinds come
  // back in snake case. Each one is named here rather than shown as a key.
  'installment_plans': ['خطط الأقساط', 'installment plans'],
  'installment_plan': ['خطط الأقساط', 'installment plans'],
  'installmentPlan': ['خطط الأقساط', 'installment plans'],
  'installments': ['الأقساط', 'installments'],
  'hr_employees': ['الموظفون', 'employees'],
  'hr_employee': ['الموظفون', 'employees'],
  'exchange_rates': ['أسعار الصرف', 'exchange rates'],
  'currencies': ['العملات', 'currencies'],
  'contracts': ['العقود', 'contracts'],
  'cheques': ['الشيكات', 'cheques'],
  'cheques_events': ['حركات الشيكات', 'cheque events'],
  'serial_units': ['الأرقام التسلسلية', 'serial units'],
  'sales_reps': ['مندوبو المبيعات', 'sales representatives'],
  'withholding_rates': ['نسب الخصم والاستقطاع', 'withholding rates'],
  'fixed_assets': ['الأصول الثابتة', 'fixed assets'],
  'orders': ['الطلبات', 'orders'],
  'quotations': ['عروض الأسعار', 'quotations'],
  'returns': ['المرتجعات', 'returns'],
  'stock_vouchers': ['أذون المخزون', 'stock vouchers'],
  'stocktakes': ['محاضر الجرد', 'stock counts'],
  'commissions': ['العمولات', 'commissions'],
  'withholding': ['الاستقطاعات', 'withholding'],
  'licence': ['الترخيص', 'licence'],
  'permissions': ['الصلاحيات', 'permissions'],
  'companies': ['الشركات', 'companies'],
  'settings': ['الإعدادات', 'settings'],
  'notifications': ['التنبيهات', 'notifications'],
  'audit_logs': ['سجل التدقيق', 'audit trail'],
  'sales_invoices': ['فواتير البيع', 'sales invoices'],
  'purchase_invoices': ['فواتير الشراء', 'purchase invoices'],
  'journal_entries': ['قيود اليومية', 'journal entries'],
  'cash_vouchers': ['سندات القبض والصرف', 'cash vouchers'],
  'item_batches': ['تشغيلات الأصناف', 'item batches'],
  'warehouses': ['المخازن', 'warehouses'],
  'items': ['الأصناف', 'items'],
  'parties': ['العملاء والموردون', 'parties'],
};

/// The names of the add-ons' own schemas, which hold their rows in a schema of
/// their own (`plugin_<id>`), so their keys are never a plain table name.
const Map<String, List<String>> _pluginNames = {
  'manufacturing': ['إضافة التصنيع', 'manufacturing add-on'],
  'agriculture': ['إضافة الزراعة', 'agriculture add-on'],
  'maintenance': ['إضافة الصيانة', 'maintenance add-on'],
};

/// What the preview says for a key this build has no name for. Never the key.
const List<String> _unnamedRecord = ['بيانات أخرى في النسخة', 'other records'];

/// The name of one counted record kind.
///
/// The backup screen counts by the model's name and the restore preview counts
/// by the table's own name, so both spellings are looked up: `installmentPlan`
/// and `installment_plans` are the same thing to the person reading it. A name
/// this build does not have is never shown as its key: an add-on is named as
/// its add-on, and anything else reads as other records rather than as Latin
/// table names on an Arabic screen.
String backupRecordLabel(String key, {required bool arabic}) {
  final raw = key.trim();
  final direct = backupRecordLabels[raw];
  if (direct != null) return arabic ? direct[0] : direct[1];

  final camel = _camelCase(raw);
  final known = backupRecordLabels[camel];
  if (known != null) return arabic ? known[0] : known[1];

  final plugin = _pluginName(raw, arabic: arabic);
  if (plugin != null) return plugin;

  return arabic ? _unnamedRecord[0] : _unnamedRecord[1];
}

/// `installment_plans` -> `installmentPlans`, `plugin_x.lands_all` -> `landsAll`.
String _camelCase(String key) {
  final table = key.contains('.') ? key.split('.').last : key;
  final parts = table.split(RegExp(r'[_-]+')).where((p) => p.isNotEmpty).toList();
  if (parts.isEmpty) return table;
  return parts.first +
      parts.skip(1).map((p) => p[0].toUpperCase() + p.substring(1)).join();
}

/// An add-on's schema (`plugin_manufacturing`) named as the add-on it is.
String? _pluginName(String key, {required bool arabic}) {
  final lower = key.toLowerCase();
  if (!lower.startsWith('plugin_') && !lower.startsWith('plugin.')) return null;
  final id = lower.split(RegExp(r'[_.]'))[1];
  final known = _pluginNames[id];
  final base = known != null ? (arabic ? known[0] : known[1]) : (arabic ? 'إضافة' : 'add-on');
  return arabic ? '$base: بيانات الإضافة' : '$base: its data';
}
