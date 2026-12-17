import 'package:erp_kayan/core/error/app_error_text.dart';
import 'package:erp_kayan/core/error/failure.dart';
import 'package:flutter_test/flutter_test.dart';

/// Wave zero: no English sentence reaches an Arabic screen.
///
/// A refusal code with no reviewed wording used to fall back to the server's
/// own English detail. Now the person reads one generic Arabic sentence that
/// names the problem, says what to do next and says nothing changed, while the
/// English text goes to the log with its code.
final RegExp _latin = RegExp(r'[A-Za-z]');
final RegExp _arabic = RegExp(r'[\u0600-\u06FF]');

void main() {
  test('an unknown code answers in Arabic, never in the server wording', () {
    final text = AppErrorMessageResolver(isArabic: true).resolve(
      const ApiFailure(
        'PrismaClientKnownRequestError: Unique constraint failed on the fields: (`code`)',
        statusCode: 409,
        code: 'SOME_UNWORDED_CODE',
      ),
    );

    final message = text.businessMessage ?? '';
    expect(message, isNotEmpty);
    expect(_arabic.hasMatch(message), isTrue);
    expect(_latin.hasMatch(message), isFalse, reason: 'no Latin letter reaches the screen');
    expect(message, contains('لم يتغير شيء'));
    expect(message, isNot(contains('Prisma')));
    expect(message, isNot(contains('constraint')));
  });

  test('the generic Arabic sentence carries no Latin letter at all', () {
    expect(_arabic.hasMatch(genericRefusalSentence(isArabic: true)), isTrue);
    expect(_latin.hasMatch(genericRefusalSentence(isArabic: true)), isFalse);
  });

  test('a reviewed code keeps its own Arabic sentence', () {
    final text = AppErrorMessageResolver(isArabic: true).resolve(
      const ApiFailure(
        'You cannot approve a write-off you created yourself.',
        statusCode: 400,
        code: 'WRITE_OFF_SELF_APPROVAL',
      ),
    );

    final message = text.businessMessage ?? '';
    expect(message, contains('الفصل بين المهام'));
    expect(message, isNot(genericRefusalSentence(isArabic: true)));
  });

  test('a bilingual code that arrived in English only is not shown as sent', () {
    final text = AppErrorMessageResolver(isArabic: true).resolve(
      const ApiFailure(
        'Not enough stock for this line.',
        statusCode: 400,
        code: 'SALES_SAVE_STOCK_SHORT',
      ),
    );

    final message = text.businessMessage ?? '';
    expect(_latin.hasMatch(message), isFalse);
    expect(_arabic.hasMatch(message), isTrue);
  });

  test('an Arabic sentence that carries an item code is left alone', () {
    final text = AppErrorMessageResolver(isArabic: true).resolve(
      const ApiFailure(
        'الصنف ITEM-12 أقل من المطلوب في هذا السطر / Not enough stock for item ITEM-12 on this line.',
        statusCode: 400,
        code: 'SALES_SAVE_STOCK_SHORT',
      ),
    );

    final message = text.businessMessage ?? '';
    expect(message, contains('ITEM-12'));
    expect(message, contains('الصنف'));
    expect(message, isNot(genericRefusalSentence(isArabic: true)));
  });

  test('the English interface still reads the server sentence', () {
    final text = AppErrorMessageResolver(isArabic: false).resolve(
      const ApiFailure(
        'Nothing to depreciate for 2024-01 - FA-M-1: already depreciated for 2024-01',
        statusCode: 400,
        code: 'SOME_UNWORDED_CODE',
      ),
    );

    expect(text.businessMessage, contains('already depreciated for 2024-01'));
  });

  test('a field refusal with an English reason and an unknown field stays Arabic', () {
    final text = AppErrorMessageResolver(isArabic: true).resolve(
      const ApiFailure('x', statusCode: 400, code: 'VALIDATION_FAILED', fieldErrors: {
        'mysteryField': 'must be a positive number',
      }),
    );

    final message = text.businessMessage ?? '';
    expect(message, isNotEmpty);
    expect(_latin.hasMatch(message), isFalse);
    expect(_arabic.hasMatch(message), isTrue);
  });

  test('describeForScreen answers with the generic Arabic sentence, not English', () {
    final message = describeForScreen(
      const ApiFailure('payload validation failed', statusCode: 400, code: 'UNKNOWN_XYZ'),
      isArabic: true,
    );
    expect(_latin.hasMatch(message), isFalse);
    expect(message, contains('لم يتغير شيء'));
  });
}
