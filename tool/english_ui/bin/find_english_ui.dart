/// Finds English text in the KAYAN UI that has no Arabic beside it.
///
/// The program is written in Arabic, and most of its text is bilingual on
/// purpose: `[عربي, إنجليزي]` pairs, `tr('English', 'عربي')`, `عربي ? '…' : 'English'`.
/// Those are not defects. A defect is an English sentence a person can read
/// with no Arabic beside it - an error dialog, a button, a screen title.
///
/// A regular-expression sweep cannot tell those apart: it counts the English
/// half of a deliberate pair as a defect, and it misses the English that is the
/// else branch of a conditional three lines down. So this reads the parsed Dart
/// tree instead: for every string literal it looks at the expression the literal
/// sits in, and at the widget or call that displays it.
///
/// Usage:
///   dart run bin/find_english_ui.dart ../../lib
///   dart run bin/find_english_ui.dart ../../lib --json
///
/// Exit code 1 when the number of user-visible lone English strings is above
/// [visibleBaseline]. The baseline comes down as waves land; it never goes up,
/// so a new English message a person can read fails the build instead of
/// shipping.

import 'dart:convert';
import 'dart:io';
import 'package:analyzer/dart/analysis/utilities.dart';
import 'package:analyzer/dart/ast/ast.dart';
import 'package:analyzer/dart/ast/visitor.dart';

final _arabic = RegExp(r'[\u0600-\u06FF]');
final _latin = RegExp(r'[A-Za-z]');
final _prose = RegExp(r"^[A-Za-z][A-Za-z0-9 ,.'’()\-/%:!?+&]*$");
const _brand = {'KAYAN ERP', 'KAYAN file', 'KAYAN', 'PostgreSQL backup', 'Supported files'};

/// An error code or a file-format name is not a sentence: `Prisma P1000` is a
/// code the log carries, and `Excel` is the format on an export button. Neither
/// is English text a person has to read, so neither counts as a defect.
final _code = RegExp(r'^[A-Za-z]+ [A-Z]\d+$');
const _formatNames = {'Excel', 'CSV', 'PDF', 'JSON', 'XML', 'SQL'};
const _uiNames = {
  'Text', 'SelectableText', 'label', 'labelText', 'hintText', 'helperText',
  'errorText', 'tooltip', 'title', 'content', 'message', 'subtitle', 'caption',
  'prefixText', 'suffixText', 'semanticLabel', 'tabLabel', 'header',
};

bool isProse(String v) {
  final s = v.trim();
  if (s.isEmpty || s.contains(r'$') || _arabic.hasMatch(s)) return false;
  if (_brand.contains(s) || _formatNames.contains(s) || _code.hasMatch(s)) return false;
  if (!_prose.hasMatch(s)) return false;
  if (_latin.allMatches(s).length < 3) return false;
  final capitalised = RegExp(r'^[A-Z][A-Za-z]{2,}$').hasMatch(s);
  if (!s.contains(' ') && !capitalised) return false;
  if (RegExp(r'^[A-Z]{2,}$').hasMatch(s)) return false;
  if (RegExp(r'\.(png|jpg|jpeg|ttf|json|pdf|dart|svg|gif|db|exe|sql)$', caseSensitive: false).hasMatch(s)) return false;
  return true;
}

/// Every string literal the expression contains, so a pair counts wherever it
/// sits inside the same expression: `tr('en','ar')`, `['ar','en']`,
/// `cond ? 'ar' : 'en'`.
bool hasArabic(AstNode node) {
  var found = false;
  node.accept(_ArabicFinder(() => found = true));
  return found;
}

class _ArabicFinder extends RecursiveAstVisitor<void> {
  _ArabicFinder(this.hit);
  final void Function() hit;
  @override
  void visitSimpleStringLiteral(SimpleStringLiteral node) {
    if (_arabic.hasMatch(node.value)) hit();
  }
}

/// The UI position this literal is displayed in, if any.
String? uiPosition(SimpleStringLiteral node) {
  AstNode? child = node;
  AstNode? parent = node.parent;
  var depth = 0;
  while (parent != null && depth < 6) {
    if (parent is NamedArgument && _uiNames.contains(parent.name.lexeme)) {
      return parent.name.lexeme;
    }
    if (parent is InstanceCreationExpression) {
      final name = parent.constructorName.type.name.lexeme;
      if (name == 'Text' || name == 'SelectableText' || name.endsWith('Button') || name.contains('Dialog') || name == 'SnackBar' || name == 'Tooltip' || name == 'AppBar' || name == 'Tab') {
        return name;
      }
    }
    child = parent;
    parent = parent.parent;
    depth++;
  }
  return null;
}

/// Strings that reach a person: a widget position, or a message passed to one of
/// the failure types the error dialog reads, or the startup screen's own status.
const _visibleOwners = {
  'ApiFailure',
  'FieldSpec',
  'DownloadFailure',
  'ValidationFailure',
  'ServerFailure',
  'NetworkFailure',
  'LocalBackendStatus.failed',
};

/// Pinned: the number of user-visible lone English strings at the time this
/// check was added. Each wave of translation lowers it. It must never be raised.
const visibleBaseline = 0;

