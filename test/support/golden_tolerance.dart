import 'package:flutter/foundation.dart';

import 'package:flutter_test/flutter_test.dart';

/// A comparator that forgives the handful of pixels a font rasteriser may draw
/// differently between two runs of the same code, and nothing else: a changed
/// table, a changed total or a changed sentence moves far more of the picture
/// than this allows.
class NearEnoughComparator extends LocalFileComparator {
  NearEnoughComparator(super.testFile);

  /// A twentieth of one percent of the picture.
  static const double allowedDiff = 0.0005;

  @override
  Future<bool> compare(List<int> imageBytes, Uri golden) async {
    final result = await GoldenFileComparator.compareLists(
      imageBytes is Uint8List ? imageBytes : Uint8List.fromList(imageBytes),
      await getGoldenBytes(golden),
    );
    if (result.passed || result.diffPercent <= allowedDiff) {
      result.dispose();
      return true;
    }
    final error = await generateFailureOutput(result, golden, basedir);
    result.dispose();
    throw FlutterError(error);
  }
}

/// Makes every golden in [testFilePath] tolerate the rasteriser's own noise.
void allowNearEnoughGoldens(String testFilePath) {
  goldenFileComparator = NearEnoughComparator(Uri.parse(testFilePath));
}
