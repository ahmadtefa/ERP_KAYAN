/** Report slugs are authorized independently; export/print permissions are additional gates. */
export const REPORT_READ_PERMISSION: Readonly<Record<string, string>> = {
  'reconciliation-center': 'reports.reconciliation-center.read',
  'receivables-reconciliation': 'reports.receivables-reconciliation.read',
  'payables-reconciliation': 'reports.payables-reconciliation.read',
  'trial-balance': 'reports.trial-balance.read',
  'profit-and-loss': 'reports.profit-and-loss.read',
  'customer-balances': 'reports.customer-balances.read',
  'supplier-balances': 'reports.supplier-balances.read',
  'general-journal': 'reports.general-journal.read',
  'general-ledger': 'reports.general-ledger.read',
  'balance-sheet': 'reports.balance-sheet.read',
  'equity-changes': 'reports.equity-changes.read',
  'cash-flow': 'reports.cash-flow.read',
  'receivables-aging': 'reports.receivables-aging.read',
  'payables-aging': 'reports.payables-aging.read',
  'item-profit': 'reports.item-profit.read',
  'customer-profit': 'reports.customer-profit.read',
  // Stagnant stock is an inventory report; it answers to the same grant the
  // other stock reports use rather than inventing a permission nobody holds.
  'stagnant-stock': 'inventory.stock.read',
  'account-ledger': 'reports.account-ledger.read',
  sales: 'reports.sales.read',
  purchases: 'reports.purchases.read',
  'vat-return': 'reports.vat-return.read',
  expenses: 'reports.expenses.read',
  income: 'reports.income.read',
  payments: 'reports.payments.read',
  cash: 'reports.cash.read',
  // One box's statement is the cash report narrowed to one account, so it
  // answers to the same grant rather than inventing a permission nobody holds.
  'cash-statement': 'reports.cash.read',
  'outstanding-invoices': 'reports.outstanding-invoices.read',
  'party-statement': 'reports.party-statement.read',
  'fixed-assets': 'accounting.fixedassets.read',
  depreciation: 'accounting.fixedassets.read',
  'cost-centers': 'accounting.costcenters.read',
  budgets: 'accounting.budgets.read',
};

export const REPORT_PERMISSION_GROUPS = {
  all: Object.values(REPORT_READ_PERMISSION),
  sales: [
    REPORT_READ_PERMISSION.sales,
    REPORT_READ_PERMISSION['customer-balances'],
    REPORT_READ_PERMISSION['receivables-aging'],
    REPORT_READ_PERMISSION['outstanding-invoices'],
  ],
  purchasing: [
    REPORT_READ_PERMISSION.purchases,
    REPORT_READ_PERMISSION['supplier-balances'],
    REPORT_READ_PERMISSION['payables-aging'],
    REPORT_READ_PERMISSION['outstanding-invoices'],
  ],
  cash: [
    REPORT_READ_PERMISSION.cash,
    REPORT_READ_PERMISSION.payments,
    REPORT_READ_PERMISSION['customer-balances'],
    REPORT_READ_PERMISSION['supplier-balances'],
    REPORT_READ_PERMISSION['receivables-aging'],
    REPORT_READ_PERMISSION['payables-aging'],
    REPORT_READ_PERMISSION['outstanding-invoices'],
  ],
} as const;
