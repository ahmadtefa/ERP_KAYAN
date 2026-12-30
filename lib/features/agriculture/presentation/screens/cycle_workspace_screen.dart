import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../../domain/farm_flows.dart';
import '../providers/agriculture_providers.dart';

/// One crop cycle, in one screen: what it is, what it has cost, and the three
/// jobs that happen on it - with their buttons here rather than three screens
/// away. Everything the farm records during a season hangs off the cycle, so
/// the cycle is where the person stands while doing it.
class CycleWorkspaceScreen extends ConsumerWidget {
  const CycleWorkspaceScreen({super.key, required this.number});

  final String number;

  bool _ar(BuildContext context) => Localizations.localeOf(context).languageCode == 'ar';

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final ar = _ar(context);
    final cycle = ref.watch(farmCycleProvider(number));
    return cycle.when(
      loading: () => ModuleScaffold(
        title: number,
        eyebrow: ar ? 'الدورة' : 'Cycle',
        body: const Center(child: CircularProgressIndicator()),
      ),
      error: (error, _) => ModuleScaffold(
        title: number,
        eyebrow: ar ? 'الدورة' : 'Cycle',
        body: ErrorView(message: error, onRetry: () => ref.invalidate(farmCyclesProvider)),
      ),
      data: (row) {
        if (row == null) {
          return ModuleScaffold(
            title: number,
            eyebrow: ar ? 'الدورة' : 'Cycle',
            body: Center(
              child: Text(ar ? 'الدورة $number مش موجودة في الشركة دي.' : 'Cycle $number is not in this company.'),
            ),
          );
        }
        return _CycleBody(cycle: row, number: number, arabic: ar);
      },
    );
  }
}

class _CycleBody extends ConsumerWidget {
  const _CycleBody({required this.cycle, required this.number, required this.arabic});

