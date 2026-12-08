import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../../shared/widgets/confirm_dialog.dart';
import '../../../../shared/widgets/form_sheet.dart';
import '../../../../shared/widgets/records_table.dart';
import '../../../../shared/widgets/state_views.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/providers/resource_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';

/// The tills that sell into this company.
///
/// A till is a machine with its own account and its own shelf: it is registered
/// here, it pairs itself with a one-time code read off this screen, and it is
/// stopped here when it is no longer used. The code is the only thing that ever
/// travels to the shop, and it is good for thirty minutes and one use.
///
/// Everything on this screen needs `pos.devices.manage`: reading the list,
/// registering, issuing a code and stopping a till are all the same job, and the
/// server checks the grant again on every call.
class PosDevicesController extends JsonListController {
  @override
  String get resourcePath => '/pos/devices';
}

final posDevicesListProvider =
    AsyncNotifierProvider<PosDevicesController, List<Json>>(
      PosDevicesController.new,
    );

/// The three states a till can be in, in the order that matters to a person:
/// stopped, waiting for its code to be used, and running.
enum PosDeviceState { revoked, awaitingPairing, paired, registered }

PosDeviceState posDeviceStateOf(Json row, {DateTime? now}) {
  if (text(row, 'revokedAt').isNotEmpty) return PosDeviceState.revoked;
  final expires = DateTime.tryParse(text(row, 'pairingExpiresAt'));
  if (expires != null && expires.isAfter(now ?? DateTime.now())) {
    return PosDeviceState.awaitingPairing;
  }
  if (text(row, 'lastSeenAt').isNotEmpty) return PosDeviceState.paired;
  return PosDeviceState.registered;
}

/// `14:35` for the moment a code stops working, in the machine's own clock.
String pairingClock(String iso) {
  final at = DateTime.tryParse(iso)?.toLocal();
  if (at == null) return '';
  String two(int n) => n.toString().padLeft(2, '0');
  return '${two(at.hour)}:${two(at.minute)}';
}

class PosDevicesScreen extends ConsumerStatefulWidget {
  const PosDevicesScreen({super.key, this.navigationKey});

  final ValueKey<String>? navigationKey;

  @override
  ConsumerState<PosDevicesScreen> createState() => _PosDevicesScreenState();
}

class _PosDevicesScreenState extends ConsumerState<PosDevicesScreen> {
  bool _busy = false;

  bool get _arabic => Localizations.localeOf(context).languageCode == 'ar';

  String _name(Json row) =>
      localizedRecordName(row, arabic: _arabic).isEmpty
      ? text(row, 'code')
      : localizedRecordName(row, arabic: _arabic);

  String _statusLabel(Json row) {
    switch (posDeviceStateOf(row)) {
      case PosDeviceState.revoked:
        return _arabic ? 'موقوف' : 'Stopped';
      case PosDeviceState.awaitingPairing:
        return _arabic ? 'بانتظار الاقتران' : 'Waiting to pair';
      case PosDeviceState.paired:
        return _arabic ? 'مقترن' : 'Paired';
      case PosDeviceState.registered:
        return _arabic ? 'مسجّل، مش مقترن' : 'Registered, not paired';
    }
  }

  AppTone _statusTone(Json row) {
    switch (posDeviceStateOf(row)) {
      case PosDeviceState.revoked:
        return AppTone.danger;
      case PosDeviceState.awaitingPairing:
        return AppTone.warning;
      case PosDeviceState.paired:
        return AppTone.success;
      case PosDeviceState.registered:
        return AppTone.neutral;
    }
  }

