# What a push has to pass

`.githooks/pre-push` runs two gates. Each one exists because the thing it checks
reached a build before it was a gate.

Enable it once per clone:

    git config core.hooksPath .githooks

## 1. English text a person can read, with no Arabic beside it

`tool/english_ui` reads the parsed Dart tree (not a pattern) and reports every
English string a person can read that has no Arabic beside it: a widget position,
a message handed to `DownloadFailure` / `ValidationFailure` / `ServerFailure` /
`NetworkFailure` / `ApiFailure`, a `FieldSpec` label, or a startup-screen status.
The English half of a deliberate pair — `[عربي, إنجليزي]`, `tr('English', 'عربي')`,
`عربي ? '…' : 'English'` — is not a defect and does not count.

`visibleBaseline` in `tool/english_ui/bin/find_english_ui.dart` is **0**: the
program has no such text left. It does not go up. Translate what you add, or put
the Arabic beside it the way the rest of the program does.

## 2. desloppify's mechanical score

`desloppify scan` runs, and its `objective_score` must not fall below the number
in `tool/quality-floor.txt` (KAYAN: 91.1). The floor is a floor, not a target: it
moves up when the score does, and a commit that lowers it says why in its message.

The scan's findings are reviewed, not obeyed. On 20 December 2026 the security
dimension reported 11 findings in KAYAN and 7 in Almarwa Lite; all of them were
key names (`auth.access_token`), domain-separation suffixes, the ESM
`new Function('m', 'return import(m)')` trick in a CJS entry point, and
`innerHTML` writes whose values are escaped. None was a leak. A finding is a
question, and the answer is written down before anything is changed.

## What is not here

The scan takes about fifteen seconds, so it runs on every push. Anything slower
(Flutter analyze, the test suites, the desktop builds) stays in CI, where it can
run on a machine that has the SDK and the time.
