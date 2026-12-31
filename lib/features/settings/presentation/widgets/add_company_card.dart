import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/error/failure.dart';
import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../plugins/presentation/providers/plugins_providers.dart';

/// What a company works with. It is chosen here, once, and it decides the
/// screens the company gets: the activity's screens sit inside the program's own
/// menu, and its roles are ready from the first day.
///
/// The activity does not switch anything on by itself. Its key is what does, and
/// the key is entered here - in the same step as the company - or later from the
/// company's settings, once the supplier has issued it for the company's number.
const _activities = <(String, String, String)>[
  ('NORMAL', 'عادي / محل', 'Shop'),
  ('AGRICULTURE', 'زراعة', 'Agriculture'),
  ('MANUFACTURING', 'تصنيع', 'Manufacturing'),
  ('MANUFACTURING_PRO', 'تصنيع متقدم', 'Advanced manufacturing'),
  ('MAINTENANCE', 'صيانة', 'Maintenance'),
  ('DAIRY', 'حلاب (مزرعة الحلاب)', 'Dairy farm'),
  ('CONTRACTING', 'مقاولات', 'Contracting'),
];

/// Adding a company to this installation. Only the program administrator sees it, and the
/// server only accepts it while a company key from the vendor is applied for each extra company.
class AddCompanyCard extends ConsumerStatefulWidget {
  const AddCompanyCard({super.key});

  @override
  ConsumerState<AddCompanyCard> createState() => _AddCompanyCardState();
}

class _AddCompanyCardState extends ConsumerState<AddCompanyCard> {
  final _code = TextEditingController();
  final _nameAr = TextEditingController();
  final _nameEn = TextEditingController();
  final _admin = TextEditingController();
  final _password = TextEditingController();
  final _confirm = TextEditingController();
  final _key = TextEditingController();
  String _activity = 'NORMAL';
  bool _busy = false;
  bool _open = false;
  String? _error;
  String? _done;

  /// The company that was just made, when its activity still needs its key.
  /// The number is what the supplier issues the key for, so it is shown here
  /// with a copy button instead of sending the person hunting for it.
  ({String companyId, String code, String activity, String addon})? _awaitingKey;

  bool get _arabic => Localizations.localeOf(context).languageCode == 'ar';
  String tr(String en, String ar) => _arabic ? ar : en;

