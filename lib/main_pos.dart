import 'package:flutter/material.dart';

import 'pos/app/pos_app.dart';

/// The cashier program. Run it with `flutter run -t lib/main_pos.dart`.
///
/// It is a separate entry point on purpose: the KAYAN application's own
/// `main.dart` does not reference the till at all.
void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const PosApp());
}
