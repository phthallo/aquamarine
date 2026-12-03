# s1 notes audit (docs/behaviour/notes vs code at 138506f7)

## A. Client renderer vs published-page renderer

The app has three Markdown parsers for notes: `marked` in read mode (`clients/app/src/markdown.ts`), `markdown-it` in edit mode (`clients/app/src/editor/markdown_doc.ts:183`), and `comrak` 0.59 in `crates/aquamarine-core/src/markdown` for published pages (`publish::view` then `render_html`, called from `crates/aquamarine-server/src/routes/published/page.rs:101`). Syntax table (read mode vs published page):

| Syntax | App read mode (`markdown.ts`) | Published page (core) |
|---|---|---|
| Frontmatter | stripped; non-empty keys shown as a property line | stripped; keys shown in a `<dl>` only with the "Properties" toggle |
| `[[T]]`, `[[T\|alias]]` | link with alias text; missing marked | link to the public page if live, else grey span |
| `[[T#Heading]]` | heading dropped, opens top of T; label "T" | heading dropped, label "T" |
| `![[Note]]` embed | plain wikilink, no transclusion | plain link if live, else "Embedded page not shared" |
| `![[img.png]]` | plain wikilink to a missing note "img.png" | "Image not available" / "File not available" |
| `%% comment %%` | **shown as text** (only column markers are read) | removed |
| `<!-- comment -->` | removed by DOMPurify | removed |
| `==highlight==` | `<mark>`, **also inside code** | `<mark>`, outside code only |
| Wikilinks inside code | **rewritten inside code** (per-line regex, no code awareness) | left alone in kept code; replaced in code spans/indented code (ported Rails quirk) |
| Wikilink across lines | no | yes |
| Callouts | type `[a-z]+` only | any type (`[!my-type]`, `[!faq\|meta]`, spaces) |
| Footnotes `[^1]` | **not supported** (no marked extension) | rendered (comrak `footnotes = true`) |
| Task lists, tables, strikethrough, autolinks | yes | yes |
| Raw HTML | rendered after DOMPurify (`<details>`, `<div>`, `<img>`, `<a>`...) | escaped as text except b/i/u/s/em/strong/del/ins/sub/sup/mark/kbd/small/br |
| Link schemes | DOMPurify default (allows `tel:`, `obsidian:` etc.) | only http, https, mailto, relative; others become text |
| Remote images | replaced by an "Image: ..." link | loaded |
| Web link labelled with its own URL | prettified label | raw URL |
| Inline `#tags`, nested `#a/b` | not rendered specially (parsed for fields only) | not rendered specially |
| Column layouts `%% col-start %%` | yes | yes |

### Highlights and wikilinks are rewritten inside code in read mode
- axis: server-vs-client
- kind: bug
- severity: medium
- doc: notes/page-editor.md § Edge cases ("Source mode keeps Obsidian syntax"); notes/links-and-backlinks.md § Edge cases ("Links in code blocks are not links. Not confirmed.")
- code: clients/app/src/markdown.ts:82-94, clients/app/src/markdown.ts:153-154
- bug-triage: none
- confidence: high
- detail: `toCommonMark` runs the WIKILINK and HIGHLIGHT regexes on every line before Markdown parsing, with no code detection. A code block containing `if (a == b && c == d)` reads `if (a <mark> b && c </mark> d)` in read mode, and `x[[0]]` in code becomes `[0](wiki:0)` text. Core skips code (`html.rs:82-100`, `mod.rs:349-358`), so the published page is right and the app is wrong. No test in `clients/app/test/markdown.test.js` covers code.

### `%% comments %%` show in read mode but are removed from published pages
- axis: server-vs-client
- kind: differs
- severity: medium
- doc: notes/publishing.md § Finishing, § Edge cases "Comments"
- code: clients/app/src/markdown.ts:150-154 (no comment removal), crates/aquamarine-core/src/markdown/html.rs:63, crates/aquamarine-core/src/markdown/publish.rs:32-35
- bug-triage: none
- confidence: high
- detail: Obsidian hides `%%...%%`. The core renderer removes them everywhere; the app reader renders them as literal text (only column markers in `columns.ts` are understood). A user who writes a private `%%` note sees it in the app, yet it is missing from the public page, so the two views disagree about what the text says.