  @override
  void dispose() {
    for (final c in [_code, _nameAr, _nameEn, _admin, _password, _confirm, _key]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _submit() async {
    final code = _code.text.trim();
    final password = _password.text;
    if (code.isEmpty ||
        _nameAr.text.trim().isEmpty ||
        _nameEn.text.trim().isEmpty ||
        _admin.text.trim().isEmpty) {
      setState(() => _error = tr('Fill in every field.', 'أكمل جميع الحقول.'));
      return;
    }
    if (password.length < 8) {
      setState(
        () => _error = tr(
          'The password must be at least 8 characters.',
          'يجب ألا تقل كلمة المرور عن ٨ أحرف.',
        ),
      );
      return;
    }
    if (_confirm.text != password) {
      setState(
        () => _error = tr(
          'The two passwords do not match. Type the same password in both fields.',
          'كلمتا المرور غير متطابقتين. اكتب نفس كلمة المرور في الحقلين.',
        ),
      );
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
      _done = null;
    });
    try {
      final answer = await ref
          .read(apiClientProvider)
          .post(
            '/companies',
            body: {
              'companyCode': code,
              'companyNameAr': _nameAr.text.trim(),
              'companyNameEn': _nameEn.text.trim(),
              'adminUsername': _admin.text.trim(),
              'adminPassword': password,
              'activity': _activity,
              if (_key.text.trim().isNotEmpty) 'pluginKey': _key.text.trim(),
            },
          );
      if (!mounted) return;
      final addon = answer['addon'];
      final addonId = addon is Map ? '${addon['id'] ?? ''}' : '';
      final activated = addon is Map && addon['activated'] == true;
      final problem = addon is Map ? '${addon['problem'] ?? ''}' : '';
      setState(() {
        _done = tr(
          'The company was added. Sign in with its company code ($code) and its administrator.',
          'تمت إضافة الشركة. سجّل الدخول برمز الشركة ($code) وحساب مديرها.',
        );
        // An activity that is on needs nothing more; one whose key has not
        // arrived is offered here, with the number the key is issued for.
        _awaitingKey = addonId.isEmpty || activated
            ? null
            : (
                companyId: '${answer['companyId'] ?? ''}',
                code: code,
                activity: _activity,
                addon: addonId,
              );
        if (problem.isNotEmpty) {
          _error = problem;
        }
        for (final c in [
          _code,
          _nameAr,
          _nameEn,
          _admin,
          _password,
          _confirm,
        ]) {
          c.clear();
        }
        _key.clear();
      });
    } catch (e) {
      if (mounted) setState(() => _error = presentErrorText(context, e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Switches the new company's activity on with the key the supplier issued
  /// for its number.
  Future<void> _activateNewCompany() async {
    final waiting = _awaitingKey;
    if (waiting == null) return;
    final key = _key.text.trim();
    if (key.isEmpty) {
      setState(() => _error = tr('Paste the activity key first.', 'الصق مفتاح النشاط الأول.'));
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(pluginsDataSourceProvider)
          .activate(waiting.addon, waiting.companyId, key);
      if (!mounted) return;
      setState(() {
        _awaitingKey = null;
        _key.clear();
        _done = tr(
          'The activity is on for the company. Its screens are in the menu.',
          'النشاط اتفعّل للشركة. شاشاته ظاهرة في القائمة.',
        );
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e is Failure ? e.message : e.toString();
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _copyCompanyId(String companyId) async {
    await Clipboard.setData(ClipboardData(text: companyId));
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(tr('Company number copied', 'اتنسخ رقم الشركة')),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (ref.watch(currentUserProvider)?.isSuperAdmin != true) {
      return const SizedBox.shrink();
    }
    Widget field(
      TextEditingController c,
      String label, {
      bool secret = false,
      Key? key,
    }) => Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: TextField(
        key: key,
        controller: c,
        enabled: !_busy,
        obscureText: secret,
        decoration: InputDecoration(
          labelText: label,
          border: const OutlineInputBorder(),
        ),
      ),
    );
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              tr('Add a company', 'إضافة شركة'),
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: 4),
            Text(
              tr(
                'Each extra company needs its own company key from the vendor. Apply the key on the licence screen first.',
                'تحتاج كل شركة إضافية إلى مفتاح شركة مستقل من المورّد. أدخل المفتاح في شاشة الترخيص أولًا.',
              ),
            ),
            const SizedBox(height: 12),
            if (!_open)
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: OutlinedButton(
                  key: const Key('openAddCompany'),
                  onPressed: () => setState(() => _open = true),
                  child: Text(tr('Add a company...', 'إضافة شركة...')),
                ),
              )
            else ...[
              field(
                _code,
                tr(
                  'Company code (used at sign-in)',
                  'رمز الشركة (يُستخدم عند تسجيل الدخول)',
                ),
              ),
              field(_nameAr, tr('Name (Arabic)', 'الاسم بالعربية')),
              field(_nameEn, tr('Name (English)', 'الاسم بالإنجليزية')),
              field(_admin, tr('Administrator username', 'اسم مستخدم المدير')),
              field(
                _password,
                tr('Administrator password', 'كلمة مرور المدير'),
                secret: true,
                key: const Key('addCompanyPassword'),
              ),
              field(
                _confirm,
                tr('Confirm the password', 'تأكيد كلمة المرور'),
                secret: true,
                key: const Key('addCompanyConfirm'),
              ),
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: DropdownButtonFormField<String>(
                  key: const Key('addCompanyActivity'),
                  initialValue: _activity,
                  decoration: InputDecoration(
                    labelText: tr('Activity', 'النشاط'),
                    border: const OutlineInputBorder(),
                  ),
                  items: [
                    for (final activity in _activities)
                      DropdownMenuItem(
                        value: activity.$1,
                        child: Text(_arabic ? activity.$2 : activity.$3),
                      ),
                  ],
                  onChanged: _busy
                      ? null
                      : (value) => setState(() => _activity = value ?? 'NORMAL'),
                ),
              ),
              if (_activity != 'NORMAL') ...[
                Text(
                  tr(
                    'The activity\'s screens and its roles are prepared with the company. Its key is what turns them on.',
                    'شاشات النشاط وأدواره بتتجهز مع إنشاء الشركة، والمفتاح هو اللي بيفعّلها.',
                  ),
                  style: Theme.of(context).textTheme.bodySmall,
                ),
                const SizedBox(height: 8),
                field(
                  _key,
                  tr(
                    'Activity key, if you already have it',
                    'مفتاح النشاط، لو معاك بالفعل',
                  ),
                ),
              ],
              if (_error != null)
                Text(
                  _error!,
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
              if (_done != null) Text(_done!),
              const SizedBox(height: 8),
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: FilledButton(
                  key: const Key('addCompanySubmit'),
                  onPressed: _busy ? null : _submit,
                  child: Text(tr('Add company', 'إضافة الشركة')),
                ),
              ),
              if (_awaitingKey != null) ...[
                const Divider(height: 28),
                Text(
                  tr(
                    'The company is made. Its activity still needs its key.',
                    'الشركة اتعملت. نشاطها لسه محتاج مفتاحه.',
                  ),
                  style: Theme.of(context).textTheme.titleSmall,
                ),
                const SizedBox(height: 4),
                Text(
                  tr(
                    'Send this number to the supplier with the request for the key, then paste the key here.',
                    'ابعت الرقم ده للمورّد مع طلب المفتاح، وبعدها الصق المفتاح هنا.',
                  ),
                  style: Theme.of(context).textTheme.bodySmall,
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: SelectableText(
                        _awaitingKey!.companyId,
                        key: const Key('newCompanyId'),
                        textDirection: TextDirection.ltr,
                        style: const TextStyle(
                          fontFamily: 'monospace',
                          fontSize: 12,
                        ),
                      ),
                    ),
                    IconButton(
                      key: const Key('copyNewCompanyId'),
                      tooltip: tr('Copy company number', 'نسخ رقم الشركة'),
                      icon: const Icon(Icons.copy_rounded, size: 18),
                      onPressed: () => _copyCompanyId(_awaitingKey!.companyId),
                    ),
                  ],
                ),
                field(
                  _key,
                  tr('Activity key', 'مفتاح النشاط'),
                  key: const Key('newCompanyActivityKey'),
                ),
                Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: FilledButton.icon(
                    key: const Key('activateNewCompanyActivity'),
                    onPressed: _busy ? null : _activateNewCompany,
                    icon: const Icon(Icons.key_rounded, size: 18),
                    label: Text(tr('Turn the activity on', 'تفعيل النشاط')),
                  ),
                ),
              ],
            ],
          ],
        ),
      ),
    );
  }
}
