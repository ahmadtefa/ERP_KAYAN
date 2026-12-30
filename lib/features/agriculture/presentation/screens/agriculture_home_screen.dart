import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/json/amount_format.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import '../../../plugins/presentation/providers/plugins_providers.dart';
import '../../domain/farm_flows.dart';
import '../providers/agriculture_providers.dart';

/// Where the farm program opens: the cycles running now, the harvest that is
/// due, and the eight jobs the farm does - each one tap away.
///
/// Nothing on this screen is a report the person has to read before working.
/// A cycle is a card that opens the cycle; a job is a button that opens the
/// form it names, with the cycle already carried in. The accounting and the
/// store are the same program's own screens, one section away, for the day the
/// farm needs them.
class AgricultureHomeScreen extends ConsumerWidget {
  const AgricultureHomeScreen({super.key});

  bool _ar(BuildContext context) => Localizations.localeOf(context).languageCode == 'ar';

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final ar = _ar(context);
    final enabled = ref.watch(farmEnabledProvider);
    final cycles = ref.watch(farmCyclesProvider);
    return ModuleScaffold(
      title: ar ? 'الزراعة' : 'Farming',
      eyebrow: ar ? 'المروه للزراعة' : 'Almarwa Farming',
      subtitle: ar
          ? 'الدورات الجارية والمستحق حصاده، وكل شغل المزرعة من هنا'
          : 'The cycles running now, the harvest due, and every farm job from here',
      actions: [
        OutlinedButton.icon(
          onPressed: () => context.go(farmFlows.firstWhere((f) => f.id == 'new-land').routeFor(null)),
          icon: const Icon(Icons.landscape_rounded, size: 18),
          label: Text(ar ? 'أرض جديدة' : 'New land'),
        ),
        FilledButton.icon(
          onPressed: () => context.go(farmFlows.firstWhere((f) => f.id == 'new-cycle').routeFor(null)),
          icon: const Icon(Icons.add_rounded, size: 18),
          label: Text(ar ? 'دورة جديدة' : 'New cycle'),
        ),
      ],
      body: !enabled
          ? _ActivationCard(arabic: ar)
          : ListView(
              padding: const EdgeInsets.all(16),
              children: [
                cycles.when(
                  loading: () => const Padding(
                    padding: EdgeInsets.symmetric(vertical: 48),
                    child: Center(child: CircularProgressIndicator()),
                  ),
                  error: (error, _) => ErrorView(
                    message: error,
                    onRetry: () => ref.invalidate(farmCyclesProvider),
                  ),
                  data: (rows) => _FarmBody(cycles: rows, arabic: ar),
                ),
                const SizedBox(height: 24),
                _Shortcuts(arabic: ar),
              ],
            ),
    );
  }
}

class _FarmBody extends ConsumerWidget {
  const _FarmBody({required this.cycles, required this.arabic});

  final List<Json> cycles;
  final bool arabic;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final open = cycles.where((c) => text(c, 'status') != 'HARVESTED' && text(c, 'status') != 'CANCELLED').toList();
    final cost = open.fold<num>(0, (sum, c) => sum + (asNum(c['totalCost']) ?? 0));
    final alerts = ref.watch(farmHarvestAlertsProvider);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          spacing: 12,
          runSpacing: 12,
          children: [
            _StatCard(
              icon: Icons.spa_rounded,
              label: arabic ? 'دورات جارية' : 'Running cycles',
              value: '${open.length}',
            ),
            _StatCard(
              icon: Icons.payments_rounded,
              label: arabic ? 'تكلفة الدورات الجارية' : 'Cost of running cycles',
              value: formatAmount(cost.toString()),
            ),
            _StatCard(
              icon: Icons.event_available_rounded,
              label: arabic ? 'حصاد مستحق قريب' : 'Harvest due soon',
              value: '${alerts.asData?.value.length ?? 0}',
            ),
          ],
        ),
        const SizedBox(height: 20),
        _SectionTitle(arabic ? 'الدورات الجارية' : 'Running cycles'),
        const SizedBox(height: 8),
        if (open.isEmpty)
          _EmptyHint(
            arabic
                ? 'مفيش دورة شغالة. ابدأ دورة جديدة من الزر الأحمر فوق: الأرض والمحصول وتاريخ الزراعة، وخلاص.'
                : 'No cycle is running. Start one with the red button above: the land, the crop and the planting date.',
          )
        else
          for (final cycle in open) _CycleCard(cycle: cycle, arabic: arabic),
        const SizedBox(height: 20),
        _SectionTitle(arabic ? 'حصاد مستحق قريب' : 'Harvest due soon'),
        const SizedBox(height: 8),
        alerts.when(
          loading: () => const SizedBox.shrink(),
          error: (_, _) => const SizedBox.shrink(),
          data: (rows) => rows.isEmpty
              ? _EmptyHint(arabic ? 'مفيش حصاد مستحق خلال الفترة الجاية.' : 'Nothing is due for harvest yet.')
              : Column(
                  children: [
                    for (final row in rows) _HarvestAlertRow(row: row, arabic: arabic),
                  ],
                ),
        ),
      ],
    );
  }
}