  String _lastSeen(Json row) {
    final iso = text(row, 'lastSeenAt');
    if (iso.isEmpty) return _arabic ? 'لسه' : 'Never';
    final at = DateTime.tryParse(iso)?.toLocal();
    if (at == null) return iso;
    String two(int n) => n.toString().padLeft(2, '0');
    return '${at.year}-${two(at.month)}-${two(at.day)} ${two(at.hour)}:${two(at.minute)}';
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(posDevicesListProvider);
    return ModuleScaffold(
      title: _arabic ? 'أجهزة نقاط البيع' : 'Point-of-sale devices',
      eyebrow: _arabic ? 'البيع' : 'Sales',
      trailing: Wrap(
        spacing: 12,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          IconButton(
            tooltip: _arabic ? 'تحديث' : 'Refresh',
            onPressed: () => ref.read(posDevicesListProvider.notifier).reload(),
            icon: const Icon(Icons.refresh),
          ),
          FilledButton.icon(
            onPressed: _busy ? null : _register,
            icon: const Icon(Icons.add),
            label: Text(_arabic ? 'تسجيل جهاز' : 'Register a till'),
          ),
        ],
      ),
      body: AsyncStateView<List<Json>>(
        value: async,
        onRetry: () => ref.read(posDevicesListProvider.notifier).reload(),
        isEmpty: (rows) => rows.isEmpty,
        emptyMessage: _arabic
            ? 'مفيش أجهزة مسجّلة. اضغط «تسجيل جهاز» عشان تضيف جهاز الكاشير، وبعدها تاخد كود الاقتران وتكتبه في اللايت.'
            : 'No tills registered. Choose "Register a till" to add the cashier machine, then take its pairing code and type it in the Lite.',
        data: (rows) => RecordsTable(
          rows: rows,
          columns: [
            ColumnSpec(
              _arabic ? 'الجهاز' : 'Till',
              value: _name,
              emphasise: true,
            ),
            ColumnSpec(
              _arabic ? 'الكود' : 'Code',
              value: (r) => text(r, 'code'),
            ),
            ColumnSpec(
              _arabic ? 'المخزن' : 'Warehouse',
              value: (r) => _arabic
                  ? text(r, 'warehouseNameAr', fallback: text(r, 'warehouseCode'))
                  : text(r, 'warehouseNameEn', fallback: text(r, 'warehouseCode')),
            ),
            ColumnSpec(
              _arabic ? 'آخر ظهور' : 'Last seen',
              value: _lastSeen,
            ),
            ColumnSpec(
              _arabic ? 'الحالة' : 'Status',
              value: _statusLabel,
              tone: _statusTone,
            ),
          ],
          actions: (row) => [
            if (posDeviceStateOf(row) != PosDeviceState.revoked) ...[
              IconButton(
                tooltip: _arabic ? 'كود اقتران' : 'Pairing code',
                icon: const Icon(Icons.key_outlined, size: 20),
                onPressed: _busy ? null : () => _issueCode(row),
              ),
              IconButton(
                tooltip: _arabic ? 'إيقاف الجهاز' : 'Stop this till',
                icon: const Icon(Icons.block_outlined, size: 20),
                onPressed: _busy ? null : () => _revoke(row),
              ),
            ],
          ],
        ),
      ),
    );
  }

  /// Registers a machine: its code, its two names, the shelf it sells from and
  /// the box its money lands in. Everything is chosen from the company's own
  /// lists; a uuid is never typed.
  Future<void> _register() async {
    final client = ref.read(apiClientProvider);
    final arabic = _arabic;
    List<Json> warehouses;
    List<Json> accounts;
    try {
      warehouses = await client.getList('/inventory/warehouses');
      accounts = await client.getList('/cash/accounts');
    } catch (error) {
      if (mounted) await showAppError(context, error);
      return;
    }
    if (!mounted) return;
    final usableWarehouses = warehouses
        .where((row) => flag(row, 'isActive', fallback: true))
        .toList(growable: false);
    if (usableWarehouses.isEmpty) {
      if (mounted) {
        showMessage(
          context,
          arabic
              ? 'مفيش مخزن متاح. اعمل مخزن الأول من شاشة المخازن، وبعدين سجّل الجهاز.'
              : 'No warehouse is available. Create one from the warehouses screen, then register the till.',
        );
      }
      return;
    }
    // The server sends the kind in lower case ("cash", "bank"); comparing it as it
    // arrives with "CASH" hid every cash box and told the administrator to create
    // one that was already there.
    final cashAccounts = accounts
        .where(
          (row) =>
              text(row, 'kind').toUpperCase() == 'CASH' &&
              flag(row, 'isActive', fallback: true),
        )
        .toList(growable: false);
    if (cashAccounts.isEmpty) {
      if (mounted) {
        showMessage(
          context,
          arabic
              ? 'مفيش خزنة متاحة. اعمل خزنة الأول من شاشة النقدية، وبعدها سجّل الجهاز.'
              : 'No cash box is available. Create one from the cash screen, then register the till.',
        );
      }
      return;
    }
    final bankAccounts = accounts
        .where(
          (row) =>
              text(row, 'kind').toUpperCase() == 'BANK' &&
              flag(row, 'isActive', fallback: true),
        )
        .toList(growable: false);
    FieldOption optionOf(Json row) => FieldOption(
      text(row, 'id'),
      '${text(row, 'code')} — '
      '${arabic ? text(row, 'nameAr', fallback: text(row, 'nameEn')) : text(row, 'nameEn', fallback: text(row, 'nameAr'))}',
    );
    final fields = [
      FieldSpec(
        'code',
        arabic ? 'كود الجهاز' : 'Till code',
        required: true,
        maxLength: 24,
        section: arabic ? 'الجهاز' : 'The till',
        helper: arabic
            ? 'اللي هتكتبه على الجهاز وقت الاقتران، زي POS-01. حروف وأرقام وشرطة بس.'
            : 'What the person types on the till when pairing, e.g. POS-01. Letters, digits and dashes only.',
        validator: (value) => RegExp(r'^[A-Za-z0-9-]{2,24}$').hasMatch(value)
            ? null
            : (arabic
                  ? 'اكتب من 2 لـ 24 حرف إنجليزي أو رقم أو شرطة.'
                  : 'Use 2 to 24 letters, digits or dashes.'),
      ),
      FieldSpec('nameAr', arabic ? 'الاسم (عربي)' : 'Name (Arabic)', required: true),
      FieldSpec('nameEn', arabic ? 'الاسم (إنجليزي)' : 'Name (English)', required: true),
      FieldSpec(
        'warehouseId',
        arabic ? 'المخزن' : 'Warehouse',
        kind: FieldKind.select,
        required: true,
        searchable: true,
        section: arabic ? 'البيع والتحصيل' : 'Selling and banking',
        helper: arabic
            ? 'الجهاز بيبيع من رف المخزن ده، ومخزن واحد لجهاز واحد.'
            : 'The till sells from this shelf; one till per shelf.',
        options: [for (final row in usableWarehouses) optionOf(row)],
      ),
      FieldSpec(
        'cashAccountId',
        arabic ? 'الخزنة' : 'Cash box',
        kind: FieldKind.select,
        required: true,
        searchable: true,
        helper: arabic
            ? 'فلوس الكاش بتتحصّل فيها آخر الوردية.'
            : 'The shift’s cash is banked here.',
        options: [for (final row in cashAccounts) optionOf(row)],
      ),
      FieldSpec(
        'bankAccountId',
        arabic ? 'حساب البنك (اختياري)' : 'Bank account (optional)',
        kind: FieldKind.select,
        searchable: true,
        nullWhenEmpty: true,
        helper: arabic
            ? 'لو الجهاز بياخد كارت. من غير حساب بنك، الجهاز بياخد كاش بس والفاتورة اللي فيها كارت بتستنى.'
            : 'For a till that takes cards. Without one the till takes cash only, and a sale with a card part waits.',
        options: [for (final row in bankAccounts) optionOf(row)],
      ),
      FieldSpec(
        'allowOverIssue',
        arabic ? 'البيع أكبر من رصيد الرف' : 'Sell beyond the shelf',
        kind: FieldKind.toggle,
        section: arabic ? 'السلوك' : 'Behaviour',
        helper: arabic
            ? 'لو مقفول: الفاتورة اللي أكبر من رصيد المخزن بتستنى حد يعتمدها بدل ما تترحّل.'
            : 'When off, a sale larger than the shelf holds waits for a person instead of posting.',
      ),
    ];

    final entered = await showFormSheet(
      context,
      title: arabic ? 'تسجيل جهاز جديد' : 'Register a till',
      fields: fields,
      initial: const {'allowOverIssue': true},
      onSubmit: (values) async {
        final body = <String, dynamic>{...values};
        // The bank is optional: an empty choice must not be sent as a value.
        if (text(body.cast<String, dynamic>(), 'bankAccountId').isEmpty) {
          body.remove('bankAccountId');
        }
        final created = await client.post('/pos/devices', body: body);
        if (!mounted) return;
        await ref.read(posDevicesListProvider.notifier).reload();
        if (!mounted) return;
        final code = text(created, 'pairingCode');
        final device = created['device'] as Map<String, dynamic>?;
        if (code.isNotEmpty) {
          await _showCode(
            code: code,
            expiresAt: text(created, 'pairingExpiresAt'),
            deviceId: text(device ?? const <String, dynamic>{}, 'id'),
            deviceCode: text(device ?? const <String, dynamic>{}, 'code'),
            deviceName: arabic
                ? text(device ?? const <String, dynamic>{}, 'nameAr')
                : text(device ?? const <String, dynamic>{}, 'nameEn'),
          );
        }
      },
    );
    if (entered != null && mounted) {
      await ref.read(posDevicesListProvider.notifier).reload();
    }
  }

  Future<void> _issueCode(Json row) async {
    setState(() => _busy = true);
    try {
      final issued = await ref
          .read(apiClientProvider)
          .post('/pos/devices/${text(row, 'id')}/pairing-code');
      if (!mounted) return;
      await ref.read(posDevicesListProvider.notifier).reload();
      if (!mounted) return;
      await _showCode(
        code: text(issued, 'pairingCode'),
        expiresAt: text(issued, 'pairingExpiresAt'),
        deviceId: text(row, 'id'),
        deviceCode: text(row, 'code'),
        deviceName: _name(row),
      );
    } catch (error) {
      if (mounted) await showAppError(context, error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// The one-time code, big enough to read across a desk, with what to do with
  /// it next to it. «كود جديد» issues another one and keeps the dialog open, so
  /// an expired code never means starting over.
  Future<void> _showCode({
    required String code,
    required String expiresAt,
    required String deviceId,
    required String deviceCode,
    required String deviceName,
  }) async {
    final arabic = _arabic;
    var current = code;
    var currentExpiry = expiresAt;
    await showDialog<void>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setLocal) {
          final clock = pairingClock(currentExpiry);
          return AlertDialog(
            scrollable: true,
            title: Text(arabic ? 'كود اقتران $deviceName' : '$deviceName pairing code'),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(vertical: 14),
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: Theme.of(ctx).colorScheme.surfaceContainerHighest,
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: SelectableText(
                    current,
                    textDirection: TextDirection.ltr,
                    style: const TextStyle(
                      fontSize: 26,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 3,
                    ),
                  ),
                ),
                const SizedBox(height: 10),
                Text(
                  arabic
                      ? 'الكود صالح 30 دقيقة، وبيشتغل مرة واحدة بس.'
                      : 'The code is good for 30 minutes and works once.',
                ),
                if (clock.isNotEmpty)
                  Text(
                    arabic ? 'بينتهي الساعة $clock' : 'Expires at $clock',
                    style: Theme.of(ctx).textTheme.bodySmall,
                  ),
                const SizedBox(height: 12),
                Text(
                  arabic
                      ? 'في اللايت: الإعدادات ← الاتصال بالمروه ← إعدادات الاتصال بالمروه. اكتب عنوان المروه، وكود الجهاز ($deviceCode)، والكود اللي فوق، وبعدين «بدء الاقتران».'
                      : 'In the Lite: Settings → Connection to Al-Marwa → Connection settings. Enter the server address, the till code ($deviceCode) and the code above, then choose "Start pairing".',
                ),
              ],
            ),
            actions: [
              TextButton(
                onPressed: () async {
                  await Clipboard.setData(ClipboardData(text: current));
                  if (ctx.mounted) {
                    showMessage(ctx, arabic ? 'اتنسخ الكود.' : 'The code was copied.');
                  }
                },
                child: Text(arabic ? 'نسخ' : 'Copy'),
              ),
              TextButton(
                onPressed: () async {
                  try {
                    final issued = await ref
                        .read(apiClientProvider)
                        .post('/pos/devices/$deviceId/pairing-code');
                    final fresh = text(issued, 'pairingCode');
                    if (fresh.isEmpty) return;
                    setLocal(() {
                      current = fresh;
                      currentExpiry = text(issued, 'pairingExpiresAt');
                    });
                    if (ctx.mounted) {
                      await ref.read(posDevicesListProvider.notifier).reload();
                    }
                  } catch (error) {
                    if (ctx.mounted) await showAppError(ctx, error);
                  }
                },
                child: Text(arabic ? 'كود جديد' : 'New code'),
              ),
              FilledButton(
                onPressed: () => Navigator.of(ctx).pop(),
                child: Text(arabic ? 'تم' : 'Done'),
              ),
            ],
          );
        },
      ),
    );
  }

  Future<void> _revoke(Json row) async {
    final arabic = _arabic;
    final ok = await confirmAction(
      context,
      title: arabic ? 'إيقاف الجهاز؟' : 'Stop this till?',
      message: arabic
          ? 'الجهاز ${_name(row)} هيبطّل يقدر يبعت فواتير للمروه. الفواتير اللي اتبعتت بتفضل زي ما هي، والجهاز نفسه بيفضل شغال لوحده على اللايت.'
          : 'The till ${_name(row)} will no longer send sales to Al-Marwa. Sales already sent stay as they are, and the till keeps working on its own in the Lite.',
      confirmLabel: arabic ? 'أيوه، أوقفه' : 'Stop it',
      destructive: true,
    );
    if (!ok || !mounted) return;
    setState(() => _busy = true);
    try {
      await ref
          .read(apiClientProvider)
          .post('/pos/devices/${text(row, 'id')}/revoke');
      await ref.read(posDevicesListProvider.notifier).reload();
      if (mounted) {
        showMessage(context, arabic ? 'اتوقف الجهاز.' : 'The till was stopped.');
      }
    } catch (error) {
      if (mounted) await showAppError(context, error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}
