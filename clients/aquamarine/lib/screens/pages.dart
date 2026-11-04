import 'package:flutter/material.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';

import '../main.dart';
import '../note_markdown.dart';
import '../store.dart';
import '../theme.dart';
import 'shared.dart';

class PagesScreen extends StatelessWidget {
  const PagesScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    final pages = store.pageList;
    final favorites = pages.where((p) => p['favorite'] == true).toList();
    final rest = pages.where((p) => p['favorite'] != true && p['template'] != true).toList();
    return Scaffold(
      appBar: AppBar(
        title: const Text('Pages'),
        actions: [
          IconButton(
            icon: const Icon(Icons.note_add_outlined),
            tooltip: 'New page',
            onPressed: () => editPage(context),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: store.refresh,
        child: ListView(
          padding: const EdgeInsets.only(bottom: 88),
          children: [
            if (pages.isEmpty) const EmptyLine('No pages yet'),
            if (favorites.isNotEmpty) ...[
              const SectionTitle('Favorites'),
              for (final p in favorites) _PageRow(page: p),
              if (rest.isNotEmpty) const SectionTitle('All pages'),
            ],
            for (final p in rest) _PageRow(page: p),
          ],
        ),
      ),
    );
  }
}

class _PageRow extends StatelessWidget {
  const _PageRow({required this.page});
  final Json page;

  @override
  Widget build(BuildContext context) {
    final tags = (page['tags'] as List? ?? []).cast<String>();
    return ListTile(
      leading: Text(page['icon'] as String? ?? '', style: const TextStyle(fontSize: 20)),
      title: Text(page['title'] as String),
      subtitle: tags.isEmpty ? null : Muted(tags.map((t) => '#$t').join(' ')),
      onTap: () => openPage(context, page['id'] as String),
    );
  }
}

void openPage(BuildContext context, String id) {
  Navigator.of(context).push(MaterialPageRoute(builder: (_) => PageScreen(id: id)));
}

/// Opens the editor for [id], or for a new page when [id] is null.
void editPage(BuildContext context, {String? id}) {
  Navigator.of(context).push(MaterialPageRoute(builder: (_) => EditPageScreen(id: id)));
}

/// Saves a Markdown file opened from another app as a page and shows it.
Future<void> openNote(BuildContext context, ({String name, String text}) note) async {
  final store = StoreScope.of(context);
  await attempt(context, () async {
    final page = await store.createPage(note.name, note.text);
    if (context.mounted) openPage(context, page['id'] as String);
  });
}

class PageScreen extends StatefulWidget {
  const PageScreen({super.key, required this.id});
  final String id;

  @override
  State<PageScreen> createState() => _PageScreenState();
}

class _PageScreenState extends State<PageScreen> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  Future<void> _load() async {
    final store = StoreScope.of(context);
    await attempt(context, () => store.loadPage(widget.id));
  }

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    final page = store.pages[widget.id];
    final body = page?['body'] as String?;
    return Scaffold(
      appBar: AppBar(
        title: Text(page?['title'] as String? ?? ''),
        actions: [
          if (body != null)
            IconButton(icon: const Icon(Icons.edit_outlined), tooltip: 'Edit', onPressed: () => editPage(context, id: widget.id)),
        ],
      ),
      body: page == null
          ? const EmptyLine('This page is gone')
          : SingleChildScrollView(
              padding: const EdgeInsets.all(16),
              child: body == null ? const Muted('Loading') : NoteBody(body),
            ),
    );
  }
}

/// Edits a page's title and Markdown source, or creates one when [id] is null.
class EditPageScreen extends StatefulWidget {
  const EditPageScreen({super.key, this.id});
  final String? id;

  @override
  State<EditPageScreen> createState() => _EditPageScreenState();
}

