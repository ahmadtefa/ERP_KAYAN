/// Build identity embedded by the supported Windows build pipeline.
///
/// Development builds may intentionally leave the commit as `unknown`; a
/// shipped binary should carry the exact Git revision and dirty-tree marker so
/// the About screen can distinguish the Flutter executable from the API it
/// actually started.
abstract final class AppBuildInfo {
  static const version = String.fromEnvironment(
    'KAYAN_APP_VERSION',
    defaultValue: '1.0.0+1',
  );
  static const sourceCommit = String.fromEnvironment(
    'KAYAN_SOURCE_COMMIT',
    defaultValue: 'unknown',
  );
  static const sourceDirty = String.fromEnvironment(
    'KAYAN_SOURCE_DIRTY',
    defaultValue: 'unknown',
  );

  /// The one edition this program is, when it is one edition and nothing else.
  ///
  /// Empty in the plain core. The farm build passes `AGRICULTURE` and its
  /// server is started with `KAYAN_EDITION=AGRICULTURE_ONLY`, which is the one
  /// thing that turns the core into the farm program - see
  /// `backend/src/common/settings/edition-build.ts`.
  static const edition = String.fromEnvironment(
    'APP_EDITION',
    defaultValue: '',
  );
}
