import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../app/theme/design_tokens.dart';
import '../../../../core/error/failure.dart';
import '../../../../core/json/json_utils.dart';
import '../../../../shared/extensions/l10n_extension.dart';
import '../../../../shared/widgets/form_sheet.dart';
import '../../../auth/presentation/providers/auth_providers.dart';
import '../../../common/presentation/screens/module_scaffold.dart';
import 'document_settings_card.dart';

/// Alerts on WhatsApp, and who carries them.
///
/// The provider is the shop's own choice: the local one records the message
/// and sends nothing, so the feature can be switched on and read before
/// anyone buys a business account; the real one needs the shop's sender id and
/// the machine's own token, and says so plainly until it has them.
class WhatsappSettingsCard extends ConsumerWidget {
  const WhatsappSettingsCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final settings = ref.watch(companySettingsProvider).asData?.value;
    bool on(String key) => settings == null || settings[key] != false;
    String value(String key, String fallback) =>
        text(settings ?? const <String, dynamic>{}, key, fallback: fallback);
    final provider = value('whatsappProvider', 'local');
    final senderId = value('whatsappSenderId', '');

    Future<void> save(Map<String, dynamic> body) async {
      try {
        await ref.read(apiClientProvider).patch('/accounting/settings', body: body);
        ref.invalidate(companySettingsProvider);
        if (context.mounted) showMessage(context, l10n.settingsSaved);
      } on Failure catch (error) {
        if (context.mounted) showMessage(context, error, error: true);
      }
    }

    Future<void> editProvider() async {
      await showFormSheet(
        context,
        title: arabic ? 'مزوّد الواتساب' : 'WhatsApp provider',
        submitLabel: l10n.save,
        initial: <String, dynamic>{
          'whatsappProvider': provider,
          'whatsappSenderId': senderId,
        },
        fields: [
          FieldSpec(
            'whatsappProvider',
            arabic ? 'المزوّد' : 'Provider',
            kind: FieldKind.select,
            options: [
              FieldOption('local', arabic ? 'محلي (بيسجل ومش بيبعت)' : 'Local (records, sends nothing)'),
              FieldOption('cloud', arabic ? 'حساب الشركة على واتساب' : "The shop's WhatsApp account"),
            ],
            helper: arabic
                ? 'المحلي بيكتب الرسالة في السجل وخلاص، فتقدر تجرب من غير أي حساب مدفوع.'
                : 'The local one writes the message to the log, so the feature can be tried without a paid account.',
          ),
          FieldSpec(
            'whatsappSenderId',
            arabic ? 'معرّف المرسل' : 'Sender id',
            maxLength: 64,
            nullWhenEmpty: true,
            helper: arabic
                ? 'رقم المرسل من حساب واتساب للأعمال. مطلوب للمزوّد الحقيقي بس.'
                : 'The sender id from the business account. Only the real provider needs it.',
          ),
        ],
        onSubmit: (values) async {
          await save(<String, dynamic>{
            'whatsappProvider': text(values, 'whatsappProvider').trim(),
            'whatsappSenderId': text(values, 'whatsappSenderId').trim(),
          });
        },
      );
    }

    Future<void> sendTest() async {
      String? phone;
      await showFormSheet(
        context,
        title: arabic ? 'رسالة تجريبية' : 'A test message',
        submitLabel: arabic ? 'إرسال' : 'Send',
        fields: [
          FieldSpec(
            'phone',
            arabic ? 'رقم الموبايل' : 'Mobile number',
            required: true,
            maxLength: 40,
            helper: arabic
                ? 'بصيغة الدولة، مثل 201000000000.'
                : 'With the country code, such as 201000000000.',
          ),
        ],
        onSubmit: (values) async {
          phone = text(values, 'phone').trim();
        },
      );
      if (phone == null || phone!.isEmpty || !context.mounted) return;
      try {
        final result = await ref.read(apiClientProvider).post(
          '/whatsapp/test',
          body: {'phone': phone},
        );
        final sent = result['queued'] == true;
        if (!context.mounted) return;
        showMessage(
          context,
          sent
              ? (arabic ? 'اتسجلت الرسالة التجريبية.' : 'The test message was recorded.')
              : '${arabic ? 'الرسالة ما اتبعتتش' : 'The message was not sent'}: '
                  '${text(result, 'reason')}',
          error: !sent,
        );
      } on Failure catch (error) {
        if (context.mounted) showMessage(context, error, error: true);
      }
    }

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.chat_outlined, color: theme.colorScheme.primary),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    arabic ? 'تنبيهات واتساب للموظفين' : 'WhatsApp alerts to employees',
                    style: theme.textTheme.titleMedium,
                  ),
                ),
                TextButton.icon(
                  onPressed: editProvider,
                  icon: const Icon(Icons.tune, size: 18),
                  label: Text(arabic ? 'المزوّد' : 'Provider'),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.xs),
            Text(
              arabic
                  ? 'التنبيهات المهمة اللي بتظهر في المركز بتتبعت كمان على واتساب لكل موظف نشط مسجل رقمه. كل رسالة بتتسجل قبل ما تتبعت، والسجل بيقول اتبعتت ولا لأ وعن طريق مين.'
                  : 'The important alerts in the centre also go out on WhatsApp to every active employee who has a number. Each message is written down before it is sent, and the log says whether it went and through whom.',
              style: theme.textTheme.bodySmall,
            ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(arabic ? 'تفعيل تنبيهات واتساب' : 'WhatsApp alerts on'),
              subtitle: Text(
                arabic
                    ? 'المفتاح الرئيسي. ملاحظات المعلومات بس ما بتتبعتش على الموبايل.'
                    : 'The master switch. Notes that are only informational never reach a phone.',
                style: theme.textTheme.bodySmall,
              ),
              value: on('whatsappEmployeeAlertsEnabled'),
              onChanged: (value) =>
                  save(<String, dynamic>{'whatsappEmployeeAlertsEnabled': value}),
            ),
            Row(
              children: [
                Expanded(
                  child: Text(
                    '${arabic ? 'المزوّد' : 'Provider'}: '
                    '${provider == 'cloud' ? (arabic ? 'حساب الشركة' : 'the shop account') : (arabic ? 'محلي' : 'local')}'
                    '${senderId.isEmpty ? '' : ' · ${arabic ? 'المرسل' : 'sender'} $senderId'}',
                    style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline),
                  ),
                ),
                TextButton.icon(
                  onPressed: sendTest,
                  icon: const Icon(Icons.send_outlined, size: 18),
                  label: Text(arabic ? 'رسالة تجريبية' : 'Test message'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
