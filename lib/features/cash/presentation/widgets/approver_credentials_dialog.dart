import 'package:flutter/material.dart';

import '../../../../shared/extensions/l10n_extension.dart';

/// The credentials of the person approving a receipt or payment.
typedef ApproverCredentials = ({String username, String password});

/// Asks for the approver's own username and password on this device.
///
/// A voucher its creator cannot approve waits for someone else: the manager or
/// the owner signs in here, on the same device, and the approval is theirs
/// (409 row 142: «الاعتماد بموافقة المسؤول أو صاحب المحل على نفس الجهاز ببياناته»).
Future<ApproverCredentials?> showApproverCredentialsDialog(BuildContext context) {
  return showDialog<ApproverCredentials>(
    context: context,
    builder: (_) => const _ApproverCredentialsDialog(),
  );
}

class _ApproverCredentialsDialog extends StatefulWidget {
  const _ApproverCredentialsDialog();

  @override
  State<_ApproverCredentialsDialog> createState() => _ApproverCredentialsDialogState();
}

class _ApproverCredentialsDialogState extends State<_ApproverCredentialsDialog> {
  final _formKey = GlobalKey<FormState>();
  final _username = TextEditingController();
  final _password = TextEditingController();
  bool _obscure = true;

  @override
  void dispose() {
    _username.dispose();
    _password.dispose();
    super.dispose();
  }

  void _submit() {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    Navigator.of(context).pop((
      username: _username.text.trim(),
      password: _password.text,
    ));
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final isArabic = Localizations.localeOf(context).languageCode == 'ar';
    return AlertDialog(
      title: Text(isArabic ? 'اعتماد السند' : 'Approve the voucher'),
      content: Form(
        key: _formKey,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              isArabic
                  ? 'الاعتماد بموافقة المسؤول أو صاحب المحل على نفس الجهاز ببياناته.'
                  : 'Approved by the manager or the owner, on this device, with their own credentials.',
            ),
            const SizedBox(height: 12),
            TextFormField(
              key: const ValueKey('approver-username'),
              controller: _username,
              autofocus: true,
              decoration: InputDecoration(labelText: l10n.username),
              validator: (value) =>
                  (value ?? '').trim().isEmpty ? l10n.usernameRequired : null,
            ),
            TextFormField(
              key: const ValueKey('approver-password'),
              controller: _password,
              obscureText: _obscure,
              decoration: InputDecoration(
                labelText: l10n.password,
                suffixIcon: IconButton(
                  icon: Icon(_obscure ? Icons.visibility_outlined : Icons.visibility_off_outlined),
                  onPressed: () => setState(() => _obscure = !_obscure),
                ),
              ),
              onFieldSubmitted: (_) => _submit(),
              validator: (value) =>
                  (value ?? '').isEmpty ? l10n.passwordRequired : null,
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l10n.cancel),
        ),
        FilledButton(
          key: const ValueKey('approver-submit'),
          onPressed: _submit,
          child: Text(isArabic ? 'اعتماد' : 'Approve'),
        ),
      ],
    );
  }
}
