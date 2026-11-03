import 'package:aquamarine/note_markdown.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('frontmatter becomes properties and is dropped from the body', () {
    const src = '---\nstatus: planned\ntags: [a, b]\n---\n# Hi';
    expect(properties(src), {'status': 'planned', 'tags': 'a, b'});
    expect(toCommonMark(src), '# Hi');
    expect(properties('# no frontmatter'), isEmpty);
  });

  test('wikilinks become wiki: links with aliases and headings handled', () {
    expect(toCommonMark('see [[Trip]] and [[Trip#Day 1|day one]] ![[Pic]]'),
        'see [Trip](wiki:Trip) and [day one](wiki:Trip) [Pic](wiki:Pic)');
    expect(wikiTarget('wiki:Trip%20plan'), 'Trip plan');
    expect(wikiTarget('https://example.net'), isNull);
  });

  test('callouts and highlights become bold', () {
    expect(toCommonMark('> [!tip] Alfama\n> go early'), '> **Alfama**\n> go early');
    expect(toCommonMark('> [!warning]\n> closed'), '> **Warning**\n> closed');
    expect(toCommonMark('==book trains=='), '**book trains**');
  });
}
