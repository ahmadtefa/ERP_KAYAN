/// Turns whatever an error carries into a line that is safe to log.
///
/// A `DioException` holds the request options, and a refresh call carries the
/// refresh token in its body, so logging `$error` writes a working token into
/// the log file. Everything that reaches the log goes through here first: the
/// sensitive values are masked, the rest of the sentence is kept, and the line
/// is cut short so a whole response body never lands in the log.
library;

/// Keys whose value is never written, wherever they appear in a map.
const Set<String> _sensitiveKeyParts = <String>{
  'token',
  'password',
  'passcode',
  'secret',
  'authorization',
  'cookie',
  'apikey',
  'api_key',
  'pin',
  'cvv',
  'otp',
};

const String _mask = '***';

bool _isSensitiveKey(String key) {
  final lower = key.toLowerCase();
  return _sensitiveKeyParts.any(lower.contains);
}

/// Masks the `"key":"value"` pairs of a JSON-looking string and any bearer
/// credential, so a body that reached an exception cannot carry a token out.
String _redactText(String text) {
  var out = text.replaceAllMapped(
    RegExp(r'(Bearer\s+)[A-Za-z0-9\-._~+/=]{4,}', caseSensitive: false),
    (match) => '${match.group(1)}$_mask',
  );
  out = out.replaceAllMapped(
    RegExp(
      r'("([A-Za-z_]*(?:token|password|passcode|secret|authorization|apikey|api_key|pin|cvv|otp)[A-Za-z_]*)"\s*:\s*)"[^"]*"',
      caseSensitive: false,
    ),
    (match) => '${match.group(1)}"$_mask"',
  );
  out = out.replaceAllMapped(
    RegExp(
      r'((?:token|password|passcode|secret|authorization|apikey|api_key|pin|cvv|otp)[A-Za-z_]*=)[^&\s,}]+',
      caseSensitive: false,
    ),
    (match) => '${match.group(1)}$_mask',
  );
  return out;
}

/// The line to log for [value]: maps lose their sensitive values, text loses
/// its credentials, and the result never exceeds [maxLength] characters.
String redactForLog(Object? value, {int maxLength = 600}) {
  final String raw;
  if (value == null) {
    raw = 'null';
  } else if (value is Map) {
    raw = value.entries
        .map(
          (entry) => _isSensitiveKey('${entry.key}')
              ? '${entry.key}: $_mask'
              : '${entry.key}: ${redactForLog(entry.value, maxLength: maxLength)}',
        )
        .join(', ');
  } else if (value is Iterable) {
    raw = value.map((item) => redactForLog(item, maxLength: maxLength)).join(', ');
  } else {
    raw = _redactText('$value');
  }
  if (raw.length <= maxLength) return raw;
  return '${raw.substring(0, maxLength)}…';
}
