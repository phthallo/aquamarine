# Components

An extension draws its screens as trees of the app's own components. It
does not write HTML or CSS. The app checks each tree, draws it in the
person's theme, and sends the extension an event when the person uses a
component. This page shows how to build trees with `aquamarine.ui`. Every
node, prop, limit and event is listed in the kit reference,
`docs/extensions/kit-reference.md` in the repository.

## UI builders

`aquamarine.ui` has one function for each node kind. The name is the kind
in camel case: `text-field` is `ui.textField`, `action-bar` is
`ui.actionBar`.

```js
const ui = aquamarine.ui;

ui.stack([
  ui.heading("Reading list"),
  ui.text("Nothing to read yet.", { tone: "muted" }),
  ui.button({ label: "Add a book", variant: "primary", action: "add" })
]);
```

How each builder takes its arguments:

| Kinds | Call | Result |
| --- | --- | --- |
| `stack`, `row`, `columns`, `card`, `section`, `form` | `ui.card(children, props)` or `ui.card(props)` | `{ "card": { ...props, "children": children } }` |
| `heading`, `text` | `ui.heading("Books", props)` or `ui.heading(props)` | `{ "heading": { ...props, "text": "Books" } }` |
| Every other kind | `ui.button(props)` | `{ "button": { ...props } }` |

A builder only builds the object. It does not check the props. The app
checks the whole tree when the render returns, and shows an error notice
instead of a tree it refuses. The notice names the path of the first
problem, such as `/stack/children/1/button/variant`. Limits: 6 levels deep,
500 nodes and 200 KB of JSON for an extension's render.

`row` holds only `button`, `back-button`, `link`, `badge` and `chip`. Put
other nodes in a `stack` or `columns`.

## ui.form

A form groups inputs and sends them together. Give every input inside it a
`name`.

```js
ui.form([
  ui.textField({ name: "title", label: "Title", required: true }),
  ui.textField({ name: "author", label: "Author" }),
  ui.select({ name: "shelf", label: "Shelf", value: "reading",
    options: [{ value: "reading", label: "Reading" }, { value: "wishlist", label: "Wishlist" }] })
], { label: "Add a book", action: "add", submit: "Add", cancel: "close" });
```

On submit, the widget's or view's `action` is called with `("add", fields)`,
where `fields` is `{ title, author, shelf }`. A required field left empty
sends nothing; the app shows the problem beside the field. To show a
problem of your own, return a tree with `error` set on the form or on the
field.

An input with its own `action`, outside a form or inside one, sends an event
at every change. Inputs start again from the values in the tree each time
the extension returns a new tree, so put the current values back in the tree
you return.

## ui.list

Rows with a title, subtitle, trailing text and initials. With an `action`,
activating a row calls it with the row's `value`.

```js
ui.list({
  label: "Books",
  empty: "No books yet.",
  action: "open",
  items: books.map((b) => ({ title: b.data.title, subtitle: b.data.author, value: b.id }))
});
```

## ui.table

A table of text cells. With an `action`, activating row `i` calls it with
`values[i]`.

```js
ui.table({
  label: "Books",
  columns: [{ title: "Title" }, { title: "Pages", end: true }],
  rows: books.map((b) => [b.data.title, String(b.data.pages)]),
  action: "open",
  values: books.map((b) => b.id)
});
```

Every cell is a string, and every row has one cell per column. A table
cannot hold other nodes. It cannot be sorted by the person; sort the rows in
the extension.

## ui.tabs

Tabs split one screen into sections. The tree does not remember which tab
is chosen: keep it in the path of a view, in a setting or in a record, and
send it back as `selected`.

```js
ui.tabs({
  label: "Person",
  action: "show",
  selected: tab,
  items: [{ label: "About", value: "about" }, { label: "Gifts", value: "gifts", count: "3" }]
});
```

## ui.actionBar

A group of actions that collapses into a menu in a narrow pane. Use it for a
screen's main actions.

```js
ui.actionBar({
  label: "Book actions",
  actions: [
    { label: "Add book", icon: "plus", primary: true, action: "add" },
    { label: "Delete", icon: "trash", danger: true, action: "delete", value: id }
  ]
});
```

`collapse` on an action is `compact`, `medium` or `never` (default
`compact`). It sets when the action moves into the menu in a narrower pane.

## Other content nodes

| Builder | Shows |
| --- | --- |
| `ui.stat({ label, value, hint })` | A large number with a label |
| `ui.facts({ label, items: [{ term, value }] })` | Term and value pairs |
| `ui.progress({ label, value, max })` | A progress bar |
| `ui.chart({ label, kind, summary, points })` | A bar, line or `spark` chart, with a text summary for screen readers |
| `ui.badge`, `ui.chip` | A short label, or a label that can run an action |
| `ui.notice({ kind, text })` | A message such as an error |
| `ui.empty({ kind, text, button, action })` | An empty, loading, error or deleted state with an optional button |
| `ui.loading({ text })` | A loading state |
| `ui.separator()` | A divider |
| `ui.link({ label, kind, action, value })` | A link that sends an event; it opens nothing itself |
| `ui.backButton({ label, action })` | A back button that sends an event |

Inputs are `ui.textField`, `ui.textArea`, `ui.checkbox`, `ui.switch`,
`ui.select`, `ui.segmented`, `ui.checklist` and `ui.dateField`.

## Fitting the pane

A widget or view render gets `size`, one of `compact`, `medium` or `full`.
Return a smaller tree for a smaller size. Word count shows the word count
alone when `size` is `compact`:

```js
if (size === "compact") return ui.stack([words, ui.row([button])]);
```

The app draws widgets for the `medium` size for now.

## Icons

`icon` on a button or an action takes a name from the kit's fixed list, such
as `plus`, `trash`, `search`, `calendar` or `check`. The list is in the kit
reference. A name outside it makes the tree invalid.

## Toasts

An action or command returns `{ toast: "Saved" }` to show a line in the
status bar. The app does not show a widget's toast yet, and a toast has no
undo button.

## What is not available

The kit has no node for these, so an extension cannot show them yet:

- images, or a field to choose an image;
- a field that picks a note, a tag or a record;
- the notes, tasks and events that link to a record;
- a link that opens a web address;
- table cells that span columns, or tables the person sorts;
- lists the person reorders by dragging.

A tree has no custom CSS or HTML. The app's theme styles every node.
