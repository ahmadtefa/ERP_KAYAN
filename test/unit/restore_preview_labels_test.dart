import 'package:erp_kayan/features/data/presentation/backup_record_labels.dart';
import 'package:flutter_test/flutter_test.dart';

/// The restore preview counts by the table's own name, and every one of those
/// names has to read as Arabic: a table key on an Arabic screen tells the
/// person nothing about what is in their backup.
void main() {
  const previewKeys = [
    'installment_plans',
    'hr_employees',
    'exchange_rates',
    'currencies',
    'contracts',
    'cheques',
    'cheques_events',
    'serial_units',
    'sales_reps',
    'withholding_rates',
    'fixed_assets',
    'orders',
    'quotations',
    'returns',
    'stock_vouchers',
    'stocktakes',
    'commissions',
    'licence',
    'sales_invoices',
    'purchase_invoices',
    'journal_entries',
    'cash_vouchers',
    'item_batches',
    'warehouses',
    'items',
    'parties',
    'plugin_manufacturing',
    'plugin_agriculture',
    'plugin_maintenance',
    'plugin_manufacturing.production_orders',
  ];

  final latin = RegExp(r'[A-Za-z]');

  test('every key the preview can show reads in Arabic', () {
    for (final key in previewKeys) {
      final label = backupRecordLabel(key, arabic: true);
      expect(label, isNotEmpty, reason: key);
      expect(label, isNot(key), reason: '$key is shown as its own key');
      expect(latin.hasMatch(label), isFalse,
          reason: '$key shows Latin letters: $label');
    }
  });

  test('an add-on is named as the add-on it is', () {
    expect(backupRecordLabel('plugin_manufacturing', arabic: true),
        contains('التصنيع'));
    expect(backupRecordLabel('plugin_agriculture', arabic: true),
        contains('الزراعة'));
  });

  test('a table this build has no name for reads as other records', () {
    final label = backupRecordLabel('some_new_table', arabic: true);
    expect(latin.hasMatch(label), isFalse);
    expect(label, contains('أخرى'));
  });

  test('the model name and the table name of one kind agree', () {
    expect(
      backupRecordLabel('installment_plans', arabic: true),
      backupRecordLabel('installmentPlan', arabic: true),
    );
  });

  test('the English name is used when the program is in English', () {
    expect(backupRecordLabel('installment_plans', arabic: false),
        'installment plans');
  });
}
