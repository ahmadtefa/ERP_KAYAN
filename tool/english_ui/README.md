# English text with no Arabic beside it

The program is Arabic, and most of its text is bilingual on purpose: `[عربي, إنجليزي]`
pairs in `core/error/`, `tr('English', 'عربي')`, `عربي ? '…' : 'English'`. Those are
not defects. A defect is an English sentence a person can read with no Arabic beside
it: an error dialog, a button, a screen title.

A regular-expression sweep cannot tell those apart. It counts the English half of a
deliberate pair as a defect, and it misses the English that is the else branch of a
conditional three lines down. This reads the parsed Dart tree instead.

    cd tool/english_ui
    dart pub get
    dart run bin/find_english_ui.dart ../../lib
    dart run bin/find_english_ui.dart ../../lib --json

It prints every lone English literal with its file, line, the widget position it sits
in and the call that displays it, then compares the number a person can actually read
(widget positions plus the failure types the error dialog and the startup screen use)
with `visibleBaseline`. The baseline only ever comes down: translate a message, lower
the number. Raising it is how this check would stop meaning anything.

The package is separate from the app so that a source-reading check does not pin the
program's own parser version. CI runs it right before `flutter analyze`.