class _CycleCard extends StatelessWidget {
  const _CycleCard({required this.cycle, required this.arabic});

  final Json cycle;
  final bool arabic;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final number = text(cycle, 'number');
    final harvested = asNum(cycle['harvestedQty']) ?? 0;
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: InkWell(
        key: ValueKey('farm-cycle-$number'),
        borderRadius: BorderRadius.circular(12),
        onTap: () => context.go('/agriculture/cycle/${Uri.encodeComponent(number)}'),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          child: Row(
            children: [
              const Icon(Icons.agriculture_rounded),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      '${text(cycle, 'cropName')} — ${text(cycle, 'landName')}',
                      style: theme.textTheme.titleSmall,
                    ),
                    const SizedBox(height: 2),
                    Text(
                      arabic
                          ? 'زراعة ${text(cycle, 'plantedOn')} · ${text(cycle, 'plantedArea')} ${text(cycle, 'plantedAreaUnit')}'
                          : 'planted ${text(cycle, 'plantedOn')} · ${text(cycle, 'plantedArea')} ${text(cycle, 'plantedAreaUnit')}',
                      style: theme.textTheme.bodySmall,
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 12),
              Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Text(
                    arabic ? 'التكلفة ${formatAmount(text(cycle, 'totalCost'))}' : 'cost ${formatAmount(text(cycle, 'totalCost'))}',
                    style: theme.textTheme.bodyMedium,
                  ),
                  if (harvested > 0)
                    Text(
                      arabic ? 'محصود ${formatQuantity(text(cycle, 'harvestedQty'))}' : 'harvested ${formatQuantity(text(cycle, 'harvestedQty'))}',
                      style: theme.textTheme.bodySmall,
                    ),
                ],
              ),
              const Icon(Icons.chevron_left_rounded),
            ],
          ),
        ),
      ),
    );
  }
}

class _HarvestAlertRow extends StatelessWidget {
  const _HarvestAlertRow({required this.row, required this.arabic});

  final Json row;
  final bool arabic;

  @override
  Widget build(BuildContext context) {
    final number = text(row, 'cycleNumber', fallback: text(row, 'number'));
    return ListTile(
      dense: true,
      contentPadding: EdgeInsets.zero,
      leading: const Icon(Icons.event_available_rounded),
      title: Text('${text(row, 'cropName')} — ${text(row, 'landName')}'),
      subtitle: Text(
        arabic
            ? 'متوقع ${text(row, 'expectedHarvestOn')}'
            : 'expected ${text(row, 'expectedHarvestOn')}',
      ),
      trailing: number.isEmpty
          ? null
          : TextButton(
              onPressed: () => context.go('/agriculture/cycle/${Uri.encodeComponent(number)}'),
              child: Text(arabic ? 'افتح الدورة' : 'Open'),
            ),
    );
  }
}

class _Shortcuts extends StatelessWidget {
  const _Shortcuts({required this.arabic});

  final bool arabic;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _SectionTitle(arabic ? 'شغل المزرعة' : 'Farm jobs'),
        const SizedBox(height: 8),
        Wrap(
          spacing: 12,
          runSpacing: 12,
          children: [
            for (final flow in homeFlows)
              OutlinedButton.icon(
                key: ValueKey('farm-flow-${flow.id}'),
                onPressed: () => context.go(flow.routeFor(null)),
                icon: Icon(_iconFor(flow.id), size: 18),
                label: Text(arabic ? flow.titleAr : flow.titleEn),
              ),
          ],
        ),
      ],
    );
  }

  static IconData _iconFor(String id) => switch (id) {
        'new-land' => Icons.landscape_rounded,
        'new-cycle' => Icons.spa_rounded,
        'cycle-cost' => Icons.receipt_long_rounded,
        _ => Icons.add_rounded,
      };
}

