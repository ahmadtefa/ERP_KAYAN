/// The names of the roles the server seeds, keyed by their code.
///
/// The sidebar shows a person's role in words, never its code: `ADMIN` under a
/// name reads as an account handle, and it was the one place an Arabic screen
/// showed English. A role with no name here is left out rather than shown as
/// its code, so a custom role never leaks a database key onto the screen.
library;

const Map<String, (String ar, String en)> roleNames = {
  'ADMIN': ('مدير النظام', 'System administrator'),
  'GENERAL_MANAGER': ('مدير عام', 'General manager'),
  'FINANCE_MANAGER': ('مدير مالي', 'Finance manager'),
  'ACCOUNTANT': ('محاسب', 'Accountant'),
  'HR_MANAGER': ('مدير الموارد البشرية', 'HR manager'),
  'SALES_MANAGER': ('مدير مبيعات', 'Sales manager'),
  'SALES_CLERK': ('موظف مبيعات', 'Sales clerk'),
  'PURCHASING_MANAGER': ('مدير مشتريات', 'Purchasing manager'),
  'PURCHASING_CLERK': ('موظف مشتريات', 'Purchasing clerk'),
  'WAREHOUSE_MANAGER': ('مدير مخازن', 'Warehouse manager'),
  'STOREKEEPER': ('أمين مخزن', 'Storekeeper'),
  'POS_DEVICE': ('جهاز نقطة بيع', 'Point-of-sale device'),
  'STOCK_AUDITOR': ('مسؤول جرد', 'Stock auditor'),
  'TREASURER': ('أمين خزينة', 'Treasurer'),
  'BANK_OFFICER': ('مسؤول بنوك', 'Bank officer'),
  'COLLECTION_OFFICER': ('مسؤول تحصيل', 'Collection officer'),
  'INTERNAL_AUDITOR': ('مراجع داخلي', 'Internal auditor'),
  'REPORT_USER': ('مسؤول تقارير', 'Report user'),
  'READ_ONLY': ('مستخدم للقراءة فقط', 'Read-only user'),
};

/// The name of a role code, or an empty string when this build has no name for
/// it. Never the code itself.
String roleNameFor(String code, {required bool arabic}) {
  final entry = roleNames[code.toUpperCase()];
  if (entry == null) return '';
  return arabic ? entry.$1 : entry.$2;
}
