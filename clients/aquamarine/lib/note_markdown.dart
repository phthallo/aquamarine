/// Turns Obsidian-flavoured Markdown into plain CommonMark that the markdown
/// package renders: frontmatter is dropped, [[wikilinks]] become links with
/// the `wiki:` scheme, callouts become bold-titled quotes and ==highlights==
/// become bold. The server does the same with its own renderer.
library;

final _frontmatter = RegExp(r'^---[ \t]*\n.*?\n---[ \t]*(?:\n|$)', dotAll: true);
final _wikilink = RegExp(r'(!?)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]');
final _highlight = RegExp(r'==([^=\n]+)==');
final _callout = RegExp(r'^(\s*>\s*)\[!([a-z]+)\][+-]?[ \t]*(.*)$', caseSensitive: false);

const wikiScheme = 'wiki:';

/// Frontmatter keys and values, or an empty map when there is none.
Map<String, String> properties(String source) {
  final match = _frontmatter.firstMatch(source);
  if (match == null) return const {};
  final out = <String, String>{};
  for (final line in match.group(0)!.split('\n')) {
    final colon = line.indexOf(':');
    if (colon <= 0 || line.startsWith('---')) continue;
    final key = line.substring(0, colon).trim();
    var value = line.substring(colon + 1).trim();
    if (value.startsWith('[') && value.endsWith(']')) value = value.substring(1, value.length - 1);
    if (key.isNotEmpty) out[key] = value;
  }
  return out;
}

String toCommonMark(String source) {
  final body = source.replaceFirst(_frontmatter, '');
  return body.split('\n').map((line) {
    final callout = _callout.firstMatch(line);
    if (callout != null) {
      final title = callout.group(3)!.trim();
      final kind = callout.group(2)!;
      return '${callout.group(1)}**${title.isEmpty ? _capitalize(kind) : title}**';
    }
    return line
        .replaceAllMapped(_wikilink, (m) {
          final title = m.group(2)!.trim();
          final label = (m.group(3) ?? title).trim();
          return '[${label.isEmpty ? title : label}]($wikiScheme${Uri.encodeComponent(title)})';
        })
        .replaceAllMapped(_highlight, (m) => '**${m.group(1)}**');
  }).join('\n');
}

/// The page title a `wiki:` link points at, or null for other links.
String? wikiTarget(String? href) {
  if (href == null || !href.startsWith(wikiScheme)) return null;
  return Uri.decodeComponent(href.substring(wikiScheme.length));
}

String _capitalize(String word) => word.isEmpty ? word : word[0].toUpperCase() + word.substring(1);