/// The one thing the farm home says when the activity is not switched on: the
/// key. The program sells the activity, so the key stays where it was; what
/// changes is that the person enters it on the farm's own screen instead of
/// hunting for an add-ons page that this program does not show.
class _ActivationCard extends ConsumerStatefulWidget {
  const _ActivationCard({required this.arabic});

  final bool arabic;

  @override
  ConsumerState<_ActivationCard> createState() => _ActivationCardState();
}

class _ActivationCardState extends ConsumerState<_ActivationCard> {
  final _key = TextEditingController();
  bool _saving = false;

  @override
  void dispose() {
    _key.dispose();
    super.dispose();
  }

  Future<void> _activate() async {
    final ar = widget.arabic;
    final user = ref.read(currentUserProvider);
    final key = _key.text.trim();
    if (user == null) return;
    if (key.isEmpty) {
      showAppError(context, StateError(ar ? 'اكتب مفتاح نشاط الزراعة.' : 'Enter the farming activity key.'));
      return;
    }
    setState(() => _saving = true);
    try {
      await ref.read(apiClientProvider).post(
        '/plugins/agriculture/activate',
        body: {'companyId': user.companyId, 'key': key},
      );
      ref.invalidate(pluginScreensProvider);
      ref.invalidate(farmCyclesProvider);
    } catch (error) {
      if (mounted) showAppError(context, error);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ar = widget.arabic;
    final theme = Theme.of(context);
    // The key is the company manager's to enter - the server refuses anyone
    // else - so a storekeeper is told who does it instead of being given a
    // field that will end in a refusal.
    final user = ref.watch(currentUserProvider);
    final mayActivate = (user?.isSuperAdmin ?? false) ||
        (user?.can('admin.company.manage') ?? false);
    if (!mayActivate) {
      return Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 460),
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Text(
              ar
                  ? 'نشاط الزراعة لسه مش متفعل. مدير الشركة هو اللي بيكتب مفتاح نشاط الزراعة من الشاشة دي.'
                  : 'Farming is not switched on yet. The company manager enters the farming activity key on this screen.',
              textAlign: TextAlign.center,
              style: theme.textTheme.bodyMedium,
            ),
          ),
        ),
      );
    }
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 520),
        child: Card(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Icon(Icons.key_rounded, color: theme.colorScheme.primary, size: 32),
                const SizedBox(height: 12),
                Text(
                  ar ? 'نشاط الزراعة لسه مش متفعل' : 'Farming is not switched on yet',
                  style: theme.textTheme.titleMedium,
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 8),
                Text(
                  ar
                      ? 'اكتب مفتاح نشاط الزراعة اللي استلمته، وهتلاقي الأراضي والدورات والمصروفات والحصاد جاهزة.'
                      : 'Enter the farming activity key you were given, and the land, cycles, expenses and harvest are ready.',
                  style: theme.textTheme.bodySmall,
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 16),
                TextField(
                  key: const ValueKey('farm-activation-key'),
                  controller: _key,
                  decoration: InputDecoration(
                    labelText: ar ? 'مفتاح نشاط الزراعة' : 'Farming activity key',
                    border: const OutlineInputBorder(),
                  ),
                  textInputAction: TextInputAction.done,
                  onSubmitted: (_) => _activate(),
                ),
                const SizedBox(height: 12),
                FilledButton(
                  onPressed: _saving ? null : _activate,
                  child: Text(_saving ? (ar ? 'بيتفعل…' : 'Activating…') : (ar ? 'تفعيل' : 'Activate')),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _StatCard extends StatelessWidget {
  const _StatCard({required this.icon, required this.label, required this.value});

  final IconData icon;
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Container(
      width: 220,
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: theme.colorScheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 20, color: theme.colorScheme.primary),
          const SizedBox(height: 8),
          Text(value, style: theme.textTheme.headlineSmall),
          const SizedBox(height: 2),
          Text(label, style: theme.textTheme.bodySmall),
        ],
      ),
    );
  }
}

class _SectionTitle extends StatelessWidget {
  const _SectionTitle(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Text(
        text,
        style: Theme.of(context).textTheme.titleSmall,
      );
}

class _EmptyHint extends StatelessWidget {
  const _EmptyHint(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 12),
        child: Text(text, style: Theme.of(context).textTheme.bodySmall),
      );
}
