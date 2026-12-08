import 'package:flutter/foundation.dart';

/// How far the start of the program's own API server has got.
///
/// A fresh installation spends minutes preparing its database before the first
/// screen appears, and a window with only a spinner on it looks like a crash -
/// people close it. Each stage below is a real step of the start, in order, so
/// the waiting screen can say which one is running and how many are left
/// instead of asking a person to guess.
enum BackendStartupStage {
  /// Asking the database whether it is up and answering.
  checkingDatabase(1, 'التحقق من قاعدة البيانات', 'checking the database'),

  /// Creating the schema the program needs, or bringing it up to date.
  preparingDatabase(2, 'تجهيز قاعدة البيانات', 'preparing the database'),

  /// Starting the API server and waiting for it to answer.
  startingServer(3, 'تشغيل الخادم', 'starting the server'),

  /// The server answered; the program takes over.
  ready(3, 'تم', 'ready');

  const BackendStartupStage(this.step, this.arabic, this.english);

  /// Which of the steps this is, counting from one.
  final int step;

  final String arabic;
  final String english;
}

/// How many steps the start has in total.
const int backendStartupStepCount = 3;

/// The step the start is on, written by the start and read by the screen that
/// shows the wait. It is a single value for the whole program because only one
/// server is started per window.
final ValueNotifier<BackendStartupStage> backendStartupStage =
    ValueNotifier<BackendStartupStage>(BackendStartupStage.checkingDatabase);

/// Records the step that is running now.
void reportBackendStartupStage(BackendStartupStage stage) {
  if (backendStartupStage.value != stage) {
    backendStartupStage.value = stage;
  }
}
