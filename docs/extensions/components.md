# Components

`aquamarine.ui` builds the parts most tabs need, in the app's own `ext-*`
classes, so they follow the person's theme. Each builder returns HTML that
a view's `render` can return or put inside its own markup. The ones that
need the page (pickers, charts, sortable lists, confirmations) are drawn
by the app after it cleans the HTML. The extension sees only what the
person submits.

Start with [`ui.crud`](#uicrud) when a tab is a list of one collection's
records. Use the smaller builders when it is not.

## ui.html

A tagged template that escapes every value, so text from a record can go
straight in:

```js
const { html } = aquamarine.ui;
return html`<h2>${book.data.title}</h2><p>${book.data.notes}</p>`;
```

The output of another `ui` call is not escaped again, so builders nest:

```js
html`<header><h1>Books</h1></header>${aquamarine.ui.stats([{ label: "Read", value: 12 }])}`
```

Arrays are joined, and `null`, `undefined`, `true` and `false` render
nothing, so `${done && html`<span>Done</span>`}` works. `ui.raw(text)`
marks a string as HTML already, and `ui.escape(text)` escapes one value
into a plain string.

## Classes

Markup that is not made by a builder uses these classes, which follow
the person's theme, font, density and text size. `spec.json` lists the same
classes. A test fails when a community extension uses a class that is
neither listed here nor its own (see [ui.style](#uistyle)).

Text and lists:

| Class | Use |
|---|---|
| `ext-lede` | A paragraph of the person's own text on a record page, such as its notes. |
| `ext-notice` | A status line after a change, such as "Saved". `ext-notice-quiet` is the neutral version. Give it `role="status"`. |
| `ext-empty` | An empty state: one quiet line with no full stop, the same on a page, in a `section` and in a widget. An empty list has nothing else; its create action is in the header (see [Create actions](#create-actions)). Draw it with `ui.empty(text)`; `{ label, go }` or `{ label, action, value }` ends the line with a link, such as Clear filters. |
| `ext-aside` | Quiet text at the end of a row, such as a date or count. A `strong` in it, with a `span` after it, makes two lines, such as an amount over its date. |
| `ext-lead` | An icon at the start of a row, in the space an avatar would take: `<span class="ext-lead" data-icon="map-pin"></span>`. |
| `ext-wrap` | On the `strong` of an `ext-item-text`: the title takes up to two lines instead of one. For titles that are sentences, such as a paper's. |
| `ext-clamp` | Cuts text to one line. |
| `ext-back` | The link back, above a page's title. Draw it with `ui.back({ label, go })`, which also goes back on Escape. |
| `ext-rows` | A list of rows. A row that opens something is a `button.ext-item` holding `ext-item-text` (a `strong` title and a second line). `ext-row-end` holds controls at the end of a row. `ext-rows-no-dividers` leaves out the lines between rows, for short lists under a heading. |
| `ext-chips` | A list of small chips. `ext-tag-chips` holds `ui.tag` chips, and `ext-tags` puts them at the end of a row. |
| `ext-facts` | In a row, a line of facts set apart by space: a `span` for each, two at most. |
| `ext-facts-list` | A `dl` of labels and values. `ext-facts-aligned` gives the labels one width. |
| `ext-dot` | A coloured dot before the text, in the colour of an `ext-hue-*` class on the same element: `gray`, `blue`, `teal`, `green`, `amber`, `orange`, `rose` or `violet`. With no hue the dot is grey. The hues are lighter in dark themes. In the e-ink look every hue is black and each has its own shape (circle, square, diamond, triangles, outlined circle and square), as tag and project dots do, so do not tell categories apart by `var(--hue)` alone in `ui.style`. In `ui.style`, use `var(--hue)` for fills and borders, never as text colour: some hues are too light to read as text. |
| `ext-link` | A button drawn as a link: underlined, in the colour of the text. |
| `ext-summary` | A row above a list: totals on the left, and one `ext-toggle` or `actions` at the end. |
| `ext-figures` | Lines of figures, smaller after the first. `ext-figure` is the one large number. |
| `chip` | A small grey label in a row, such as "Paused". |
| `ext-card` | A tint that groups one thing, such as a step being edited or a flashcard. Don't put a border on it, and don't put another tint inside it: group inside it with space or a 1px `var(--line)`. |
| `ext-subhead` | A small heading inside a view, such as "Ingredients" above a list. |
| `ext-checklist` | A `ul` of `li > label > input[type=checkbox] + span` rows. A checked row is struck through. `ui.checklist` draws one. |
| `ext-quote` | A `p` of text the page is about, such as a citation, a little larger than the text around it. Put Copy in its section's `action`, with [`copy`](#uioverflowmenu). |
| `ext-split` | Two columns, `ext-main` and `ext-side`, which become one in a narrow pane. See [Two columns](#two-columns). |
| `ext-gallery` | A grid of cards: a `ul` of `li > button[data-go]`. `ext-gallery-covers` drops the box and shows larger pictures. See [Galleries](#galleries). |
| `ext-code` | Code or other text kept as written, on a tint. Works on a `pre` or a read-only `textarea`. |
| `ext-mono` | Text in the monospace font, such as a hex colour. |
| `ext-icon-btn` | With `btn-quiet small`, an icon-only button drawn as a round icon, smaller when its icon is `x`. Give it an `aria-label`. |

Forms: `ext-form`, `ext-field` (a `label` holding a `span` and the
control), `ext-field-error`, `ext-row` (fields side by side),
`ext-form-section`, `ext-photo-field`, `ext-check` (a `label` holding a
checkbox and its text), `ext-toggle` (a segmented choice), `ext-inline`,
`ext-search`, `ext-foot` and `ext-needs-choice`. The builders' own
pieces work in your markup too: `ext-inline-field` (a checkbox and its
label on one line), `ext-repeat` (one row of a repeated group), and
`ext-more` holding a `summary` and an `ext-more-items` list (a menu that
opens under its button, and closes when one of its own buttons is pressed; it
may hold a form instead, which stays open while its fields are used).

Buttons and layout: `btn`, `btn-primary`, `btn-danger`, `btn-quiet`,
`small`, `muted`, `empty`, `sr-only` (text only screen readers read),
`actions`, `form-actions`, `section`, `count`, `ext-reading` (see
[Page layout](#page-layout)), and `ext-icon` (a `span` with `data-icon`,
see [Icons](#icons)).

A view starts with `<header><h1>…</h1></header>`. Its `h1` is the
page's heading for screen readers.

## Page layout

Kit pages fill the pane. The content starts at the page inset from the
pane's left and top edges, which is smaller in a tile and on a phone,
and spans the pane's width to the same inset on the right, as Calendar
does. The header row, with the title and its buttons, and every list,
table and form use the whole width. `wide: true` is still accepted and
changes nothing.

Only a paragraph keeps a reading measure, inside itself: put plain
reading in an `ext-reading` block and its paragraphs stop at the
reading width while the block, and anything else in it, fills the pane.
`ext-lede` and `ext-pre` keep a measure the same way.

You get the inset and the width without any CSS. Don't set padding,
outer margins, a `max-width` or centring on your view's outer elements
in [ui.style](#uistyle). `node script/widget-sweep.mjs insets` (in
`clients/app`) fails when a tab's content starts or ends anywhere a
built-in page's doesn't.

### Two columns

A record page can put what it is about in a wide column and its facts in a
narrow one:

```js
html`<div class="ext-split">
  <div class="ext-main">${notes}${linkedFrom}</div>
  <aside class="ext-side" aria-label="Details">${facts}</aside>
</div>`
```

When the view is 760px wide or less there is one column, with `ext-main`
first. The view's own width decides, not the window's. Two classes change
the order in one column:

- `ext-split-facts-first`, beside `ext-split`, puts `ext-side` on top. Use
  it where the facts are what people open the page for, such as a place's
  address.
- `ext-side-first`, on one `ext-side` written before `ext-main`, puts only
  that block on top, such as a person's phone number. The rest of the facts
  go in a second `ext-side` after `ext-main`.

`ext-split-even`, beside `ext-split`, makes two equal columns out of the
two `section`s inside it, with no `ext-main` or `ext-side`.

### Galleries

```js
html`<ul class="ext-gallery ext-gallery-covers">
  <li data-record="recipes/${recipe.id}"><button type="button" data-go="${recipe.id}">
    ${photo ? aquamarine.ui.image(photo) : html`<span class="ext-gallery-blank" data-icon="chef-hat"></span>`}
    <strong>${recipe.data.name}</strong><span class="muted">35 min</span>
  </button></li>
</ul>`
```

`ext-gallery` alone is the grid of cards that `ui.crud` draws. With
`ext-gallery-covers` each card is its picture with the title and one
`muted` line under it, two to a row in a compact pane. `ext-gallery-blank`
holds the place of a missing picture with an icon.

## Create actions

A view's create actions sit in its header at the top right, as on the
app's own pages, in every state: with records, empty, and filtered to
nothing. Draw the header the same way each time, so the button stays in
place as the first record arrives:

```js
const create = aquamarine.ui.overflowMenu([{ label: "New book", icon: "plus", go: "new", key: "n", primary: true }]);
return `<header><h1>Reading list</h1><div class="actions">${create}</div></header>` +
  (books.length ? rows : aquamarine.ui.empty("No books yet"));
```

- Each create button is the plus icon followed by "New <thing>".
  `ui.overflowMenu` adds the plus to a "New …" action that names no icon.
- One create action is filled (`primary: true`), as the app's pages do
  with "New note" and "New event". A second one, such as "New place" next
  to "New organisation", is plain and comes before it.
- The empty state is only its line ("No books yet"), with no button.
- A record page's create action, such as "New assessment" on a course,
  goes in [ui.recordHeader](#uirecordheader)'s actions, marked `primary`.

`ui.crud` follows this by itself. A test renders every community
extension's tabs with no records and fails when an empty state holds a
create button, or a header create button lacks the plus.

## ui.style

For a layout the classes above don't cover, such as Recipes' step table,
call `ui.style` once with your own CSS. Only your extension's views and
widgets get it.

```js
aquamarine.ui.style(`
.recipe-table td { padding: 6px 10px; background: var(--surface); }
`);
```

- Every selector names a class that starts with your extension's id, or
  its id without a final "s": Recipes owns `recipe-*` and People
  `people-*`. Toolkit classes can be restyled inside your own, as in
  `.recipe-steps .ext-chips`.
- Read the app's tokens, such as `var(--ink-3)` or `var(--radius)`. Set
  only custom properties with your own prefix, such as `--recipe-gap`.
- `@media`, `@supports` and `@container` are allowed. `@import`,
  `@font-face`, `url()`, backslash escapes and nested rules are refused,
  and so is a sheet over 32 KB. The extension shows the reason as its
  error.
- A later call replaces the sheet.

A view sits inside one of the app's panels, so draw it the way the app
draws its own pages:

- Group with a tint, never a box. A card, a board column or a gallery
  tile is `var(--surface)` with `var(--radius-lg)` and no border; use
  `ext-card`. Nothing inside a tint gets another tint.
- Lines go only between two rows, never above the first or under the
  last: `li + li { border-top: 1px solid var(--line); }`.
- Buttons are the `btn` classes. Only `btn` and `btn-primary` look like
  keys; give a view at most one `btn-primary`.
- A selected item among others (a tab, a filter) takes
  `var(--key-pressed)` with `box-shadow: inset 0 0 0 1px var(--line-strong)`,
  as `ext-toggle` does. Don't use `var(--accent)` or `var(--accent-soft)`
  to show a selection.
- Shadows are for things that float over the page, such as a menu.

Use a toolkit class when one fits; keep `ui.style` for what only your
extension draws.

## ui.crud

Registers a whole tab over one collection:

| Path | Shows |
| --- | --- |
| `""` | The list, with search, sorting, filters and "Show more", and "Export as CSV" in its More menu |
| `as-table`, `as-board`, `as-gallery` | The same records another way, when `views` lists it |
| `new` | A form for a new record |
| `<id>` | The record, with Edit and Delete |
| `<id>/edit` | The form for that record |

```js
aquamarine.ui.crud({
  id: "books",
  name: "Reading list",
  icon: "book",
  collection: "books",
  singular: "book",
  subtitle: (r) => r.data.author,
  sorts: [
    { id: "recent", label: "Recently changed", key: (r) => r.updated_at, desc: true },
    { id: "title", label: "Title", key: (r) => r.data.title }
  ],
  filters: [
    { id: "read", label: "Status", options: [{ value: "yes", label: "Read" }, { value: "no", label: "Unread" }],
      match: (r, v) => !!r.data.read === (v === "yes") }
  ]
});
```

The form and the record page come from the collection's schema (see
[ui.form](#uiform)). Saving checks the schema's types, limits and
`required` fields and shows what is wrong next to each field. Delete
deletes at once and shows "Deleted book" with Undo, which creates the
record again with the same id.

| Option | Default | Does |
| --- | --- | --- |
| `id`, `name`, `icon` | | As for `views.register`; `id` also names the list's controls |
| `collection` | | A collection the manifest declares |
| `singular` | `"item"` | Used in "New book", "Deleted book" |
| `title(record)` | `data.name` or `data.title` | The record's name in the list and on its page |
| `subtitle(record)` | | A second line in the list |
| `columns` | | Show the list as a [table](#uitable) with these columns instead |
| `views` | `["list"]`, or `["table"]` with `columns` | The ways the records show: `list`, `table`, `board`, `gallery`. The first shows at `""`, each other one at `as-<kind>`, with a tab for each |
| `group` | the first property with `enum` or a checkbox | The property a board's columns come from; a board needs one |
| `image` | the first `x-input: "image"` property | The picture on each gallery card |
| `sorts`, `filters`, `text`, `placeholder` | | As for [ui.list](#uilist) |
| `pageSize` | 50 | Records shown before "Show more" |
| `fields` | every property | The properties the form and record page show, in order |
| `defaults` | `{}` | Values a new record's form starts with |
| `detail(record)` | a list of the fields | The record page's body, as HTML |
| `beforeSave(data)` | | Returns the data to save, for derived fields |
| `afterSave(record, { created })` | | Runs after a save; a toast it returns, such as one with `undo`, replaces "Saved" |
| `empty` | "No … yet" | Text when the collection is empty |
| `action(name, data, ctx)` | | Runs any other action the view's HTML sends |
| `actions(record)` | | More buttons for the record page's header, after Edit, as for [ui.recordHeader](#uirecordheader) |
| `register` | `true` | `false` adds no tab: `ui.crud` returns `{ render, action }` for one of the extension's own views to call |
| `base` | `""` | The part of the route the crud's paths go under, such as `"palettes"`, when another view shows it |
| `tags` | `false` | `true` adds a Tags field for the record's [workspace tags](api.md#extension-records), coloured chips on its page |

An extension with several collections can keep them in one tab: each
`ui.crud` gets `register: false` and a `base`, and the tab's view passes
it the rest of the path. `under` puts each list below the view's own
`title` and `tabs`, with the list's "⋯" and New beside the title and its
"Show as" choice at the end of the tabs. `panel` is the id for the element
that holds the list. A record or a form shows without the tabs.

```js
const parts = {
  palettes: aquamarine.ui.crud({ id: "palettes", name: "Palettes", collection: "palettes", base: "palettes", register: false }),
  characters: aquamarine.ui.crud({ id: "characters", name: "Characters", collection: "characters", base: "characters", register: false })
};
aquamarine.views.register({
  id: "studio", name: "Studio", icon: "palette",
  async render({ path, size }) {
    const [part = "palettes", ...rest] = path.split("/");
    const panel = "studio-part";
    const tabs = aquamarine.ui.tabs([{ label: "Palettes", go: "palettes" }, { label: "Characters", go: "characters" }], part, { label: "Studio", panel });
    return parts[part].render({ path: rest.join("/"), size, under: { title: "Studio", tabs, panel } });
  },
  action: (name, data, ctx) => parts[ctx.path.split("/")[0] || "palettes"].action(name, data, ctx)
});
```

The list reads every record, 500 at a time. Search and sorting see the
whole collection. Press `n` on the list for a new record, `e` on a record
to edit it and `Escape` to go back.

## ui.list

A search box, sort menu and filter menus for a list the view renders
itself. The app runs these controls, and the view's `action` never sees
their actions.

```js
const list = aquamarine.ui.list({
  id: "books",
  placeholder: "Search books",
  pageSize: 50,
  sorts: [{ id: "title", label: "Title", key: (r) => r.data.title }],
  filters: [{ id: "author", label: "Author", options: (all) => [...new Set(all.map((r) => r.data.author).filter(Boolean))], match: (r, v) => r.data.author === v }]
});

async function render() {
  const { items, active, toolbar, more } = list.apply(await aquamarine.records.list("books"));
  return html`${toolbar}<ul class="ext-rows">${items.map((b) => html`<li>${b.data.title}</li>`)}</ul>${more}`;
}
```

- `text(item)` returns the strings search matches, without regard to case or accents. The default is every string in `item.data`, which includes record links and stored option values, so return only what a person can see.
- Each sort is `{ id, label, key(item), desc }`. The first is the default, and items without a key go last.
- Each filter is `{ id, label, all, options, match(item, value) }`. `options` is a list of strings or `{ value, label }`, or a function of every item that returns one.
- `apply(items, { count })` returns `{ items, total, active, toolbar, more }`: the matching items in order (only the first pages with `pageSize`), how many matched, whether a search or filter is set, the toolbar, and the "Show more" button (empty when everything is shown). Give `count`, how many records the collection holds, when `items` leaves some out, such as archived ones.
- The toolbar decides what it shows, so put it directly under the header with no condition of your own. It is empty for an empty collection. The search box shows from the first record. The sort and filter menus show from ten records, and with fewer while one is in use. A Clear button shows beside them while a filter is set, and not for search text alone, so the list stays in place as the person types.
- The list follows as the person types, and the search box keeps focus and the caret. The render runs on each pause in typing, so leave slow work out of it.
- Keyboard focus stays on the control that was used after a sort, a filter or "Show more", and goes to the search box after Clear. The app reads out the number of results to a screen reader.
- When nothing matches, show `aquamarine.ui.empty("Nothing matches", { label: "Clear", action: list.clearAction })`. The app draws it as its own lists do: one line that names the search, "Nothing matches “fern”", or "Nothing matches these filters" with "Clear filters" when only filters hide everything.
- `list.search`, `list.sort` and `list.filter(id)` read the current state. A button with `data-action` set to `list.clearAction` clears the search and filters.

## ui.table

```js
aquamarine.ui.table(books, {
  id: "books",
  columns: [
    { id: "title", label: "Title" },
    { id: "pages", label: "Pages", align: "end" },
    { id: "read", label: "Read", value: (r) => (r.data.read ? "Yes" : "") },
    { id: "added", label: "Added", value: (r) => r.created_at, html: (r) => aquamarine.ui.date(r.created_at) }
  ],
  row: (r) => r.id,
  empty: "No books yet"
});
```

A column shows `item.data[id]` unless it has `value(item)`; `html(item)`
draws the cell instead while `value` still sorts it. With an `id`, each
header sorts the table, and pressing it again reverses the order; a
column with `sort: false` does not. `row(item)` makes each row open that
path. `record(item)`, `"<collection>/<id>"`, marks the row's record, which
Ctrl/Cmd+J then asks about; an app of version 0.1.11 or older ignores it. `align: "end"` lines numbers up on the right.

## ui.form

A form from a JSON Schema, or from a declared collection's schema by
name:

```js
aquamarine.ui.form("books", book?.data, { action: "save", title: "Edit book", cancel: "" });
```

Then in `action`:

```js
if (name === "save") {
  const { data, errors, ok } = aquamarine.ui.readForm("books", fields);
  if (!ok) { problems = errors; return; }
  await aquamarine.records.update("books", path, data);
}
```

Pass `errors` (an object of field → message) and `error` (one message for
the form) back to `ui.form` to show them. Options: `action` (default
`"save"`), `submit` (button text), `cancel` (a path for a Cancel button),
`title`, `back` (`{ label, go }` for the back link), `fields` (which
properties, in order) and `confirm` (ask this first). With a `title` the
form is a [`ui.formPage`](#uiformpage).

`readForm` returns `{ data, errors, ok }` with the values converted to the
schema's types. A field left empty is `null` in `data`, which
`records.update` reads as "remove"; `ui.crud` leaves them out when it
creates a record.

Each property becomes a field:

| Property | Field |
| --- | --- |
| `string` | Text, or a text area when `maxLength` is over 200 |
| `string` with `format` `date`, `date-time`, `email` or `uri` | Date, date and time, email or web address |
| `integer`, `number` | Number, with `minimum` and `maximum` |
| `boolean` | Checkbox |
| `enum` | Menu |
| array of `enum` | A checkbox for each |
| array of `string` | A text area, one item per line |

`title` labels the field (otherwise the property name, capitalized) and
`description` goes under it. Properties marked `readOnly` are left out.
These keywords change how the form looks:

- `"x-input"`: `"textarea"`, `"tags"` (a [tag picker](#uitagpicker)), `"note"` (a [page picker](#uinotepicker)), `"image"` (an [image input](api.md#client-api-aquamarine) showing the stored image), `"records"` on an array of strings (a [record picker](api.md#registrations) whose links show as `ui.recordLink` on the record page), `"hidden"` or any field kind from the table, such as `"text"`.
- `"x-original": true` on an `"image"` property keeps the image as chosen, up to 25 MB, as a workspace file; without it the image is shrunk to 1024 pixels a side and encrypted with the record. The field carries the stored handle, so saving without a new image keeps it, and an image chosen before a failed save is kept for the retry. `ui.crud` stores a newly chosen image with `files.put` and saves its handle; with `"x-original"` the workspace file gets a name of its own, such as `references-1a2b3c4d.png`, never the record's title. With `"x-original"`, `"x-name": "<property>"` also saves the workspace file's name in that property (mark it `"x-input": "hidden"`), for a canvas `file` card or an image link in a note.
- `"x-labels"`: labels for `enum` values, as `{ "value": "Label" }`.

`"x-ref"` says which record a property links to. It does not change the
form. Use it on a string or an array of strings, at the top level or
inside nested objects and arrays:

| `x-ref` | Links to |
|---|---|
| `"note"`, `"task"`, `"event"`, `"project"` or `"routine"` | One of the app's own records |
| `"<extension>/<collection>"`, such as `"study/courses"` | A record of that collection |
| `"any"` | Any of these |

The stored value is a record id or a full [ref](guide.md#7-link-records). A
value with a `/` is always read as a full ref, and links nothing when it
is of another kind than `x-ref` names. With `"any"`, only a full ref
links. A record that was deleted, or that is in another collection, links
nothing.

`"x-input": "note"` already means `"x-ref": "note"`, and
`"x-input": "records"` means `"x-ref": "any"`. A public form never shows a
property with `x-ref`.

The server refuses an extension when an `x-ref`:

- is none of the values in the table;
- names a collection of its own extension that the extension does not declare;
- is on something other than a string or an array of strings;
- is outside `properties` and `items`, such as in `anyOf` or `additionalProperties`; this goes for `"x-input": "note"` and `"records"` too;
- is on a property with `"x-input": "note"` and is not `"note"`;
- is on an array's `items` and differs from the array's own. An array with `"any"` may have a narrower one on its `items`.

A collection of another extension may be missing: it links nothing until
that extension is installed.

The fields are named `f.<property>`, which keeps a property called `name`
or `id` from being removed with the form properties of the same name.

## Record pages and forms

Every record page and edit form in the bundled extensions is built from
these, so they line up the same way: the back link, then the title with
its controls centred on it.

### ui.recordHeader

```js
aquamarine.ui.recordHeader({
  back: { label: "Recipes", go: "" },
  title: recipe.data.title,
  subtitle: "Serves 4, 1 hr",
  media: { image: recipe.data.photo, name: recipe.data.title },
  record: `recipes/${recipe.id}`,
  toggles: [{ label: "Favorite", icon: "star", on: recipe.data.favorite, action: "favorite", value: recipe.id }],
  actions: [
    { label: "Edit", icon: "pencil", go: `${recipe.id}/edit`, key: "e", primary: true },
    { label: "Delete recipe", action: "delete", value: recipe.id, danger: true }
  ]
});
```

The action marked `primary` stays in the row as an outlined button (its
icon alone on a narrow pane). A primary "New <thing>" is filled, and is the
page's only filled button. The rest go in the More menu; `collapse: "never"` keeps another one in
the row. Toggles are icon buttons with `aria-pressed`, drawn pressed while
`on`. `media` draws a photo, or the initials of `name` when there is
none.

### ui.formPage

```js
aquamarine.ui.formPage({
  back: { label: book.data.name, go: book.id },
  title: `Edit ${book.data.name}`,
  action: "save",
  fields: [
    { html: aquamarine.ui.field("Name", html`<input name="name" value="${book.data.name}" required>`, { error: errors.name }) },
    { title: "Details", html: aquamarine.ui.fieldRow(pagesField, shelfField) }
  ],
  error: problem
});
```

Cancel and Save sit beside the title, Save at the right end, as in every
extension form. The row stays in view while the page scrolls. A field that
takes the focus, from Tab, an added row or an error, comes into view with its
label below the row by itself, so a form needs no `scroll-margin`. Save is always enabled; never disable it. Ctrl+Enter saves,
and leaving a changed form, by the back link, Cancel, Escape or Android's
Back, asks
"Discard changes?" first. `ready: true` marks a form the extension filled
in for the person as changed from the start, so leaving it asks too.
`cancel` is the path Cancel goes to (the back link's by default).

Errors go under the field they are about, never in a line under the
heading. Pressing Save first checks what the markup asks for (`required`,
`type="email"`, `min`, `maxlength` and the rest): each field that fails
gets its reason under it ("Required", "Enter an email address, such as
name@example.com", "At least 1"), the first takes focus, and nothing is
sent. Checks only the action can make go in the field's `error` with
`ui.field`; when a form comes back with one, the first field with an
error takes focus. `error` is for a problem with the form as a whole, such
as a photo that could not be saved. It shows by Save: under a form page's
title row, and above the buttons of a short form. When the form comes back
with one, the page scrolls to it. An action that throws while saving a
form shows its message in the same place. New records are titled
"New <singular>" and edits "Edit <name>".

`ui.field(label, input, { error, required, hint })` is one labelled
field, `ui.fieldRow(...fields)` sets fields side by side, and
`ui.repeatRow(html, { remove: { label, action, value } })` is one of
several rows of the same kind with a remove button at its end. When the
buttons that add and remove rows send the form, give each a `name` and a
`value`, and end the remove button's value in `:` and the row's number, as
in `name_remove:0`. Focus then goes to the field of a row just added, and
after a remove to the next row's remove button, or to the add button.

### Selects and dates

Write a plain `<select>` and the app draws it as its own menu button, the
same height as a text field, with the list the app's menus use. The chosen
option shows in full where the row has room. The `<select>` stays in the
form, hidden: its value is what the form sends, `required` still applies,
and a `data-action` on it still runs when the choice changes. Arrow keys,
Enter, Escape and a first letter work as in the app's menus.
`<input type="date">` stays the browser's date field, as in the app's own
task and event forms, at the same height as the other fields.

### ui.inlineForm

```js
aquamarine.ui.inlineForm(html`<input name="idea" aria-label="Gift idea">`, { action: "gift", submit: "Add", cancel: { action: "close-gift" }, error: problem });
```

A short form that opens in place, with Cancel and Save under it at the
right end. It has the same Save, error and leaving rules as `ui.formPage`;
`error` shows above its buttons.

### ui.section

```js
aquamarine.ui.section("Gift ideas", list, { count: gifts.length, action: { label: "Add", icon: "plus", action: "open-gift" } });
```

A heading with an optional count and at most one control at the end of
its row: a quiet `action`, or a `toggle` for something that is on or off.
The action can also be a `go` path or `copy: text`, as in
[ui.overflowMenu](#uioverflowmenu).

```js
aquamarine.ui.section("Daily update", status, { toggle: { on: false, label: "Turn on", action: "turn_on", confirm: "Turn on the daily update?", body: "Once a day, sends the notes you changed to your AI model." } });
```

A toggle is a switch. `label` names what a click does and is the confirm
button's text when `confirm` is set. Put what turning it on means in the
confirm, where the person decides, not in the section.

A section is a heading, an optional count, one optional control and its
content. It has no slot for a line describing the section, and its content
should not be one either: no "Set what someone is to you on their page in
People", no "11 questions left for your memory note". When a section has
nothing to show, leave it out. A short status line, such as "Updating now"
or a failure's reason, is content.

### ui.writingField

```js
aquamarine.ui.writingField("answer_people", answer, { action: "answer", label: "Who are the people you see or talk to most?", placeholder: "Sam, my sister; Ana from work" });
```

Free text the person writes as they would in a note: `label` above as a
quiet heading, then a field with no border and no resize handle that grows
with its text, in the note body's type. It saves as `ui.autosave` does,
with no Save button. A faint tint on hover and focus shows it can be typed
in. Use it for any free-text answer or note that stands on its own; keep
`<textarea>` inside a `ui.formPage` for text saved with the rest of a form.

`placeholder` is an example answer, with no "e.g." in front. A saved answer
is drawn back into the same field, so there is no separate read view. The
`name` must be unique on the page.

### ui.autosave

```js
aquamarine.ui.autosave("notes", person.data.notes, { action: "notes", multiline: true, label: "Notes" });
```

A field that saves a second after typing stops and when it loses focus,
calling `action` with `{ notes: "<text>" }`. A saved field looks like any
other: "Saving…" shows only when a save takes more than 400 ms, and a
failed save shows "Couldn't save." with Retry. Write no caption about
saving next to it.

### Redrawing while someone types

```html
<textarea name="step_ingredients[]" data-refresh="preview"></textarea>
```

A field inside a form with `data-action` that has `data-refresh` sends the
whole form to that action 300 ms after typing pauses, with `op` set to the
attribute's value. Keep what the form holds as a draft and draw the page
again from it, such as the ingredients a recipe step reads. Nothing is
saved. The field being typed in keeps its text and caret through the
render. An input method finishes its word first. Sending the form cancels a
send that is still waiting. In a `ui.list`, the list's Clear button cancels a
waiting search. Any other button, or a changed menu, runs its own action
first and the waiting search is sent right after it.

## ui.undo

Deletes don't ask first. They happen at once and the toast offers Undo,
as everywhere in the app. `ui.undo(fn)` makes that toast's `undo`: a press
runs `fn` once, and what `fn` returns is the action's result.

```js
async action(name, data) {
  if (name === "delete") {
    const book = await aquamarine.records.get("books", data.value);
    await aquamarine.records.delete("books", book.id);
    const undo = aquamarine.ui.undo(async () => {
      await aquamarine.records.create("books", book.data, { id: book.id, tags: book.tags });
      return { go: book.id };
    });
    return { go: "", toast: { text: `Deleted ${book.data.name}`, undo } };
  }
}
```

The button says Undo; pass `{ label }` for other text. Only the last 20
toasts' Undo can still run. An Undo with the usual label is also on the
app's Undo list, so Ctrl+Z (⌘Z) outside a text field runs it, until the
view closes.

## ui.confirm

A button that asks in the app's own dialog before it runs an action. Use
it for what Undo can't take back, such as sending something, not for
deletes:

```js
aquamarine.ui.confirm({ label: "Send", action: "send", value: invite.id, message: "Send this invite?", body: "Ana gets an email." });
```

`confirm` is the dialog's button text (the label by default). Any button
or form can do the same with `data-confirm="<question>"`, plus
`data-confirm-body` and `data-confirm-label`.

## Fitting the pane

Every widget and tab is in a pane with a size class: `compact` (under
420px wide), `medium` (under 640px) or `full`. `render` receives it as
`size` and runs again when it changes:

```js
aquamarine.widgets.register({ kind: "shelf", name: "Shelf", render: ({ view, note, size }) => /* ... */ });
aquamarine.views.register({ id: "books", name: "Books", icon: "book", render: ({ path, size }) => /* ... */ });
```

Use `size` to pick a different layout, for example fewer table columns in
`compact`. For buttons, use [ui.overflowMenu](#uioverflowmenu) and
[ui.adaptiveButton](#uiadaptivebutton). They adapt without rendering
again, because the app's stylesheet picks what shows.

A tab shown in a compact tile beside other panes hides the `h1` of its
`<header>`, because the pane's own header already names it; the header's
actions stay, at the end. On a phone the top bar names the tab, so the
same `h1` is kept only for screen readers and the actions move to the
end. A record's header ([ui.recordHeader](#uirecordheader)) keeps its
title, and in a compact pane its actions move up to the back link's row.
The frame's root has `data-phone="on"` on a phone, for your own
phone rules. In a compact pane the [ui.list](#uilist) search box takes its
own row and the filter and sort menus share the row under it. A medium
pane does the same once there are three menus.

On a touch screen every control the builders draw takes a tap at least
44px each way, and the app does the same for your own markup that uses
its classes: buttons (`btn`, `btn-quiet`, `btn-primary`), text buttons
(`ext-link`), links, tags and checkbox labels. Rows of text buttons in a
`ui.section` list grow to 44px so neighbours don't share a tap. Nothing
can depend on hover: put an action in a button or `ui.overflowMenu`, and
keep `title` for information that is also shown somewhere else. Android's
Back closes an open menu or suggestion list first, then goes back through
the tab's pages.

## ui.overflowMenu

A row of buttons that moves actions into a "More" menu as the pane
narrows. It lays buttons out like the app's own screen headers:
secondary actions as outlined buttons, then the More menu,
then the primary action as the one filled button at the end.

```js
aquamarine.ui.overflowMenu([
  { label: "Export", icon: "download", action: "export", collapse: "medium" },
  { label: "Settings", icon: "settings", go: "settings", collapse: "always" },
  { label: "Delete all", icon: "trash", action: "wipe", confirm: "Delete every book?", danger: true },
  { label: "New book", icon: "plus", go: "new", key: "n", primary: true }
], { label: "More book actions" });
```

Each action has a `label` and exactly one of `action`, `go`, `command`,
`export`, `copy`, `url` or `ask: true`. Views use `action` and `go`; widgets use `command`.
In a view, `copy: text` copies that text and the app says "Copied"; the
extension needs no action of its own for it. In a view, `url: address` opens
the address the way a `data-url` button does.
In a view, `export: "<collection>"` saves one of the extension's own
collections as a CSV file, made by the app on this device: `id`, the
collection's declared fields, any other field, then `workspace_tags`,
`created_at` and `updated_at`. In a view,
`ask: true` makes an "Ask about this" action that asks the app's AI about the
record marked by the closest `data-record` around the menu. The other fields are
`icon`, `value`, `key`, `confirm`, `body`, `danger` and `primary`, which work as
they do on [ui.confirm](#uiconfirm) and [keyboard shortcuts](#keyboard-shortcuts),
and `title`, the tooltip (the label by default). `confirm` is the question, `body`
the line under it, and the dialog's button repeats the label.

Give at most one action `primary`: the one that creates something on this
screen. It always comes last, never moves into the menu, and shows only
its icon in a compact pane. Put actions that open another screen or a
settings dialog in the menu with `collapse: "always"`.

`collapse` is the largest size at which the action is in the menu:
`"compact"` (the default), `"medium"`, `"always"` or `"never"`. At that size and
smaller the action leaves the row. An action with an icon and a `collapse`
of `"compact"` or `"never"` shows only its icon at `medium` and smaller; its label is
still the accessible name and tooltip. An action with no icon keeps its
text until it moves. `"never"` keeps the action in the row at every size,
and `"always"` keeps it in the menu.

In a view's header, put controls that change how the view shows its data
(a view switch, filters) before the menu in the header's `.actions`; the
app draws a divider between them and the actions.

`key` shortcuts keep working when the button is in the menu. `label` names
the More button (default "More actions").

Every item in the menu has an icon. An item with no `icon` gets one from the
first word of its label (Edit, Rename, Delete, Remove, Archive, Favorite,
Share, Download, Open, Add, New, Ask, Settings), or an empty slot so the
labels stay in line. `danger` items are red; put them last.

## ui.rowMenu

The ⋯ menu at the end of one row of a list, with the same items a record's
page puts in its More menu:

```js
`<li data-record="books/${b.id}"><button type="button" data-go="${b.id}">${title}</button>` +
  aquamarine.ui.rowMenu([
    { label: "Edit", go: `${b.id}/edit` },
    { label: "Archive", action: "archive", value: b.id },
    { label: "Delete book", action: "delete", value: b.id, danger: true }
  ]) + `</li>`
```

Put it last in an `<li data-record="<collection>/<id>">` whose first child is
the row's `data-go` or `data-note` button. The ⋯ shows while the pointer is
over the row or the row has focus, in the place of the row's `ext-aside`. On
touch screens and in the e-ink look it always shows, beside the aside.

Right-clicking the row opens the app's own menu with Open (the row's
own button), then these items, then Extension settings. A row without a
`rowMenu` gets Open and Extension settings. Row actions run on the list's
path, not the record's, so give each one the record's id as `value` and
read it in the action. Items take the fields of an
[overflowMenu](#uioverflowmenu) action except `collapse`, `primary` and `key`.

## ui.contextMenu

Right-click actions for a record that shows no ⋯ button, such as a card,
a calendar entry or a chart's point:

```js
`<div class="card" data-record="books/${b.id}"><strong>${title}</strong>` +
  aquamarine.ui.contextMenu([
    { label: "Mark read", action: "read", value: b.id },
    { label: "Delete book", action: "delete", value: b.id, danger: true }
  ]) + `</div>`
```

Put it inside the element marked `data-record`. Nothing shows on the page.
Right-clicking the record, holding it on a touch screen or pressing
Shift+F10 on it opens the app's menu with these items, after Open when the
record is an `<li>` whose first child is a `data-go` or `data-note` button,
and before Extension settings. Danger items go last. Items take the same fields as
[ui.rowMenu](#uirowmenu) items, and actions run on the view's path, so give
each one the record's id as `value`. A row that has a `rowMenu` doesn't need
one: its ⋯ items are offered already.

## ui.adaptiveButton

A button with an icon and a label that drops the label in a narrow pane:

```js
aquamarine.ui.adaptiveButton({ label: "Refresh", icon: "refresh", action: "refresh", iconOnly: "medium" });
```

It takes the same fields as an `overflowMenu` action, and `icon` is
required. `iconOnly` is the largest size at which only the icon shows:
`"compact"` (the default), `"medium"` or `"never"`. The label stays as the
accessible name and tooltip.

## Icons

Extension HTML cannot contain SVG, so the app draws icons from a fixed
set: `archive`, `book`, `bot`, `box`, `briefcase`, `calendar`, `check`,
`check-square`, `chef-hat`, `circle`, `circle-check`, `circle-dashed`,
`circle-x`, `credit-card`, `download`, `file`, `film`,
`filter`, `folder`, `gift`, `graduation-cap`, `heart`, `home`, `hourglass`,
`map-pin`, `more`, `music`, `palette`, `pencil`, `plus`, `quote`, `refresh`,
`search`, `settings`, `share`, `star`, `tag`, `target`, `trash`, `upload`,
`user`, `users`, `utensils` and `x`. A reference claim's `icon` takes the same
names. The builders take these names as `icon`. Your own markup can use
`<span data-icon="plus"></span>`.

## Toasts and Undo

An action can return a line for the status bar, with a button that runs
another action:

```js
async action(name, data) {
  if (name === "archive") {
    await aquamarine.records.update("books", data.value, { archived: true });
    return { toast: { text: "Archived", undo: { action: "unarchive", value: data.value, label: "Undo" } } };
  }
  if (name === "unarchive") await aquamarine.records.update("books", data.value, { archived: null });
}
```

`{ toast: "Saved" }` shows text alone. The text is plain, up to 200
characters.

## ui.date

```js
aquamarine.ui.date("2026-11-05")               // 5 Nov
aquamarine.ui.date(record.updated_at, { relative: true })  // 3 h ago
aquamarine.ui.date(task.due_on, { weekday: true })         // Tue 5
```

A `<time>` with the full date and time on hover, written in the
workspace's date format and the person's time format, as the app's own
dates are. A date without a time (`YYYY-MM-DD`) is that day wherever the
person is, and `--MM-DD` is a day with no year, such as a birthday whose
year is unknown. The year shows when it is not this year.

`relative` writes an age as the app does: "just now", "5 min ago" and
"3 h ago" within a day, then the date with its weekday, "Tue 5 Jan". A day
ahead is "in 3 days". `weekday` is for a due date: "today", "tomorrow" or
"Tue 5" within six days, then "Sat 12 Dec". Write "due" before it in
lower case. An app of version 0.1.12 or older ignores `weekday` and writes the
plain date. A time with no zone, such as `2026-11-05T14:00`, shows as written.

## ui.stats

```js
aquamarine.ui.stats([
  { label: "Read this year", value: 14 },
  { label: "Pages", value: "4,210", hint: "≈ 12 a day" }
]);
```

In a widget the numbers have no boxes. A widget narrower than 300 px shows
each one as a row, with its label on the left and its value on the right.

## ui.progress

```js
aquamarine.ui.progress(3, 10, { label: "Chapters" })   // Chapters ▬▬▬──── 3 / 10
```

`text` replaces "3 / 10".

## ui.checklist

```js
aquamarine.ui.checklist(steps, { action: "tick", label: (s) => s.text, checked: (s) => s.done, value: (s) => s.id });
```

Ticking calls `action("tick", { value: true, item: "<id>" })`. `value(item)`
defaults to `item.id`.

## ui.note

```js
aquamarine.ui.note(page.id, page.title)
```

A link that opens one of the workspace's pages. Getting a page's title
needs `read:notes`; the link itself needs no scope. Widgets can use it
too.

## ui.notePicker

```js
html`<label class="ext-field"><span>Related page</span>${aquamarine.ui.notePicker("page", book.data.page)}</label>`
```

A text box that suggests the workspace's pages by title as the person
types, and sends the chosen page's id as `page`. Options: `placeholder`,
`required`, and `kind: "folder"` to offer only folders. The extension sees
only the id of the page the person picks; reading it needs `read:notes`.

## ui.tagPicker

```js
aquamarine.ui.tagPicker("tags", book.tags)
```

Chips with a text box that suggests the workspace's tags. Enter or a
comma adds what was typed, Backspace removes the last chip. It sends
`tags[]`, so the action gets `tags` as a list. Save it as the record's
tags with `records.update(collection, id, data, { tags })`.

## ui.tag

```js
aquamarine.ui.tag("family")
aquamarine.ui.tag("family", { link: false })
```

A tag chip in the colour the workspace gave the tag. Clicking it opens the
tag's page, which lists the notes, tasks and records that have it. Inside a
row that is itself a button, pass `link: false`: the chip is drawn but the
row's click still opens the row.

## ui.recordPicker

```js
aquamarine.ui.recordPicker("refs", entry.data.refs)
```

Chips with a text box that finds records of every running extension whose
manifest lists `references`, such as people or recipes, by their title, and
then the app's own notes, tasks, events, projects and routines. It sends
`refs[]`, a list of `"<extension>/<record id>"`, such as
`"aquamarine/project-<id>"` for a project. The app fills in the titles. An
extension can link another's records without being able to read them.

```js
aquamarine.ui.recordPicker("project", entry.data.project ? [entry.data.project] : [], { placeholder: "Add a project", kinds: ["project"] })
```

`kinds` limits what it offers, for a field that takes only some kinds of
record. It names them as `x-ref` does: `"note"`, `"task"`, `"event"`,
`"project"`, `"routine"` or `"<extension>/<collection>"`. An app of version
0.1.11 or older ignores it and offers every kind, so check the refs when you
save and show a message beside the field.

## ui.recordLink

```js
aquamarine.ui.recordLink("recipes/0b9e…")
```

A link that shows the record's current title, with its reference prefix,
and opens it in its extension's tab. It reads "Unavailable" when that
extension is off or the record was deleted.

## ui.choicesPicker

```js
aquamarine.ui.choicesPicker("with", people.map((p) => ({ value: p.id, label: p.data.name })), entry.data.with_ids, { label: "With" })
```

Chips with a text box that finds the given options as you type. Backspace
in the empty box removes the last chip. It sends `with[]`, the chosen
values, so the action gets `with` as a list.

## ui.sortable

```js
aquamarine.ui.sortable(steps, { action: "reorder", label: (s) => s.text, value: (s) => s.id });
```

The person drags an item, or focuses it and presses Alt+Up or Alt+Down.
On a touch screen they drag it by its grip, and a swipe anywhere else on
the row scrolls the page.
Each move calls `action("reorder", { order: ["<id>", ...] })` with every
item's value in the new order.

## ui.chart

```js
aquamarine.ui.chart({ type: "bar", label: "Books a month", data: [{ label: "Sep", value: 3 }, { label: "Oct", value: 5 }] });
aquamarine.ui.chart({ type: "spark", data: [3, 5, 2, 6, 4] });
```

- `type`: `bar`, `line` or `spark` (a small line with no axes, to sit in a row or a widget).
- `data`: numbers, or `{ label, value }`. Up to 120 points.
- `format(value)`: the text the tooltip, the table and the axis show for a value.

The app draws the chart in the theme's accent color, with a tooltip on
hover or a tap and a table for screen readers. Charts work in widgets as well as
tabs.

## ui.tabs

```js
const tabs = [
  { label: "About", go: record.id, icon: "user" },
  { label: "Gifts", go: `${record.id}/gifts`, icon: "gift", count: 3 }
];
aquamarine.ui.html`
  ${aquamarine.ui.tabs(tabs, path, { label: `About ${name}`, panel: "person-page" })}
  <div id="person-page">${section}</div>`
```

A row of tabs that split a page into sections. Each `go` is a path of the
view, as for `data-go`. The tab whose `go` equals `current` (the second
argument, usually the `path` that `render` received) is marked as the one
shown.

- `label` on the row is the name a screen reader announces for it. It
  defaults to "Sections".
- `panel` is the id of the element that holds the shown section. The app
  gives that element `role="tabpanel"` and the chosen tab's name, and a
  `header` at its top looks like the one of a view.
- `count` shows a number next to the label. 0 shows nothing.
- `disabled` greys the tab out.
- `icon` is a name from the [icon list](#icons). It shows only in the Tiles
  look.

The row looks like the app's own tabs. Under Settings > Appearance > Tabs
the person chooses the look: in Text, tabs that don't fit go into a More
menu; in Tiles, every tab shows in a grid with its icon. On a phone, tiles
that would take more than two lines take one line that scrolls sideways,
except on e-ink. On the page that a collection's
[listing](api.md) names, the app shows a row that has a tab for the path `""`
as the first tabs of its own row, before the person's saved views, and not in
your page. Left, Right, Home and End move between the tabs, and Up and
Down do as well in the grid. Choosing a tab by click adds a step to the
history; these keys replace the current one.

Don't use tabs for a choice of view, such as table or board: that is an
`ext-toggle`.

## ui.image

```js
aquamarine.ui.image(recipe.data.photo, { alt: recipe.data.name })
aquamarine.ui.image(person.data.photo, { round: true })
```

Draws an image stored with `aquamarine.files.put`. `handle` is the string
that `put` returned. `alt` is the text for a screen reader; leave it empty
for a picture that only decorates. `round` crops the image to a small
circle, for a portrait. Nothing shows when the handle is empty or the
image cannot be opened, so you can pass `record.data.photo` without
checking it. Needs no scope.

## ui.imageInput

```js
html`<label class="ext-field"><span>Photo</span>${aquamarine.ui.imageInput("photo", { label: "Add a photo" })}</label>`
```

A form field for choosing a photo. The app shrinks it to at most 1024
pixels a side and submits it as a JPEG `data:` URL in the field `name`.
Nothing is submitted when no photo was chosen. `label` is the button's
text and defaults to "Choose a photo".

With `original: true` the field submits the PNG, JPEG, WebP or GIF as
chosen, up to 25 MB, for a library that keeps full-size images. Store it
with `files.put(data.photo, { attach: true, name })` (or without `attach`
when it is at most 10 MB). A larger file, or another type, is not
submitted, and the button says "That photo could not be read".

The field gives you a `data:` URL, not a stored file. Store it in the
action, in this order: put the new file, update the record, and only then
delete the old file. A failure part-way then leaves the record pointing at
a file that exists.

```js
if (name === "save") {
  const before = (await aquamarine.records.get("recipes", id)).data;
  const recipe = { name: data.name };
  if (String(data.photo).startsWith("data:image/")) recipe.photo = await aquamarine.files.put(data.photo);
  await aquamarine.records.update("recipes", id, recipe);
  if (recipe.photo && before.photo) await aquamarine.files.delete(before.photo).catch(() => {});
}
```

A form that fails validation renders again without the chosen photo. To
keep it, carry the `data:` URL in a hidden field, as the recipes
extension does. Deleting a record does not delete its images: call
`files.delete` first.

## ui.mentions

```js
aquamarine.ui.mentions(record.id, { empty: `Nothing links ${name} yet.` })
```

A list of links to everything that links one of the extension's records,
for a "Linked from" section: notes, tasks, calendar events, and records of
extensions whose manifest declares `links` (see
[Link records](guide.md#7-link-records)). The app
fills the list in, so the extension needs no scope and never sees what
links the record. `empty` is the text shown when nothing does; with
`empty: ""` the `section` around the list is left out instead, heading and
all. To get the notes into your own code, use `notes.mentioning(recordId)`
with `read:notes`.

`noteAction: { action, label }` adds a button labelled `label` to each
note's row. Clicking it sends `action` with `value` set to JSON of that
note's `title` and `date` (`YYYY-MM-DD`: the note's `date` property, or else
the day it was last edited). People uses it for "Log as hangout". Only the
note the person clicks reaches the extension.

## ui.suggestions

```js
aquamarine.ui.suggestions(html, {
  collection: "interactions", record: person.id, owner: "person_ids",
  kind: "kind", date: "date", time: "time", text: "summary", refs: "refs"
})
```

The place on a record's page where the AI's waiting changes to a collection
show. `owner` is the field that names the page's record, as an id or a list of
ids. `kind`, `date`, `time`, `text` and `refs` name the fields a row shows; only
`owner` is required. The app draws each row and its buttons. The extension never
sees a change, can't accept or dismiss one, and needs no scope.

Mark the entries in `html` so that a row lands in its place:

- `data-entry="<record id>"` on an entry's `<li>`: a change or deletion of that
  record shows in its place.
- `data-entry-date="YYYY-MM-DD"` on every `<li>`: a new entry goes in by its
  date, newest first.
- `data-group` on each section with a heading and a list: `upcoming`, a year
  such as `2026`, or `undated`. The app adds a missing section.

Without groups, new entries go by date into the list that holds the dated ones.
With no dated entries the rows are listed at the end of the slot, so an empty
`html` works on a page that shows no entries. For a tab that has nowhere to show
them, pass `at`, the path of the tab that does: that tab gets a dot.

The words come from the collection's schema: `x-labels` on the `kind` field
names each value ("Met up"), and `x-nouns` gives the word on the button where it
differs ("Log meetup"). Changes that no slot shows stay in the list above the
view. `ui.suggestions` is missing in older versions of the app, so check for it
before you call it.

## ui.part

```js
aquamarine.ui.part("tasks", tasks.map((t) => t.id))
```

A part of a page that the app draws in place, in its own style, and whose
buttons only the app answers. The extension never sees what the part holds or
which button was pressed. Only the Goals, People, and Organisations and
places extensions get parts. In any other nothing shows, because an extension could hide a part and lay it over a button
of its own. `ui.part` is missing in older versions of the app, so check for it
before you call it.

- `"tasks"`, with a list of task ids: a row for each of them that is open, with
  the app's own tick, the title, which opens the task, and the due date.
  Ticking works offline and has the app's Undo, so the extension doesn't need
  `write:tasks`. It needs `read:tasks`; without it nothing shows. The view is
  drawn again when a task changes.
- `"goal-step"` and `"goal-keeper"`, with a goal's id: what the
  [Goal keeper](../behaviour/agents/standing.md#goal-keeper) suggests next, and
  its switch. Only in Goals.
- `"facts"`, with the id of one of the extension's own records: which records
  were [merged into it](../behaviour/records/merge.md#merged-from), and what
  [notes say](../behaviour/ai/facts.md#the-list) about it. Only in People, and
  Organisations and places.

## ui.history

```js
aquamarine.ui.history(record.id)
```

A quiet button, "History" or `label`, that opens the record's History in
Activity: who changed it and when, with Undo where it works. Put it in a
record page's header or menu row. The app checks that the record is one of
the extension's own and leaves the button out otherwise, so it needs no
scope and the extension never sees the changes.

## ui.marks

```js
aquamarine.ui.marks(task.id, { kind: "task", empty: "No changes yet." })
```

The changes the person's agents, workflows and MCP clients made to a note,
task or event since the person last looked at its marks, and the ones still
waiting. Each row shows who made it, its summary, "Saved" or "Waiting", and
when. Rows have no buttons: the person accepts, dismisses and undoes
changes on the record itself.

- `kind` is `"note"`, `"task"` or `"event"`. Left out, the app finds a note
  or task by its id and takes anything else as an event.
- The app fills the list in only when the extension's scopes read that kind
  (`read:notes`, `read:tasks` or `read:calendar`), and leaves it out
  otherwise. The extension never sees the list, the text a change replaced,
  or a change's arguments.
- An extension's own records have no marks, so the list stays empty for
  them.

## Keyboard shortcuts

Any button with `data-key` is clicked when the person presses that key
while the tab is on screen and they are not typing in a field:

```html
<button class="btn" data-go="new" data-key="n">New book</button>
```

Use a single letter or a key name such as `Escape`. Shortcuts with Ctrl,
Alt or Cmd are left to the app. On a field, `data-key` moves the cursor
there: the search field of `ui.list` and `ui.crud` has `data-key="/"`.

## Paging records

`records.list` returns up to 500 records. To read past them, pass
`offset`:

```js
const next = await aquamarine.records.list("books", { limit: 500, offset: 500 });
```

`ui.crud` does this itself.
