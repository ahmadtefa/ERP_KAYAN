import 'package:flutter/material.dart';

/// The line under a paged list: how many rows are shown out of how many exist,
/// and a button that reads the next page.
class LoadMoreBar extends StatefulWidget {
  const LoadMoreBar({
    super.key,
    required this.shown,
    required this.total,
    required this.onLoadMore,
    required this.arabic,
  });

  final int shown;
  final int? total;
  final Future<void> Function() onLoadMore;
  final bool arabic;

  @override
  State<LoadMoreBar> createState() => _LoadMoreBarState();
}

class _LoadMoreBarState extends State<LoadMoreBar> {
  bool _busy = false;

  Future<void> _press() async {
    setState(() => _busy = true);
    try {
      await widget.onLoadMore();
    } catch (_) {
      // The rows already on screen stay; the person can press again.
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              widget.arabic
                  ? 'تعذر تحميل المزيد من السجلات. تحقق من الاتصال ثم اضغط «عرض المزيد» مرة أخرى.'
                  : 'The next records could not be loaded. Check the connection and press Show more again.',
            ),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final total = widget.total;
    final text = widget.arabic
        ? (total == null ? 'المعروض ${widget.shown} سجلًا' : 'المعروض ${widget.shown} من $total سجلًا')
        : (total == null ? 'Showing ${widget.shown} records' : 'Showing ${widget.shown} of $total records');
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 12),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Text(text, style: Theme.of(context).textTheme.bodySmall),
          const SizedBox(width: 12),
          OutlinedButton(
            key: const ValueKey('load-more'),
            onPressed: _busy ? null : _press,
            child: Text(
              _busy
                  ? (widget.arabic ? 'جارٍ التحميل…' : 'Loading…')
                  : (widget.arabic ? 'عرض المزيد' : 'Show more'),
            ),
          ),
        ],
      ),
    );
  }
}