### Footnotes render on published pages but not in the app
- axis: server-vs-client
- kind: differs
- severity: low
- doc: none (STATUS.md:79-82 claims client footnotes, see status finding)
- code: crates/aquamarine-core/src/markdown/mod.rs:123, clients/app/src/markdown.ts:96-129
- bug-triage: none
- confidence: high
- detail: comrak runs with `footnotes = true`; `marked` has no footnote extension (`package.json` lists only `marked`). In the app `[^1]` and `[^1]: text` show as literal text (a one-word definition may be read as a link reference definition instead).
- searched: `grep -n "marked\|footnote" clients/app/package.json` (only `marked`); `grep -rn "footnote" clients/app/src clients/app/package.json` (one hit: the `.prose .footnotes` rule in styles/application.css, which the published stylesheet includes)

### Raw HTML renders in the app and shows as escaped text on published pages
- axis: server-vs-client
- kind: differs
- severity: low
- doc: notes/page-editor.md § Starting ("HTML blocks ... show as raw blocks"); notes/publishing.md silent
- code: clients/app/src/markdown.ts:145-158, crates/aquamarine-core/src/markdown/html.rs:230-246, 315-334
- bug-triage: none
- confidence: high
- detail: `<details><summary>`, `<div>`, `<img>` and `<a href>` render in read mode after DOMPurify. On the published page an HTML block becomes `<p>` with the source as escaped text, and inline tags other than 14 formatting tags show as text.

### Callout types other than plain letters
- axis: server-vs-client
- kind: differs
- severity: low
- doc: none
- code: clients/app/src/markdown.ts:14, clients/app/src/editor/markdown_doc.ts:74, ~/.cargo/registry/.../comrak-0.59.0/src/parser/callouts.rs:32-82
- bug-triage: none
- confidence: medium
- detail: The client callout regex takes `[a-z]+`; comrak takes any type (`[!my-note]`, `[!faq|meta]`, multi-word, normalised with dashes). `> [!my-note] Title` is a callout on the published page and a quote starting "[!my-note]" in the app. The edit-mode callout node also falls back to "note" for non-letter types.

### Image and file embeds open a new note in the app
- axis: spec-vs-code
- kind: bug
- severity: low
- doc: notes/links-and-backlinks.md § Finishing ("Missing target")
- code: clients/app/src/markdown.ts:87-91, clients/app/src/screens/pages.tsx:286-290
- bug-triage: none
- confidence: high
- detail: `![[photo.png]]` (common in imported Obsidian vaults) renders as a wikilink to a missing note "photo.png"; clicking it opens a new note screen titled "photo.png". The published page shows "Image not available" (`publish.rs:84-94`). No embed of any kind is transcluded in either renderer.

### Heading links label differs between edit and read mode
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: notes/links-and-backlinks.md § Starting ("Not confirmed how heading links resolve")
- code: clients/app/src/editor/markdown_doc.ts:128-135, clients/app/src/markdown.ts:12,87-90
- bug-triage: none
- confidence: high
- detail: Answers the open question: `[[T#Heading]]` opens note T at the top in both read mode and on published pages; the heading is ignored. Read mode labels it "T", but the rich editor's `wikiLabel` keeps "T#Heading" as the label when there is no alias.

## B. Doc vs code

### Notes open in edit mode, not read mode
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: notes/page-editor.md § The simple case, § Starting ("The note opens in read mode"); notes/links-and-backlinks.md § Finishing; notes/daily-note.md § Finishing
- code: clients/app/src/screens/pages.tsx:128
- bug-triage: none
- confidence: high
- detail: `createSignal<Mode>("edit")`, set by commit aaef7c95 "fix(notes): open existing notes in edit mode". Every opened note, link target and daily note starts in edit mode.