  final Json cycle;
  final String number;
  final bool arabic;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    return ModuleScaffold(
      title: '${text(cycle, 'cropName')} — ${text(cycle, 'landName')}',
      eyebrow: arabic ? 'الدورة $number' : 'Cycle $number',
      subtitle: arabic
          ? 'زراعة ${text(cycle, 'plantedOn')} · ${text(cycle, 'plantedArea')} ${text(cycle, 'plantedAreaUnit')} · ${_statusLabel(text(cycle, 'status'), arabic)}'
          : 'planted ${text(cycle, 'plantedOn')} · ${text(cycle, 'plantedArea')} ${text(cycle, 'plantedAreaUnit')} · ${_statusLabel(text(cycle, 'status'), arabic)}',
      actions: [
        for (final flow in cycleFlows)
          if (flow.id != 'return-supply')
            OutlinedButton.icon(
              key: ValueKey('cycle-flow-${flow.id}'),
              onPressed: () => context.go(flow.routeFor(number)),
              icon: Icon(_iconFor(flow.id), size: 18),
              label: Text(arabic ? flow.titleAr : flow.titleEn),
            ),
      ],
      body: DefaultTabController(
        length: 3,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
              child: Wrap(
                spacing: 12,
                runSpacing: 12,
                children: [
                  _Figure(
                    label: arabic ? 'تكلفة الدورة' : 'Cycle cost',
                    value: formatAmount(text(cycle, 'totalCost')),
                  ),
                  _Figure(
                    label: arabic ? 'المحصود' : 'Harvested',
                    value: formatQuantity(text(cycle, 'harvestedQty')),
                  ),
                  _Figure(
                    label: arabic ? 'تكلفة الوحدة' : 'Cost per unit',
                    value: formatAmount(text(cycle, 'unitCost')),
                  ),
                  _Figure(
                    label: arabic ? 'الحصاد المتوقع' : 'Expected harvest',
                    value: text(cycle, 'expectedHarvestOn', fallback: '—'),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 12),
            TabBar(
              labelColor: theme.colorScheme.primary,
              tabs: [
                Tab(text: arabic ? 'المصروفات' : 'Expenses'),
                Tab(text: arabic ? 'المستلزمات' : 'Supplies'),
                Tab(text: arabic ? 'الحصاد' : 'Harvest'),
              ],
            ),
            Expanded(
              child: TabBarView(
                children: [
                  _ExpenseTab(number: number, arabic: arabic),
                  _SupplyTab(number: number, arabic: arabic),
                  _HarvestTab(number: number, arabic: arabic),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  static String _statusLabel(String status, bool arabic) => switch (status) {
        'HARVESTED' => arabic ? 'محصودة' : 'Harvested',
        'CANCELLED' => arabic ? 'ملغاة' : 'Cancelled',
        _ => arabic ? 'شغالة' : 'Running',
      };

  static IconData _iconFor(String id) => switch (id) {
        'add-expense' => Icons.payments_rounded,
        'issue-supply' => Icons.inventory_2_rounded,
        'harvest' => Icons.agriculture_rounded,
        'return-supply' => Icons.undo_rounded,
        _ => Icons.add_rounded,
      };
}

class _ExpenseTab extends ConsumerWidget {
  const _ExpenseTab({required this.number, required this.arabic});

  final String number;
  final bool arabic;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final rows = ref.watch(farmCycleExpensesProvider(number));
    return rows.when(
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (error, _) => ErrorView(message: error),
      data: (list) => list.isEmpty
          ? _Empty(
              arabic
                  ? 'مفيش مصروفات على الدورة دي لسه. زرار «سجّل مصروف» فوق بيسجل عمالة أو تقاوي أو أسمدة أو مياه أو معدات.'
                  : 'No expenses on this cycle yet. The “Record an expense” button above takes labour, seed, fertiliser, water or machinery.',
            )
          : ListView.separated(
              padding: const EdgeInsets.all(16),
              itemCount: list.length,
              separatorBuilder: (_, _) => const Divider(height: 1),
              itemBuilder: (context, index) {
                final row = list[index];
                return ListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  title: Text(
                    '${text(row, 'kindLabel')}${text(row, 'laborKind').isEmpty ? '' : ' · ${text(row, 'laborKind')}'}',
                  ),
                  subtitle: Text(
                    [text(row, 'expenseDate'), text(row, 'description')].where((s) => s.isNotEmpty).join(' · '),
                  ),
                  trailing: Text(formatAmount(text(row, 'amount'))),
                );
              },
            ),
    );
  }
}

class _SupplyTab extends ConsumerWidget {
  const _SupplyTab({required this.number, required this.arabic});

  final String number;
  final bool arabic;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final rows = ref.watch(farmCycleSuppliesProvider(number));
    return rows.when(
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (error, _) => ErrorView(message: error),
      data: (list) => list.isEmpty
          ? _Empty(
              arabic
                  ? 'مفيش مستلزمات اتصرفت للدورة دي. «صرف مستلزمات» بينزّل من المخزن على حساب الدورة.'
                  : 'No supplies issued to this cycle yet.',
            )
          : ListView.separated(
              padding: const EdgeInsets.all(16),
              itemCount: list.length,
              separatorBuilder: (_, _) => const Divider(height: 1),
              itemBuilder: (context, index) {
                final row = list[index];
                return ListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  title: Text(text(row, 'itemName')),
                  subtitle: Text(
                    arabic
                        ? 'مصروف ${formatQuantity(text(row, 'issuedQty'))} · مرتجع ${formatQuantity(text(row, 'returnedQty'))} · ${text(row, 'warehouseName')}'
                        : 'issued ${formatQuantity(text(row, 'issuedQty'))} · returned ${formatQuantity(text(row, 'returnedQty'))} · ${text(row, 'warehouseName')}',
                  ),
                  trailing: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(formatAmount(text(row, 'cost'))),
                      const SizedBox(width: 8),
                      TextButton(
                        onPressed: () => context.go(
                          '/addons/agriculture/return-supply?cycleNumber=${Uri.encodeQueryComponent(number)}',
                        ),
                        child: Text(arabic ? 'رجوع' : 'Return'),
                      ),
                    ],
                  ),
                );
              },
            ),
    );
  }
}

class _HarvestTab extends ConsumerWidget {
  const _HarvestTab({required this.number, required this.arabic});

  final String number;
  final bool arabic;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final rows = ref.watch(farmCycleHarvestsProvider(number));
    return rows.when(
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (error, _) => ErrorView(message: error),
      data: (list) => list.isEmpty
          ? _Empty(
              arabic
                  ? 'مفيش حصاد مسجل على الدورة دي. «سجّل حصاد» بينزل المحصول المخزن ويحسب تكلفة الوحدة.'
                  : 'No harvest recorded on this cycle yet.',
            )
          : ListView.separated(
              padding: const EdgeInsets.all(16),
              itemCount: list.length,
              separatorBuilder: (_, _) => const Divider(height: 1),
              itemBuilder: (context, index) {
                final row = list[index];
                return ListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  title: Text('${formatQuantity(text(row, 'quantity'))} · ${text(row, 'cropName')}'),
                  subtitle: Text(
                    [text(row, 'harvestDate'), text(row, 'stockDocument')].where((s) => s.isNotEmpty).join(' · '),
                  ),
                  trailing: Text(
                    arabic
                        ? 'تكلفة الحصدة ${formatAmount(text(row, 'instalmentCost'))}'
                        : 'cost ${formatAmount(text(row, 'instalmentCost'))}',
                  ),
                );
              },
            ),
    );
  }
}

class _Figure extends StatelessWidget {
  const _Figure({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Container(
      width: 190,
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: theme.colorScheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(value, style: theme.textTheme.titleMedium),
          const SizedBox(height: 2),
          Text(label, style: theme.textTheme.bodySmall),
        ],
      ),
    );
  }
}

class _Empty extends StatelessWidget {
  const _Empty(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Text(text, textAlign: TextAlign.center, style: Theme.of(context).textTheme.bodySmall),
        ),
      );
}
