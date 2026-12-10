import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// آخر محاولة إرسال من الكاشير للمكتب: وقتها، ونجحت ولا لأ، والسبب لو فشلت.
///
/// بتتحفظ على جهاز الكاشير نفسه، مش مقروءة من المكتب: المحاولة اللي تهم أكتر
/// هي اللي ماوصلتش أصلاً، والمكتب مايقدرش يبلّغ عن طلب مااستلمهوش.
class PosSendAttempt {
  const PosSendAttempt({required this.at, required this.ok, this.reason});

  final DateTime at;
  final bool ok;
  final String? reason;

  Map<String, dynamic> toJson() => {
    'at': at.toIso8601String(),
    'ok': ok,
    if (reason != null && reason!.trim().isNotEmpty) 'reason': reason!.trim(),
  };

  static PosSendAttempt? fromJson(Object? json) {
    if (json is! Map) return null;
    final at = DateTime.tryParse('${json['at'] ?? ''}');
    if (at == null) return null;
    final reason = '${json['reason'] ?? ''}'.trim();
    return PosSendAttempt(
      at: at,
      ok: json['ok'] == true,
      reason: reason.isEmpty ? null : reason,
    );
  }
}

/// مكان حفظ آخر محاولة. الواجهة صغيرة عشان الاختبار يشتغل من غير جهاز.
abstract class PosSendAttemptStore {
  Future<PosSendAttempt?> read();
  Future<void> write(PosSendAttempt attempt);
}

/// التخزين الحقيقي على جهاز الكاشير: بيفضل بعد ما البرنامج يتقفل ويتفتح.
class PrefsPosSendAttemptStore implements PosSendAttemptStore {
  const PrefsPosSendAttemptStore();

  static const _key = 'posLastSendAttempt';

  @override
  Future<PosSendAttempt?> read() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_key);
      if (raw == null || raw.isEmpty) return null;
      return PosSendAttempt.fromJson(jsonDecode(raw));
    } catch (error) {
      // السطر الحالي في الشاشة لسه بيقول الحقيقة، بس الفشل بيتسجل مش بيتبلع.
      debugPrint('POS LAST SEND: قراءة آخر محاولة إرسال فشلت: $error');
      return null;
    }
  }

  @override
  Future<void> write(PosSendAttempt attempt) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_key, jsonEncode(attempt.toJson()));
    } catch (error) {
      debugPrint('POS LAST SEND: حفظ آخر محاولة إرسال فشل: $error');
    }
  }
}

/// السطر اللي بيتعرض على الشاشة: «آخر محاولة إرسال: 10:30 / نجحت»
/// أو «… / فشلت — السبب»، و«لسه ماحصلتش» قبل أول محاولة.
String posLastSendLine(PosSendAttempt? attempt) {
  if (attempt == null) return 'آخر محاولة إرسال: لسه ماحصلتش';
  String two(int value) => value.toString().padLeft(2, '0');
  final at = '${two(attempt.at.hour)}:${two(attempt.at.minute)}';
  if (attempt.ok) return 'آخر محاولة إرسال: $at / نجحت';
  final reason = (attempt.reason ?? '').trim();
  return 'آخر محاولة إرسال: $at / فشلت — ${reason.isEmpty ? 'من غير سبب مسجل' : reason}';
}