### Renaming from the tree now rewrites wikilinks; renaming from the editor title does not
- axis: spec-vs-code
- kind: differs
- severity: medium
- doc: notes/rename-a-page.md § Edge cases, § Open questions; notes/links-and-backlinks.md § Finishing "Renaming"
- code: clients/app/src/screens/page_tree.tsx:21-45, 99-110; clients/app/src/wikilink_rename.ts:33; clients/app/src/screens/pages.tsx:190-215
- bug-triage: #6
- confidence: high
- detail: Docs say links are never rewritten. Tree rename calls `renameNote`, which rewrites `[[Old]]` in every loaded linking note (keeping heading, alias and embed mark) and shows "N notes still link to [[Old]]..." for locked or unloadable notes. The page editor's title field saves through `updatePage` only, so renaming there still breaks links. #6 is half resolved, and the two rename paths now behave differently.

### Page list paging is fixed: the 200-note cap is gone
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: notes/page-tree.md § Offline and sync, § Open questions; notes/links-and-backlinks.md § Edge cases; notes/delete-and-restore-a-page.md § Edge cases
- code: crates/aquamarine-server/src/routes/pages.rs:861-919, clients/app/src/api.ts:228-235
- bug-triage: #7
- confidence: high
- detail: The server takes `offset` (capped at 1,000,000, `pages.rs:63`). `api.pages()` loops on it, adding the notes it has seen so far to the offset, and stops when a reply has fewer than PAGE_NOTES notes or no new ones. Archived notes are included. The docs and #7 still describe a hard cap.