class _EditPageScreenState extends State<EditPageScreen> {
  late final TextEditingController _title;
  late final TextEditingController _body;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    // dependOnInheritedWidgetOfExactType is not allowed in initState.
    final store = context.getInheritedWidgetOfExactType<StoreScope>()!.notifier!;
    final page = widget.id == null ? null : store.pages[widget.id];
    _title = TextEditingController(text: page?['title'] as String? ?? '');
    _body = TextEditingController(text: page?['body'] as String? ?? '');
  }

  @override
  void dispose() {
    _title.dispose();
    _body.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final store = StoreScope.of(context);
    final navigator = Navigator.of(context);
    setState(() => _saving = true);
    final ok = await attempt(context, () async {
      final id = widget.id;
      final page = id == null
          ? await store.createPage(_title.text.trim(), _body.text)
          : await store.updatePage(id, {'title': _title.text.trim(), 'body': _body.text});
      if (!mounted) return;
      navigator.pop();
      if (id == null) navigator.push(MaterialPageRoute(builder: (_) => PageScreen(id: page['id'] as String)));
    });
    if (!ok && mounted) setState(() => _saving = false);
  }

  @override
  Widget build(BuildContext context) {
    final base = DefaultTextStyle.of(context).style;
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.id == null ? 'New page' : 'Edit page'),
        actions: [
          TextButton(onPressed: _saving ? null : _save, child: Text(widget.id == null ? 'Create' : 'Done')),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
            child: TextField(
              controller: _title,
              autofocus: widget.id == null,
              textInputAction: TextInputAction.next,
              style: base.copyWith(fontSize: 22, fontWeight: FontWeight.w600),
              decoration: const InputDecoration(hintText: 'Untitled', border: InputBorder.none),
            ),
          ),
          Expanded(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
              child: TextField(
                controller: _body,
                maxLines: null,
                expands: true,
                textAlignVertical: TextAlignVertical.top,
                keyboardType: TextInputType.multiline,
                style: base.copyWith(fontFamily: 'monospace', fontSize: 14, height: 1.5),
                decoration: const InputDecoration(
                  hintText: '[[Page name]] links pages, - [ ] makes a checklist, # makes a heading.',
                  border: InputBorder.none,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Renders a page body. Wikilinks open the page of that title; a link to a
/// page that does not exist yet is shown struck through.
class NoteBody extends StatelessWidget {
  const NoteBody(this.source, {super.key});
  final String source;

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    final tones = context.tones;
    final surface = Theme.of(context).colorScheme.surfaceContainerHighest;
    final props = {...properties(source)}..remove('tags')..remove('tag');
    final base = DefaultTextStyle.of(context).style;
    return SelectionArea(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (props.isNotEmpty)
            Container(
              width: double.infinity,
              margin: const EdgeInsets.only(bottom: 16),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(color: surface, borderRadius: BorderRadius.circular(8)),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  for (final entry in props.entries)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 2),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          SizedBox(width: 96, child: Muted(entry.key)),
                          Expanded(child: Text(entry.value, style: const TextStyle(fontSize: 13))),
                        ],
                      ),
                    ),
                ],
              ),
            ),
          MarkdownBody(
            data: toCommonMark(source),
            styleSheet: MarkdownStyleSheet(
              p: base.copyWith(height: 1.5),
              h1: base.copyWith(fontSize: 24, fontWeight: FontWeight.w600),
              h2: base.copyWith(fontSize: 19, fontWeight: FontWeight.w600),
              h3: base.copyWith(fontSize: 16, fontWeight: FontWeight.w600),
              blockquoteDecoration: BoxDecoration(
                color: surface,
                border: Border(left: BorderSide(color: tones.line, width: 3)),
              ),
              code: base.copyWith(fontFamily: 'monospace', fontSize: 13, backgroundColor: surface),
              codeblockDecoration: BoxDecoration(color: surface, borderRadius: BorderRadius.circular(8)),
              tableBorder: TableBorder.all(color: tones.line),
              tableCellsPadding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
            ),
            onTapLink: (text, href, title) {
              final target = wikiTarget(href);
              if (target == null) return;
              final page = store.pageList.where((p) => (p['title'] as String).toLowerCase() == target.toLowerCase()).firstOrNull;
              if (page == null) {
                showNote(context, 'No page called "$target" yet');
              } else {
                openPage(context, page['id'] as String);
              }
            },
          ),
        ],
      ),
    );
  }
}
