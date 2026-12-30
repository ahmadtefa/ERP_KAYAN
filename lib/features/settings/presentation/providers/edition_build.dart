/// What this program was built as, before anyone has signed in.
///
/// The edition itself comes from the server, per company (see
/// `edition_provider.dart`). But the sign-in screen is drawn before there is a
/// company to ask, and a program built as the farm must not introduce itself as
/// the plain core on the way in. The build passes this define, and nothing else
/// in the app reads it.
library;

const String _editionDefine = String.fromEnvironment(
  'APP_EDITION',
  defaultValue: '',
);

/// True in a build made for the farm (`--dart-define=APP_EDITION=AGRICULTURE`).
const bool builtAsAgriculture = _editionDefine == 'AGRICULTURE';
