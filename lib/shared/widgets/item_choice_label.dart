import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../../features/inventory/presentation/widgets/item_picture.dart';

/// An item as one line: "code — name", with its picture.
///
/// The same label is used inside an item dropdown's menu and in the field once
/// the menu closes, so a name never shortens when the list does. A long name
/// wraps onto a second line instead of being cut, and the whole line stays one
/// hover away for the names that still do not fit.
class ItemChoiceLabel extends StatelessWidget {
  const ItemChoiceLabel({
    super.key,
    required this.code,
    required this.name,
    this.picture,
    this.maxLines = 2,
  });

  final String code;
  final String name;
  final Uint8List? picture;
  final int maxLines;

  @override
  Widget build(BuildContext context) {
    final label = code.isEmpty ? name : '$code — $name';
    return Tooltip(
      message: label,
      waitDuration: const Duration(milliseconds: 600),
      child: Row(
        children: [
          ItemThumbnail(bytes: picture, size: 24),
          const SizedBox(width: 8),
          Flexible(
            child: Text(
              label,
              maxLines: maxLines,
              softWrap: true,
              overflow: TextOverflow.ellipsis,
            ),
          ),
        ],
      ),
    );
  }
}
