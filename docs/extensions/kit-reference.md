# Kit reference

The reference for extensions built on the Rust and Slint client. An extension describes its screen as a JSON tree of kit components. The app validates the tree, shows it, and sends the extension an event whenever the person uses a component. This page lists every node, event, slot and validation error.

The code is the source of truth: `crates/aquamarine-kit/src/extension/` (`schema.rs`, `render.rs`, `slots.rs`). The tree below is checked by `Node::from_json`; a tree that passes is shown as written.

## Tree format and versioning

A node is a JSON object with exactly one key, its kind. The value is an object of props:

```json
{ "button": { "label": "Save", "variant": "primary", "action": "save" } }
```

| Rule | Detail |
| --- | --- |
| Containers | `stack`, `row`, `columns`, `card`, `section` and `form` hold nodes in a `children` list. No other node has children. |
| Unknown props | Rejected. The error lists the allowed props. |
| `null` | Counts as the prop being absent. |
| Strings | `label`, `title` and similar required text props must not be empty or blank. Optional text props default to `""`. |
| Action ids | 1 to 64 characters from lowercase letters, digits, `-`, `_`, `.` and `:`. |
| Props | Names, variants, tokens, labels and values only. There is no way to set a colour, size or font (see [Theming and accessibility](#theming-and-accessibility)). |

### Version

`aquamarine_kit::extension::VERSION` is `"1.0.0"` (semver). The tree itself carries no version field.

| Change to the vocabulary | Version bump |
| --- | --- |
| New node, prop or allowed value | minor |
| Removed or changed node, prop or allowed value | major |

### Limits

| Limit | Value | Error |
| --- | --- | --- |
| Nesting depth, the root being depth 1 | 6 | `TooDeep` |
| Nodes in one tree | 500 | `TooManyNodes` |
| Items in one list prop (`children`, `actions`, `points`, `items`, `columns`, `rows`, `values`, `options`) | 500 each | `TooManyItems` |
| JSON size | 1 048 576 bytes (1 MiB) | `TooLarge` |

## Building a tree in a JavaScript extension

A JavaScript extension never calls the kit. It returns a tree from a widget's or a view's `render`, and the app passes the JSON to `Node::from_json`. A tree the kit refuses is not shown; the person sees an error notice with the validation error instead.

`aquamarine.ui` has one builder for each kind in `KINDS`. The name is the kind in camel case: `text-field` is `ui.textField`, `back-button` is `ui.backButton`, `action-bar` is `ui.actionBar`, `date-field` is `ui.dateField`.

| Kinds | Call | Same as |
| --- | --- | --- |
| `stack`, `row`, `columns`, `card`, `section`, `form` | `ui.stack(children, props)` or `ui.stack(props)` | `{ "stack": { ...props, "children": children } }` |
| `heading`, `text` | `ui.text("Hello", props)` or `ui.text(props)` | `{ "text": { ...props, "text": "Hello" } }` |
| Every other kind | `ui.button(props)` | `{ "button": { ...props } }` |

A builder only makes the object. It checks nothing, and it adds no props of its own. A `null` or missing `props` is an empty object. Because the builders return plain objects, you can write the object by hand, or change the result before you return it.

```js
const ui = aquamarine.ui;

aquamarine.widgets.register({
  kind: "books",
  name: "Books",
  render() {
    return ui.card([
      ui.stat({ label: "Read", value: "12" }),
      ui.form([ui.textField({ name: "title", label: "Title", required: true })],
        { label: "Add a book", action: "add-book" })
    ], { title: "This year" });
  }
});
```

The extension gets events back through the widget's or view's `action(name, data, ctx)`. `name` is the node's action id. `data` is the object of fields for a form submit and `{ value }` for any other event; `value` is the string in the [Events](#events) table. An action may return `{ go, toast }`. See the [extension API](api.md#trees-and-events).

An extension's render is held to the kit limits above and to 200 KB of JSON.

`ExtensionHost::show`, `replace` and `remove`, and `Slots`, are for the app. An extension does not call them. It reaches the screen only through the widgets, views and commands it registers, and the app decides where each one shows.

## Node kinds

There are 33 kinds, in four groups.

| Group | Kinds |
| --- | --- |
| [Containers](#containers) | `stack`, `row`, `columns`, `card`, `section`, `form` |
| [Content](#content) | `heading`, `text`, `badge`, `chip`, `notice`, `empty`, `loading`, `separator`, `progress`, `stat`, `chart`, `facts`, `table`, `list` |
| [Navigation](#navigation) | `button`, `action-bar`, `back-button`, `link`, `tabs` |
| [Inputs](#inputs) | `text-field`, `text-area`, `checkbox`, `switch`, `select`, `segmented`, `checklist`, `date-field` |

In the tables, "required" means the tree is rejected without the prop. `action` and `value` on a node that runs something are described once in [Events](#events).

### Shared: running an action

Nodes that run an action (`button`, `back-button`, `link`, action-bar actions, and `chip` and `empty` when given an action) take:

| Prop | Type | Required | Default |
| --- | --- | --- | --- |
| `action` | action id | yes (optional on `chip`; on `empty` only with `button`) | none |
| `value` | string | no | `""` |

### Shared: field props

Every input takes these. Which ones apply differs per input, as the last three columns show.

| Prop | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `name` | string, not empty | inside a `form` | none | Key of the field in the form's submitted object. Unique in its form. |
| `label` | string | yes | none | Read by screen readers. |
| `hint` | string | no | `""` | Not on `segmented` or `checklist`. |
| `error` | string | no | `""` | Error text shown with the field. |
| `required` | boolean | no | `false` | Only on `text-field`, `text-area`, `select` and `date-field`. |
| `disabled` | boolean | no | `false` | |
| `action` | action id | no | none | When set, runs on every change. See [Events](#events). |

### Containers

#### stack

Children one under another.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `children` | list of nodes | no | any node | `[]` |

```json
{ "stack": { "children": [ { "heading": { "text": "Books" } } ] } }
```

Events: none.

#### row

Short nodes side by side.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `wraps` | boolean | no | | `false` |
| `children` | list of nodes | no | `button`, `back-button`, `link`, `badge`, `chip` only | `[]` |

```json
{ "row": { "wraps": true, "children": [ { "badge": { "label": "Synced", "tone": "success" } } ] } }
```

Events: none (the children have their own).

#### columns

Children side by side in columns of equal width.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `children` | list of nodes | no | any node | `[]` |

```json
{ "columns": { "children": [ { "stat": { "label": "Read", "value": "12" } }, { "stat": { "label": "Pages", "value": "3,840" } } ] } }
```

Events: none.

#### card

A bordered group with a title.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `title` | string | yes | | none |
| `soft` | boolean | no | | `false` |
| `children` | list of nodes | no | any node | `[]` |

```json
{ "card": { "title": "This year", "children": [ { "progress": { "label": "Goal", "value": 12, "max": 20 } } ] } }
```

Events: none.

#### section

A titled part of a page, with an optional count.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `title` | string | yes | | none |
| `count` | string | no | | `""` |
| `children` | list of nodes | no | any node | `[]` |

```json
{ "section": { "title": "Books", "count": "3", "children": [] } }
```

Events: none.

#### form

Groups inputs and submits them together. A form cannot be inside another form. Every input inside it needs a unique `name`.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `label` | string | yes | | none |
| `action` | action id | yes | | none |
| `submit` | string | no | | `"Save"` |
| `cancel` | action id | no | | none (no Cancel button) |
| `cancel-label` | string | no | needs `cancel` | `"Cancel"` |
| `error` | string | no | | `""` |
| `children` | list of nodes | no | any node | `[]` |

```json
{
  "form": {
    "label": "Add a book",
    "action": "add-book",
    "cancel": "close-form",
    "children": [ { "text-field": { "name": "title", "label": "Title", "required": true } } ]
  }
}
```

Events: submit runs `action`; Cancel runs `cancel`. See [Form events](#form-events).

### Content

#### heading

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `text` | string | yes | | none |
| `level` | integer | no | 1 to 3 | `1` |

```json
{ "heading": { "text": "Reading log", "level": 1 } }
```

Events: none.

#### text

A paragraph of text.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `text` | string | yes | | none |
| `tone` | string | no | `normal`, `muted`, `danger`, `ok` | `normal` |
| `style` | string | no | `body`, `lede`, `mono`, `pre`, `hint`, `eyebrow` | `body` |
| `max-lines` | integer | no | 1 to 100 | `0` (no limit) |

```json
{ "text": { "text": "Books you are reading.", "style": "lede", "tone": "muted" } }
```

Events: none.

#### badge

A short status label.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `label` | string | yes | | none |
| `tone` | string | no | `neutral`, `success`, `warning`, `error` | `neutral` |

```json
{ "badge": { "label": "Synced", "tone": "success" } }
```

Events: none.

#### chip

A tag or filter. It is a button when it has an `action`, and static text otherwise.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `label` | string | yes | | none |
| `kind` | string | no | `plain`, `tag`, `quiet` | `plain` |
| `count` | string | no | | `""` |
| `action`, `value` | | no | see [running an action](#shared-running-an-action) | none |

The app's `project` and `add` chip kinds are not available to extensions.

```json
{ "chip": { "label": "History", "count": "4", "action": "filter", "value": "history" } }
```

Events: with `action`, runs it on activation.

#### notice

A message in the page.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `text` | string | yes | | none |
| `heading` | string | no | | `""` |
| `kind` | string | no | `ok`, `warning`, `error` | `error` |

```json
{ "notice": { "heading": "Sync paused", "text": "Changes are saved on this device.", "kind": "warning" } }
```

Events: none.

#### empty

An empty, loading, error or deleted state, with an optional button.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `text` | string | no | | `""` |
| `kind` | string | no | `empty`, `loading`, `error`, `deleted` | `empty` |
| `button` | string (label) | no | not blank; needs `action` | none |
| `action`, `value` | | with `button` | see [running an action](#shared-running-an-action) | none |

`button` and `action` go together: one without the other is rejected.

```json
{ "empty": { "text": "No highlights yet", "button": "Add highlight", "action": "add-highlight" } }
```

Events: the button runs `action`.

#### loading

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `text` | string | no | | `"Loading"` |

```json
{ "loading": { "text": "Loading covers" } }
```

Events: none.

#### separator

A dividing line. It takes no props; write `{ "separator": {} }`.

#### progress

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `label` | string | yes | | none |
| `value` | number | yes | finite | none |
| `max` | number | no | greater than 0 | `100` |
| `text` | string | no | | `""` |

```json
{ "progress": { "label": "Yearly goal", "value": 12, "max": 20, "text": "12 of 20" } }
```

Events: none.

#### stat

A large value with a label.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `label` | string | yes | | none |
| `value` | string | yes | | none |
| `hint` | string | no | | `""` |

```json
{ "stat": { "label": "Books read", "value": "12", "hint": "3 more than last year" } }
```

Events: none.

#### chart

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `label` | string | yes | | none |
| `kind` | string | no | `bar`, `line`, `spark` | `bar` |
| `summary` | string | no | | `""` |
| `points` | list | no | up to 500 | `[]` |

Each point:

| Prop | Type | Required | Notes |
| --- | --- | --- | --- |
| `label` | string | yes | |
| `value` | number | yes | finite |
| `shown` | string | no | The value as the reader sees it; the number when empty. |

`summary` is the text alternative of the chart; write what the chart shows.

```json
{ "chart": { "label": "Pages per month", "summary": "Pages rose from 120 in July to 610 in October.", "points": [ { "label": "Jul", "value": 120 }, { "label": "Oct", "value": 610, "shown": "610 pages" } ] } }
```

Events: none.

#### facts

Term and value pairs.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `label` | string | yes | | none |
| `inline` | boolean | no | | `false` |
| `items` | list | no | up to 500 | `[]` |

Each item: `term` (string, required) and `value` (string, default `""`).

```json
{ "facts": { "label": "Current book", "items": [ { "term": "Author", "value": "Frank Herbert" } ] } }
```

Events: none.

#### table

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `label` | string | yes | | none |
| `columns` | list | no | up to 500 | `[]` |
| `rows` | list of lists of strings | no | each row has one cell per column | `[]` |
| `action` | action id | no | | none (rows are static) |
| `values` | list of strings | no | empty, or one per row | `[]` |

Each column: `title` (string, required) and `end` (boolean, default `false`; right-aligns numbers and dates).

```json
{ "table": { "label": "Books", "columns": [ { "title": "Title" }, { "title": "Pages", "end": true } ], "rows": [ ["Dune", "412"] ], "action": "open-book", "values": ["dune"] } }
```

Events: with `action`, activating row `i` runs it with `values[i]`, or with the row index as text (`"0"`, `"1"`) when `values` is empty.

#### list

Rows with a title, subtitle, trailing text and initials.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `label` | string | yes | | none |
| `items` | list | no | up to 500 | `[]` |
| `empty` | string | no | Text shown when there are no items | `""` |
| `action` | action id | no | | none (rows are static) |

Each item:

| Prop | Type | Required | Default |
| --- | --- | --- | --- |
| `title` | string | yes | none |
| `subtitle`, `trailing`, `initials` | string | no | `""` |
| `value` | string | no | `""` |

```json
{ "list": { "label": "Recently opened", "action": "open-book", "items": [ { "title": "Dune", "subtitle": "Page 212", "value": "dune" } ] } }
```

Events: with `action`, activating an item runs it with that item's `value`.

### Navigation

#### button

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `label` | string | yes | | none |
| `variant` | string | no | `default`, `primary`, `quiet`, `danger`, `link` | `default` |
| `size` | string | no | `small`, `medium`, `large` | `medium` |
| `icon` | string | no | an [icon name](#icons) | `none` |
| `disabled` | boolean | no | | `false` |
| `action`, `value` | | `action` required | see [running an action](#shared-running-an-action) | none |

```json
{ "button": { "label": "Export list", "icon": "file", "action": "export", "value": "csv" } }
```

Events: runs `action` with `value`.

#### action-bar

A group of actions. Actions that do not fit collapse into a menu.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `label` | string | yes | | none |
| `actions` | list | no | up to 500 | `[]` |

Each action:

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `label` | string | yes | | none |
| `icon` | string | no | an [icon name](#icons) | `none` |
| `collapse` | string | no | `compact`, `medium`, `never` | `compact` |
| `primary` | boolean | no | | `false` |
| `danger` | boolean | no | | `false` |
| `disabled` | boolean | no | | `false` |
| `action`, `value` | | `action` required | see [running an action](#shared-running-an-action) | none |

```json
{ "action-bar": { "label": "Book actions", "actions": [ { "label": "Add book", "icon": "plus", "primary": true, "action": "add-book" } ] } }
```

Events: choosing an action runs its own `action` and `value`.

#### back-button

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `label` | string | no | | `"Back"` |
| `action`, `value` | | `action` required | see [running an action](#shared-running-an-action) | none |

```json
{ "back-button": { "label": "Library", "action": "go-back" } }
```

Events: runs `action` with `value`.

#### link

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `label` | string | yes | | none |
| `kind` | string | no | `note`, `record`, `url` | `note` |
| `url` | string | no | Shown as the link's address for `url` links | `""` |
| `action`, `value` | | `action` required | see [running an action](#shared-running-an-action) | none |

A link never opens anything itself; the extension handles the event.

```json
{ "link": { "label": "Reading goals", "kind": "note", "action": "open-note", "value": "goals" } }
```

Events: runs `action` with `value`.

#### tabs

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| `label` | string | yes | | none |
| `items` | list | no | up to 500 | `[]` |
| `selected` | string | no | empty, or the `value` of one item | `""` (first tab) |
| `action` | action id | yes | | none |

Each tab: `label` (string, required), `value` (string, default `""`) and `count` (string, default `""`).

```json
{ "tabs": { "label": "Shelves", "action": "show-shelf", "selected": "reading", "items": [ { "label": "Reading", "value": "reading", "count": "3" }, { "label": "Finished", "value": "finished" } ] } }
```

Events: choosing a tab runs `action` with that tab's `value`. The extension sends a new tree to show the new tab as selected.

### Inputs

All inputs take the [field props](#shared-field-props). An input shows the value in its tree and starts from it again whenever the extension replaces the tree.

#### text-field

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| field props | | `label` | | |
| `kind` | string | no | `text`, `email`, `url`, `password`, `number` | `text` |
| `value` | string | no | | `""` |
| `placeholder` | string | no | | `""` |
| `unit` | string | no | | `""` |

```json
{ "text-field": { "name": "title", "label": "Book title", "placeholder": "Dune", "required": true } }
```

Events: `value` is the text.

#### text-area

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| field props | | `label` | | |
| `value` | string | no | | `""` |
| `placeholder` | string | no | | `""` |
| `mono` | boolean | no | | `false` |

```json
{ "text-area": { "name": "notes", "label": "Notes", "hint": "Only you can see these." } }
```

Events: `value` is the text.

#### checkbox and switch

The same props; `switch` looks like a switch. Neither takes `required`.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| field props | | `label` | | |
| `checked` | boolean | no | | `false` |

```json
{ "switch": { "name": "remind", "label": "Remind me to read", "checked": true } }
```

Events: `value` is `"true"` or `"false"`.

#### select

A drop-down list of options.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| field props | | `label` | | |
| `options` | list | no | up to 500 | `[]` |
| `value` | string | no | the `value` of one option | none selected |

Each option: `label` (string, required) and `value` (string, default `""`).

```json
{ "select": { "name": "shelf", "label": "Shelf", "value": "reading", "options": [ { "value": "reading", "label": "Reading" }, { "value": "wishlist", "label": "Wishlist" } ] } }
```

Events: `value` is the chosen option's `value`.

#### segmented

One choice from a few options shown side by side. Takes no `hint` or `required`.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| field props | | `label` | | |
| `options` | list | yes, not empty | up to 500 | none |
| `value` | string | no | the `value` of one option | the first option |

Options are as in `select`.

```json
{ "segmented": { "name": "format", "label": "Format", "value": "paper", "options": [ { "value": "paper", "label": "Paper" }, { "value": "ebook", "label": "E-book" } ] } }
```

Events: `value` is the chosen option's `value`.

#### checklist

Several checkboxes. Takes no `hint` or `required`.

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| field props | | `label` | | |
| `options` | list | no | up to 500 | `[]` |

Each option: `label` (string, required), `value` (string, default `""`) and `checked` (boolean, default `false`).

```json
{ "checklist": { "name": "tags", "label": "Tags", "options": [ { "value": "fiction", "label": "Fiction", "checked": true }, { "value": "history", "label": "History" } ] } }
```

Events: `value` is a JSON list of the checked options' values, such as `["fiction"]`.

#### date-field

| Prop | Type | Required | Allowed | Default |
| --- | --- | --- | --- | --- |
| field props | | `label` | | |
| `value` | string | no | `YYYY-MM-DD`, a real calendar day, year 1 or later | no date |

```json
{ "date-field": { "name": "started", "label": "Started", "value": "2026-11-01" } }
```

Events: `value` is `YYYY-MM-DD`, or `""` when the date is cleared or incomplete.

### Icons

`icon` takes one of: `none`, `check`, `minus`, `plus`, `x`, `chevron-left`, `chevron-right`, `chevron-down`, `chevron-up`, `search`, `calendar`, `clock`, `more`, `eye`, `eye-off`, `image`, `trash`, `dot`, `arrow-left`, `arrow-right`, `file`, `folder`, `inbox`, `home`, `hash`, `menu`.

## Events

The app calls the extension's handler with:

```
Event { node, action, value }
```

| Field | Type | Holds |
| --- | --- | --- |
| `node` | string | JSON Pointer of the node in the tree, in the same format as validation paths: `/columns/children/0/stack/children/2/button`. The last segment is the node's kind; the root is `/stack`, `/columns` and so on. |
| `action` | string | The action id from the tree. |
| `value` | string | See below. Always a string; JSON values are sent as JSON text. |

An event is sent only for something the tree gave an action to.

| Source | `value` |
| --- | --- |
| `button`, `back-button`, `link`, `chip`, `empty` button, action-bar action | The node's (or action's) `value` prop, `""` if absent |
| `table` row | `values[i]`, or the row index as text if `values` is empty |
| `list` item | The item's `value` |
| `tabs` tab | The tab's `value` |
| `text-field`, `text-area` | The text as typed, unchanged |
| `checkbox`, `switch` | `"true"` or `"false"` |
| `select`, `segmented` | The chosen option's `value` |
| `checklist` | JSON list of the checked options' values, for example `["fiction","history"]` (`[]` when none) |
| `date-field` | `YYYY-MM-DD`, or `""` when no date |
| `form` submit | A JSON object of the form's fields, see below |
| `form` Cancel | `""` |

An input with an `action` sends an event on every change. An input without one sends nothing, which is the normal case inside a form.

### Form events

Submitting sends the form's `action` with `value` set to a JSON object keyed by each field's `name`:

| Field | JSON value |
| --- | --- |
| `text-field`, `text-area` | string |
| `checkbox`, `switch` | `true` or `false` |
| `select`, `segmented` | string (the option's `value`); `null` for a `select` with nothing chosen |
| `checklist` | list of strings |
| `date-field` | `"YYYY-MM-DD"`, or `null` when no date |

```json
{"title":"Dune","notes":"","shelf":"reading","format":"paper","tags":["fiction"],"lent":false,"remind":true,"started":"2026-11-01"}
```

If a field with `required: true` is empty (an empty string, no choice or no date), the submit sends no event and every field of the form shows its problems.

### Replacing a tree

This is the app's side. An extension returns a new tree from `render`, and the app calls `replace` with it. `ExtensionHost::show` returns a view number and `ExtensionHost::replace(view, tree)` swaps the tree and keeps the handler. Inputs start again from the values in the new tree, so the extension sends the tree back with updated values after an event if it wants to keep them. `remove(view)` clears the view.

## Slots

A slot is a place in the app where an extension adds something. Extensions register contributions with `Slots::register(extension_id, Contribution)`. There is no JSON format for contributions; the host registers them. A JavaScript extension cannot register one directly.

```
Contribution { slot, id, label, shortcut, tree }
```

| Slot | Kind | Takes a `tree` | Takes a `shortcut` | Where it appears |
| --- | --- | --- | --- | --- |
| `MenuItem` | command | no | optional | An item in the app's menus |
| `PaletteCommand` | command | no | optional | A command in the palette |
| `ToolbarAction` | command | no | optional | A toolbar action |
| `DialogBody` | panel | required | no | The body of a dialog |
| `SettingsPanel` | panel | required | no | A panel in settings |
| `Widget` | panel | required | no | The extension's own view, opened from the sidebar |
| `Tile` | panel | required | no | A tile on the dashboard |

Commands run when chosen (or when their shortcut is pressed); the host receives the `Entry` and runs the extension's action for it. Panels show a tree.

| Field | Rule |
| --- | --- |
| `id` | 1 to 64 characters from lowercase letters, digits, `-`, `_`, `.` and `:`. Unique within the extension. |
| `label` | Not blank. |
| `tree` | A validated `Node`. Required for panels; a command given a tree is rejected. |
| `shortcut` | Commands only; a panel given one is rejected. |

### Registering and unregistering

| Call | Effect |
| --- | --- |
| `register(extension, contribution)` | Adds the contribution, and binds its shortcut if it has one. Fails with a `SlotError` and changes nothing. |
| `unregister(extension)` | Removes every contribution of that extension and unbinds all its shortcuts. There is no call to remove one contribution. |
| `entries(slot)` | The contributions in a slot, in registration order. |

| `SlotError` | Cause |
| --- | --- |
| `BadId` | The `id` is empty, over 64 characters or has other characters |
| `EmptyLabel` | The `label` is blank |
| `Duplicate` | The extension already registered this `id` |
| `NeedsTree` | A panel slot without a `tree` |
| `WrongSlot` | A command with a `tree`, or a panel with a `shortcut` |
| `Shortcut` | The shortcut registry refused it (below) |

### Shortcuts

A shortcut is written `Modifier+Modifier+Key`. Modifiers: `Primary` (Command on macOS, Control elsewhere), `Ctrl`, `Alt`, `Shift`, `Meta`. A modifier cannot repeat. Keys: one character, `Plus`, `F1` to `F24`, or `Enter`, `Escape`, `Tab`, `Space`, `Backspace`, `Delete`, `Insert`, `Up`, `Down`, `Left`, `Right`, `Home`, `End`, `PageUp`, `PageDown`. `Shift` with a digit or symbol is rejected because it depends on the keyboard layout; write the character it types. Examples: `Primary+Shift+Z`, `Alt+Up`, `F2`, `/`. A different chord per platform is possible with `Shortcut::per_os`.

The shortcut is bound in the global scope under the action name `<extension id>.<contribution id>`, so it works on every screen. The binding is refused with `SlotError::Shortcut` when:

| Rule | Detail |
| --- | --- |
| Operating system chords | Taken by the system, for example Alt+Tab, Alt+F4, and on macOS Command+Q, Command+H, Command+Tab. |
| Text editing | Caret movement, selection, deletion, clipboard and undo chords of the platform. |
| Input method switching | For example Control+Space; Shift+Space and Alt+\` on Windows. |
| Focus movement | Tab and Shift+Tab. |
| The app's global shortcuts | Any chord the app binds globally (see `docs/rewrite/shortcuts.md`). |
| Conflict | Another binding, from the app or any extension, already uses the chord in the same scope or in one that encloses or is enclosed by it. The error names the other action and owner. |

Extensions cannot shadow other bindings. A binding fails as a whole: if any chord is refused, none is bound. While the person types in a text field, only chords that leave a text field reach shortcuts: command chords (with Control, Meta, or Alt outside macOS), Escape, Tab and function keys. A bare character key does not fire there.

## Validation errors

`Node::from_json(text)` and `Node::from_value(value)` return the first problem found as an `Error { path, problem }`. Its text is `<path>: <problem>`.

### Path format

The path is a JSON Pointer into the tree:

* Each node adds its kind: `/stack`, then `/children/2`, then `/button`, then the prop: `/stack/children/2/button/variant`.
* List props add the index: `/table/rows/1`, `/chart/points/0/value`.
* `~` is written `~0` and `/` is written `~1` inside a segment.
* The path of a problem with the whole text (invalid JSON, too large) is empty, shown as `/`.

### Problems

| Problem | Meaning |
| --- | --- |
| `Json` | Not valid JSON; the message gives the line and column |
| `TooLarge` | More than 1 MiB |
| `NotANode` | A node is not an object with exactly one key |
| `UnknownNode` | The key is not one of the 33 kinds; the message lists them |
| `UnknownProp` | A prop the node does not take; the message lists the allowed ones |
| `WrongType` | The value has the wrong JSON type (the message says what was expected) |
| `Missing` | A required prop is absent |
| `Empty` | A required label or title is empty or blank, or a `name` or `button` is empty |
| `BadChoice` | Not one of the allowed values, or a `selected`/`value` that matches no tab or option |
| `BadAction` | Not a valid action id |
| `OutOfRange` | An integer or number outside its range |
| `BadDate` | Not `YYYY-MM-DD`, or not a real day |
| `RowLength` | A table row has another number of cells than columns, or `values` another length than `rows` |
| `TooDeep`, `TooManyNodes`, `TooManyItems` | A limit above |
| `NestedForm` | A form inside a form |
| `NotInline` | A row holds a kind other than `button`, `back-button`, `link`, `badge`, `chip` |
| `NeedsName` | An input inside a form has no `name` |
| `DuplicateName` | Two inputs in one form have the same `name` |

### Examples

```
/stack/children/2/button/colour: unknown prop "colour"; allowed: action, disabled, icon, label, size, value, variant
/stack/children/0/button/variant: "red" is not one of default, primary, quiet, danger, link
/row/children/1/text: a row holds only button, back-button, link, badge, chip
/table/rows/1: expected 3 cells
/form/children/1/text-field: an input inside a form needs a name
/button/action: required
```

## Theming and accessibility

Props name variants, tones and kinds. They never carry a colour, size, font or style, so an extension cannot set any of them. Raw style props are left out because they would:

* break the person's theme (light, dark, contrast and the other presets);
* let one extension look like the app or like another extension;
* make contrast, focus rings and touch targets depend on the extension author.

| An extension gets, without writing anything | Where it comes from |
| --- | --- |
| Colours, spacing, radius, fonts and type scale of the active theme, switched at runtime | The kit's theme tokens. The host picks the region (`main` by default) the view is drawn in. |
| Narrow layouts | An action bar collapses its actions into a menu with `collapse`. |
| Focus handling and keyboard operation | Kit components. |
| Screen reader roles | The view is a labelled group (the host sets its `label`, such as the extension's name). Components set their own roles. |
| Labels for every control | Required labels and titles must not be blank, so a control cannot be unlabelled. |
| Text alternatives | `chart.summary` is the chart's description; links with `kind: "url"` expose their address. |

The extension's part: write a useful `label` on every node, a `summary` on every chart, `error` text that says how to fix the field, and do not rely on `tone` or `variant` alone to carry meaning that the text does not.

Tokens an extension may choose are the variant names above: button `variant`, `size`, `tone` on text and badge, `kind` on notices, chips, empty states and charts.