bool isVisible(Map<String, Object?> row) =>
    row['position'] != null || _visibleOwners.contains(row['owner']);

void main(List<String> args) {
  final root = Directory(args.isEmpty ? 'lib' : args.first);
  final out = <Map<String, Object?>>[];
  final files = root.listSync(recursive: true).whereType<File>().where((f) => f.path.endsWith('.dart')).where((f) => !f.path.contains('/l10n/'));
  var parsed = 0;
  for (final file in files) {
    final source = file.readAsStringSync();
    final result = parseString(content: source, path: file.path, throwIfDiagnostics: false);
    parsed++;
    final collector = _Collector(file.path, source);
    result.unit.accept(collector);
    out.addAll(collector.rows);
  }
  final lone = out.where((r) => r['lone'] == true).toList();
  final byPos = <String, int>{};
  for (final r in lone) {
    final p = (r['position'] as String?) ?? 'other';
    byPos[p] = (byPos[p] ?? 0) + 1;
  }
  final visible = lone.where(isVisible).toList();
  if (args.contains('--json')) {
    stdout.writeln(const JsonEncoder.withIndent('  ').convert({
      'files_parsed': parsed,
      'english_prose_literals': out.length,
      'bilingual_by_design': out.length - lone.length,
      'lone_english': lone.length,
      'lone_visible': visible.length,
      'visible_baseline': visibleBaseline,
      'rows': lone.map((r) => {
            'file': r['file'],
            'line': r['line'],
            'text': r['text'],
            'position': r['position'],
            'owner': r['owner'],
          }).toList(),
    }));
  } else {
  stdout.writeln('files parsed: $parsed');
  stdout.writeln('english prose literals: ${out.length}');
  stdout.writeln('with an arabic sibling (bilingual by design): ${out.length - lone.length}');
  stdout.writeln('LONE english (no arabic in the same expression): ${lone.length}');
  stdout.writeln('lone in a UI position: ${lone.where((r) => r['position'] != null).length}');
  for (final e in (byPos.entries.toList()..sort((a, b) => b.value.compareTo(a.value)))) {
    stdout.writeln('  $e');
  }
  stdout.writeln('LONE english a person can read: ${visible.length} (baseline $visibleBaseline)');
  for (final r in lone) {
    stdout.writeln('${r['file']}:${r['line']}:${r['col']}\t${r['position'] ?? '-'}\t${r['owner'] ?? '-'}\t${r['text']}');
  }
  }
  if (visible.length > visibleBaseline) {
    stderr.writeln('English text with no Arabic beside it went up: ${visible.length} > $visibleBaseline.');
    stderr.writeln('Translate it, or put the Arabic beside it the way the rest of the program does.');
    exitCode = 1;
  }
}

class _Collector extends RecursiveAstVisitor<void> {
  _Collector(this.path, this.source);
  final String path;
  final String source;
  final rows = <Map<String, Object?>>[];

  @override
  void visitSimpleStringLiteral(SimpleStringLiteral node) {
    if (!isProse(node.value)) return;
    // Bilingual by design when any expression the literal sits in also holds
    // Arabic: a `[ar, en]` pair, a `tr(en, ar)` call, a `cond ? ar : en`.
    AstNode? scope = node.parent;
    var depth = 0;
    var paired = false;
    while (scope != null && depth < 4) {
      if (scope is ArgumentList || scope is ListLiteral || scope is ConditionalExpression || scope is SetOrMapLiteral) {
        if (hasArabic(scope)) { paired = true; break; }
      }
      scope = scope.parent;
      depth++;
    }
    final pos = uiPosition(node);
    final owner = _owner(node);
    final loc = node.offset;
    rows.add({
      'file': path,
      'line': _line(node),
      'col': _col(node),
      'text': node.value,
      'position': pos,
      'owner': owner,
      'lone': !paired,
      'offset': loc,
    });
    super.visitSimpleStringLiteral(node);
  }

  /// The call or constructor this literal is an argument of, so a message that
  /// reaches a person (ApiFailure, ValidationFailure, showAppError) can be told
  /// from one that only ever reaches a log (StateError, ArgumentError).
  String? _owner(AstNode node) {
    AstNode? p = node.parent;
    var depth = 0;
    while (p != null && depth < 4) {
      if (p is InstanceCreationExpression) return p.constructorName.type.name.lexeme;
      if (p is MethodInvocation) {
        final target = p.target?.toSource();
        final name = p.methodName.name;
        return target == null ? name : '$target.$name';
      }
      if (p is FunctionExpressionInvocation) return p.function.toSource();
      p = p.parent;
      depth++;
    }
    return null;
  }

  int _line(AstNode node) {
    var line = 1;
    for (var i = 0; i < node.offset && i < source.length; i++) {
      if (source.codeUnitAt(i) == 10) line++;
    }
    return line;
  }

  int _col(AstNode node) {
    var last = -1;
    for (var i = 0; i < node.offset && i < source.length; i++) {
      if (source.codeUnitAt(i) == 10) last = i;
    }
    return node.offset - last;
  }
}