### Conflict copy check now compares bodies, and the note shows a notice
- axis: spec-vs-code
- kind: stale-doc
- severity: medium
- doc: notes/conflict-copies.md § Summary, § Ending at once, § Finishing, § Edge cases, § Open questions; notes/page-editor.md § Finishing
- code: clients/app/src/store.ts:1033-1051, 1344-1355, 1967-1973; clients/app/src/screens/pages.tsx:141-155, 195-208, 462-469
- bug-triage: #8, #9, #10
- confidence: medium
- detail: The queued edit carries `base_body`; a copy is made only when the server body differs from both the base and the sent body, so a metadata-only change makes no copy (#9). After a copy, `base_body` is moved on, so a retry makes no second copy (#10). The editor passes the body it started from as `base`, so a feed change that arrived during typing is still caught (#8). The doc says nothing marks a copy; the original note now shows "Conflict copy: Another device changed this note at the same time. Its version was kept as “…”" with "Open conflict copy". The doc's `updated_at` explanation is stale (docs/rewrite/solid-port.md:11,26 records the change).

### Escape in the tree rename field cannot commit
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: notes/rename-a-page.md § Cancel and interrupt, § Edge cases ("Enter followed by focus loss"), § Open questions
- code: clients/app/src/screens/page_tree.tsx:99-102, 144-148
- bug-triage: #5
- confidence: high
- detail: `rename()` returns at once unless `renaming()` still names the row. Escape clears it before the input is removed, so a blur during removal does nothing, and Enter followed by blur sends one write. #5 and the "sent twice" edge case no longer apply.

### Rename and title fields still have no length limit
- axis: spec-vs-code
- kind: bug
- severity: low
- doc: notes/rename-a-page.md § Edge cases; notes/page-editor.md § Edge cases
- code: clients/app/src/screens/page_tree.tsx:139-149, clients/app/src/screens/pages.tsx:413-432, crates/aquamarine-server/src/routes/pages.rs:648
- bug-triage: #4
- confidence: high
- detail: Still present. Neither input has `maxLength`; the server refuses more than 200 characters.

### Editor save still undoes a tree rename while typing
- axis: spec-vs-code
- kind: bug
- severity: medium
- doc: notes/rename-a-page.md § Open questions
- code: clients/app/src/screens/pages.tsx:181-183, 194
- bug-triage: #3
- confidence: high
- detail: Still present. The title effect ignores outside changes while the state is "Editing" or saving, and the next save sends `title()`. With link rewriting in the tree (above), the rewritten links then point at a title the editor puts back.

### Locked note rename still offered
- axis: spec-vs-code
- kind: bug
- severity: medium
- doc: notes/rename-a-page.md § Open questions
- code: clients/app/src/screens/pages.tsx:207-208, clients/app/src/screens/page_tree.tsx:228, crates/aquamarine-server/src/routes/pages.rs:1373-1375
- bug-triage: #2
- confidence: medium
- detail: Still present in code. The editor sends a title-only update for a locked note with the comment "can still be renamed", and the tree offers Rename on locked rows. The server's `Save` refuses changes to sealed text without keys.

### Empty title is saved as "Untitled"
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: notes/page-editor.md § Edge cases ("An empty title is saved as an empty title")
- code: clients/app/src/screens/pages.tsx:194
- bug-triage: none
- confidence: high
- detail: `title().trim() || "Untitled"` stores the word "Untitled". Such a note is then a link target for `[[Untitled]]`, and it becomes a real title on disk and in export.

### Archive from the editor leaves the note
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: notes/delete-and-restore-a-page.md § Modifiers ("Delete from the editor: The open note is archived and the screen stays. Not confirmed.")
- code: clients/app/src/screens/pages.tsx:307-316
- bug-triage: none
- confidence: high
- detail: After archiving, the editor goes to the Notes screen (`nav.go("pages")`) and shows the Undo note. An archived note opened by route shows a Restore button and "Restore page" in the palette.

### The tree calls note deletion "Archive"
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: notes/page-tree.md § Context menu items; notes/delete-and-restore-a-page.md § Starting
- code: clients/app/src/screens/page_tree.tsx:249, 159-167; clients/app/src/screens/pages.tsx:353
- bug-triage: none
- confidence: high
- detail: Note rows say "Archive", and folders and sections say "Delete". The palette says "Archive page" (aliases delete and trash). Folder deletion shows "Deleted <title>. Its contents moved up a level." The Notes screen header reads "Notes", not "Pages".

### No `[[` title picker; the link button asks for a URL
- axis: spec-vs-code
- kind: partial
- severity: medium
- doc: notes/links-and-backlinks.md § Starting ("Typing `[[` ... or the link button ... offers a picker of note titles")
- code: clients/app/src/screens/page_editors.tsx:155-190, 271-285; clients/app/src/references.ts:42-51; clients/app/src/links.ts:45-47; clients/app/src/screens/note_suggestions.tsx:127-137; clients/app/src/suggestions.ts:150-163
- bug-triage: none
- confidence: high
- detail: The Link button and Mod+K open "Paste or type a link" for a URL. Typing `[[` opens no list; `suggestions.ts` treats an unclosed `[[` as text where nothing is suggested. A user can get a note link in two ways. The `note:` keyword picker writes a reference `[Title](aquamarine:aquamarine/note-…)`, not a wikilink, and that reference is listed in the second "Linked from" list (`LinkedFrom`), not in the wikilink backlinks. Accepting an inline note suggestion on a word that names a note writes `[[Title|text]]`. STATUS.md:239 lists "wikilink autocomplete while typing" as planned, which agrees with the code.
- searched: `grep -rn '\[\[' clients/app/src/editor/rich.ts clients/app/src/editor/suggest.ts clients/app/src/editor/source.ts clients/app/src/screens/reference_picker.tsx clients/app/src/screens/page_editors.tsx` (one hit: the source placeholder text); `grep -rn "wikiPicker\|linkPicker\|titlePicker" clients/app/src` (none); `grep -rn "typedReference"` (only the prefix and keyword picker)

### Formatting toolbar is a selection menu, with Callout and Ask; source mode has no buttons
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: notes/page-editor.md § Starting ("Edit mode", "Source mode")
- code: clients/app/src/screens/page_editors.tsx:23-43, 141-153, 246-317, 322-387; clients/app/src/editor/source.ts:99-111
- bug-triage: none
- confidence: high
- detail: The toolbar floats over a selection and adds "Callout" and "Ask about this". Source mode has no buttons, only the same keyboard shortcuts (Mod+B/I/Shift+X/`/K, Mod+Alt+0-3, Mod+Shift+7/8/9/.).

### Callouts are edited in place, not raw blocks
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: notes/page-editor.md § Starting ("Tables, HTML blocks and callouts show as raw blocks")
- code: clients/app/src/editor/markdown_doc.ts:8-15, 62-80
- bug-triage: none
- confidence: high
- detail: Callouts and column layouts are editor nodes. Only tables and HTML remain raw blocks.

### Undocumented editor features
- axis: spec-vs-code
- kind: undocumented
- severity: low
- doc: none
- code: clients/app/src/screens/pages.tsx:274-284, 337, 361-371 (writing mode, Mod+Shift+Enter, Esc); clients/app/src/editor/blocks.ts:1-30, 349 (block drag handles); clients/app/src/columns.ts (column layouts); clients/app/src/screens/pages.tsx:435, 491-495 ("Edited <time>", "N backlinks" in the footer); pages.tsx:688 ("Empty page. Click to write."); pages.tsx:691-695 (outline shown with 2+ headings); pages.tsx:708-741 (Tasks section with "Add task", projects, routine steps, and a second "Linked from")
- bug-triage: none
- confidence: high
- detail: No notes doc describes writing mode, dragging blocks, column layouts, the Tasks section under a note, the second "Linked from" list for references, or the footer's backlink count. (The note "…" menu is covered by docs/behaviour/ai/note-suggestions.md:103.) `grep -rn "Writing mode\|col-start\|Open conflict copy" docs/behaviour` finds nothing.
- searched: `grep -rln "col-start\|column layout\|Writing mode\|writing mode\|Add task\|Ask about this\|Open conflict copy\|footnote" docs/behaviour`

### Backlinks list includes archived notes
- axis: spec-vs-code
- kind: differs
- severity: low
- doc: notes/links-and-backlinks.md § Finishing; notes/references-and-mentions.md § Archived and locked state (archived notes are not listed in mentions)
- code: clients/app/src/store.ts:1960-1965
- bug-triage: none
- confidence: medium
- detail: `backlinksOf` filters on all `pages.values()`, so an archived note that links here is listed in "Linked from" and counted in the footer. Mentions exclude archived notes, so the two lists disagree.

### Published pages are rendered on the server, not in the browser
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: notes/publishing.md § Finishing, technical note ("rendered in the browser by the app's Markdown renderer from JSON ... browsers without scripting get the raw text")
- code: crates/aquamarine-server/src/routes/published/page.rs:1-4, 84-88, 99-105
- bug-triage: none
- confidence: high
- detail: The page is HTML from aquamarine-core with CSP `script-src 'none'`. Visitors without scripting get the full page, and syntax support follows table A, not the app.

### Properties do show on the public page with the toggle
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: notes/page-properties.md § Publishing ("Properties are not shown on the public page. Not confirmed.")
- code: crates/aquamarine-server/src/routes/published/page.rs:142-152, clients/app/src/screens/publish.tsx:16-17
- bug-triage: none
- confidence: high
- detail: The "Properties" toggle in "Show on page" (off by default) renders the frontmatter as a `<dl>`. publishing.md says the same, so page-properties.md contradicts it.

### References on published pages: answered
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: notes/references-and-mentions.md § Modifiers "Published note", § Open questions
- code: crates/aquamarine-core/src/markdown/publish.rs:46-63, html.rs:128
- bug-triage: #56
- confidence: high
- detail: A reference renders as a grey `link-off` span with the label saved in the note, so a renamed record shows its stale label publicly. publishing.md already states this, but references-and-mentions.md still marks it unconfirmed.

### Duplicate keeps the title
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: notes/page-actions.md § Finishing "Duplicate" ("titled like the original with " (copy)" added. Not confirmed.")
- code: crates/aquamarine-server/src/routes/pages.rs:1419-1462, clients/app/src/screens/page_tree.tsx:203-210
- bug-triage: #52
- confidence: high
- detail: The copy has the same title, icon and tags, with placeholders filled. From the tree it is moved beside the original and opened. templates.md is right and page-actions.md is wrong. Placeholders are still replaced in any duplicated note (#52).

### Daily folder lookup still matches a note
- axis: spec-vs-code
- kind: bug
- severity: low
- doc: notes/daily-note.md § Edge cases
- code: clients/app/src/store.ts:1496-1501, crates/aquamarine-server/src/routes/pages.rs:1105-1111
- bug-triage: #53
- confidence: high
- detail: Still present on both paths. The client takes `kind !== "section"` and the server takes `kind IN ('page','folder')`.

### Sidebar and Pages trees still overwrite each other's open state
- axis: spec-vs-code
- kind: bug
- severity: low
- doc: notes/page-tree.md § Open questions
- code: clients/app/src/screens/page_tree.tsx:63-85
- bug-triage: #44
- confidence: high
- detail: Still present. Each tree reads localStorage once and writes its whole copy on each toggle.

### Custom domains: CNAME only, no refresh
- axis: spec-vs-code
- kind: bug
- severity: low
- doc: notes/custom-domains.md § Open questions
- code: crates/aquamarine-server/src/routes/publishing_domains.rs:117-118, clients/app/src/screens/settings/domains.tsx:61-83
- bug-triage: #55
- confidence: high
- detail: Still present. The placeholder is "notes.yourdomain.com", not "notes.example.com" (cosmetic).

### STATUS.md overstates client Markdown support
- axis: status-claim
- kind: differs
- severity: low
- doc: STATUS.md:79-86, 214-216
- code: clients/app/src/markdown.ts:12-14, 82-129
- bug-triage: none
- confidence: high
- detail: STATUS says the client renders "wikilinks (aliases, headings, embeds), nested tags, ... callouts of every type, ... footnotes". In code, embeds are plain links (no transclusion), nested tags are not rendered in note text (only parsed into fields; a grep of screens/tag.tsx for "/" handling or "nested" found nothing, so the tag screen was not checked further), callouts take `[a-z]+` types only, footnotes are not supported, and headings in links are ignored. "Page templates with date placeholders" (line 216) exist only through the API mark and the daily note; no UI sets a template (templates.md agrees).

### Docs still cite Rails files
- axis: spec-vs-code
- kind: stale-doc
- severity: low
- doc: every notes doc's "Verified against ba92538" footer and Open questions (`app/models/page.rb`, `app/controllers/api/v1/pages_controller.rb`, `app/models/publication.rb`, `app/models/vault_import.rb`, `test/integration/*.rb`)
- code: crates/aquamarine-server/src/routes/pages.rs, pages/publications.rs, pages/vault.rs, export.rs
- bug-triage: none
- confidence: high
- detail: The cited Rails files and Ruby tests no longer exist. The behaviour I checked (slug rules, reserved slugs, 1 MB limit, 5000 entries, 2 MB notes, export names, "Only pages can be published.", "A conflict copy cannot be published.") matches the Rust port, so only the pointers are stale.

## Coverage

Read fully: all 16 docs in docs/behaviour/notes; docs/behaviour/bug-triage.md summary plus entries 1-8; clients/app/src/markdown.ts; screens/pages.tsx; screens/page_tree.tsx; screens/page_editors.tsx; crates/aquamarine-core/src/markdown/{mod.rs,html.rs,publish.rs,scan.rs}; crates/aquamarine-server/src/routes/published/page.rs; pages.rs lines 855-1462 (index, create, update, daily, archive, restore, favorite, duplicate); store.ts page writes (1010-1080, 1318-1520, 1895-1985); click_open.ts; references.ts; comrak callouts.rs.

Skimmed or grepped only: screens/publish.tsx (strings and handlers), published.rs (route list and messages), pages/publications.rs (validation strings), export.rs and pages/vault.rs (limits and names), settings/domains.tsx, editor/markdown_doc.ts, editor/blocks.ts, editor/source.ts, editor/rich.ts keymaps, wikilink_rename.ts, record_links_field.tsx, links.ts, STATUS.md and solid-port.md.

Not read: docs/behaviour/foundations/* (used only for cross-references), tag.tsx, reference_picker.tsx body, link_index.ts, markdown_export.ts, records.rs, pages/yaml.rs, pages/text.rs, columns.rs, vault_import.ts, import.tsx and export.tsx. Not checked in depth: page-properties (YAML differences), import counts (#54), the publish panel's password and expiry logic, and the full custom-domain flow.
