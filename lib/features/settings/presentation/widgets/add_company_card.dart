import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../shared/widgets/app_error_dialog.dart';
import '../../../auth/presentation/providers/auth_providers.dart';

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
  bool _busy = false;
  bool _open = false;
  String? _error;
  String? _done;

  bool get _arabic => Localizations.localeOf(context).languageCode == 'ar';
  String tr(String en, String ar) => _arabic ? ar : en;

  @override
  void dispose() {
    for (final c in [_code, _nameAr, _nameEn, _admin, _password, _confirm]) {
      c.dispose();
    }
    super.dispose();
  }

  /// The shop's activity, if one was picked: the ready catalogue of that
  /// activity is loaded once by the server as the company is made.
  String? _activity;

  static const _activities = <(String, String, String)>[
    ('GROCERY', 'بقالة', 'Grocery'),
    ('CLOTHING', 'ملابس وأحذية', 'Clothing and shoes'),
    ('AUTO_PARTS', 'قطع غيار سيارات', 'Car spare parts'),
    ('HOUSEHOLD', 'أدوات منزلية', 'Household goods'),
    ('BUILDING', 'مواد بناء', 'Building materials'),
    ('PHARMACY', 'صيدلية', 'Pharmacy'),
    ('OFFICE', 'مستلزمات مكتبية', 'Office supplies'),
    ('ELECTRICAL', 'أجهزة كهربائية', 'Electrical appliances'),
  ];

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
      await ref
          .read(apiClientProvider)
          .post(
            '/companies',
            body: {
              'companyCode': code,
              'companyNameAr': _nameAr.text.trim(),
              'companyNameEn': _nameEn.text.trim(),
              'adminUsername': _admin.text.trim(),
              'adminPassword': password,
              if (_activity != null) 'activity': _activity,
            },
          );
      if (!mounted) return;
      setState(() {
        _done = tr(
          'The company was added. Sign in with its company code ($code) and its administrator.',
          'تمت إضافة الشركة. سجّل الدخول برمز الشركة ($code) وحساب مديرها.',
        );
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
      });
    } catch (e) {
      if (mounted) setState(() => _error = presentErrorText(context, e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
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
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: DropdownButtonFormField<String>(
                  key: const Key('addCompanyActivity'),
                  initialValue: _activity,
                  decoration: InputDecoration(
                    labelText: tr(
                      'The shop activity (loads its ready items)',
                      'نشاط المحل (بيحمّل أصنافه الجاهزة)',
                    ),
                    border: const OutlineInputBorder(),
                  ),
                  items: [
                    for (final (id, nameAr, nameEn) in _activities)
                      DropdownMenuItem(
                        value: id,
                        child: Text(
                          Localizations.localeOf(context).languageCode == 'ar'
                              ? nameAr
                              : nameEn,
                        ),
                      ),
                  ],
                  onChanged: _busy
                      ? null
                      : (value) => setState(() => _activity = value),
                ),
              ),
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
            ],
          ],
        ),
      ),
    );
  }
}
