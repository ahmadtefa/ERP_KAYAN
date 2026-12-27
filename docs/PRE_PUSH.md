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

## Where the two gates actually run

Both are gates, not advice, and neither can be skipped by a push:

* **The English-text check** runs in CI, in the Flutter Web and Linux desktop
  jobs (`dart run bin/find_english_ui.dart ../../lib`), and a non-zero exit
  fails the job. It does not run locally on a machine with no Dart SDK, and the
  hook prints that it was skipped rather than pretending it passed. CI is the
  substitute on purpose: installing a whole Flutter SDK on a repair box to run
  one finder costs far more than the check is worth, and the same finder runs
  on the runner with every dispatched run.
* **desloppify's floor** runs in the hook, and in this environment the hook has
  to be reached past the harness's own `core.hooksPath=/dev/null`:

      PATH="$HOME/.local/bin:$PATH" env -u GIT_CONFIG_PARAMETERS git push ...

  The package needs Python 3.11+; `~/.local/bin/desloppify` points at the 3.12
  interpreter that has it, so the gate runs the same command everywhere.
* **`flutter analyze` is fatal for warnings and errors** in both jobs
  (`--fatal-warnings`), so a new warning fails the run rather than sitting in
  the log.

The full CI suite is `workflow_dispatch` only - it builds the API, migrates
real PostgreSQL databases and builds the Windows Setup - so a push does not
start it by itself. Every push is followed by a dispatch, and a run is the gate
when it is dispatched: only green counts.

## What is not here

The scan takes about fifteen seconds, so it runs on every push. Anything slower
(Flutter analyze, the test suites, the desktop builds) stays in CI, where it can
run on a machine that has the SDK and the time.
