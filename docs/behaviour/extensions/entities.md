# Organisations and places

## Summary

Organisations and places is a community extension (`community/entities`, id `entities`) with a tab for the employers, schools, clubs, cafés and venues in the person's life. Each record has a name, other names, a kind (organisation or place), a category, ways to reach it, the organisation it is part of, the people there and notes. The record's page also lists every record that links to it. A `&` or `entity:` in a note links a record.

| | |
|---|---|
| Scopes | none |
| Collection | `entities` |
| MCP tools | `entities_add`, `entities_list`, `entities_get`, `entities_update` |
| Reference | prefix `&`, keyword `entity:`, opens the record |
| Links | `people` and `part_of` appear as links |

The tab is named "Orgs and places" in Collections and the sidebar, and its pages are headed "Organisations and places". The extension has no scope, because it reads and writes only its own records.

## The simple case

The person opens the tab and presses "New organisation or place". They save "Riverside High" with Kind "Organisation", category "school", website "https://riverside.example" and, in People, one person from their People tab. The page opens with "Added Riverside High". It shows the facts "Website riverside.example" and "People" with a link to the person, and under "Linked from" what mentions it. They press it again and save "Gym hall" with address "2 Mill Lane" and Part of "Riverside High". The gym's page shows "Part of" with a link to the school.

## The interaction, event by event

### Paths

| Path | Shows |
|---|---|
| `""` | The list |
| `new` | The form for a new place or organisation |
| `<id>` | The record's page |
| `<id>/edit` | The form for that record |

A path that names a deleted record shows "This was deleted" and a back link.

### The list

Each row shows an icon for the kind (a map pin for a place, a briefcase for an organisation), the name, the category or else the kind under it, and one way to reach it on the right: the address, else the phone number, the website or the email. A long address is cut with "…" at half the row; e-ink wraps it. In a view 640px wide or less, such as on a phone, that line goes under the name, in place of the category. The row's "⋯" menu has "Edit" and "Delete place" or "Delete organisation".

The search box, "Search organisations and places", shows from the first record, and the list follows as you type. It matches the name, the other names, the kind, the category, the ways to reach it and the notes, with or without accents. Sort and filter show from ten records, or while one of them is in use. Sort is "Name" or "Recently added" (newest first). The filter "Kind" offers "Organisations" and "Places". The list shows 50 rows at a time. With no records the page reads "No organisations or places yet". When the search or filter matches nothing it reads "Nothing matches “<search>”", or "Nothing matches these filters" with "Clear filters". "New organisation or place" (key `n`) is in the header.

### The page

The header shows the name, and the category or else the kind. It has "Edit" (key `e`), and in the ⋯ menu ["Merge with…"](../records/merge.md#merge-with), which the app adds, and "Delete organisation" or "Delete place". One that others were merged into [says so](../records/merge.md#merged-from) under its facts. "Notes" and "Linked from" are on the left and the facts on the right. When the view is 760px wide or less there is one column with the facts first. Only the facts that are set show:

- **Other names:** in the order they were added.
- **Website:** a link that shows the address without `https://`, `www.` and a trailing slash, and opens the full address.
- **Email:** a `mailto:` link.
- **Phone:** a `tel:` link made from the digits and any `+`.
- **Address**, **Part of** and **People:** the last two are links to the records.

"Notes" shows the notes text. "Linked from" lists the records that link to this one, or reads "Nothing links <name> yet".

### The form

The form has Name (required, up to 120 characters), "Other names" (up to 20 of up to 120 characters, each on its own row with a remove button; "Add a name" adds a row and is gone at 20), Kind ("Place" or "Organisation", with "Place" chosen for a new record; the title follows it, "New place" or "New organisation"), Category (up to 60; the hint is "café"), Address, Website, Email, Phone, "Part of", People and Notes (up to 5,000).

On save:

- Text is trimmed. The Website field is a text field with a URL keyboard hint and the placeholder "example.com". An address without `http://` or `https://` gets `https://` in front of it.
- Other names that are empty, equal to the name or a repeat are dropped. Case and spacing don't count. Names that were not changed in the form are not sent, so those another device added stay.
- "Part of" takes one `entities/` reference, and People takes up to 50 `people/` references. "Part of" lists only organisations and places, and People only people. Any other record, which an app of version 0.1.11 or older still lists, keeps the form with "Only an organisation or a place can be chosen here." or "Only people can be chosen here."
- An emptied field is removed from the record.
- A record's own reference in "Part of" is dropped, so it can't be part of itself.
- An empty name shows "Give it a name." An email without an `@` and a domain part shows "Write an email address such as name@example.com." Either keeps the form and what was typed.

A new record opens its page with "Added <name>". An edit shows "Saved".

### Deleting

"Delete organisation" or "Delete place" deletes the record at once, without asking, and shows "Deleted <name>" with Undo. Undo brings the record back with its id and tags. Deleting does not change records that referred to it. Records that were [merged](../records/merge.md) into it are deleted too, and Undo brings those back as well, for a day.

## Interactions with other systems

- **Mentions and links:** `&` or `entity:` in a note, a task or an event links a record, found by its name or another of its names. Fields `people` and `part_of` are declared links, so the People tab and other records can show them.
- **AI and MCP:**
  - An MCP client with `write:extensions` or `write:extensions:entities` adds and changes records with `entities_add` and `entities_update`. `entities_list` takes a `query` that matches a name, category, address or note.
  - Capture sends a company, school, club, café or venue with details worth keeping to `entities_add`.
- **People:** the people at an organisation are references to People records. The extension does not check that they exist.

## Edge cases

- A record added over MCP is not changed by the form's rules. The server refuses more than 20 other names, one over 120 characters, an empty one and one that is there twice. A `part_of` that names its own record is not removed until it is saved from the form.
- "Part of" accepts any record of this extension, a place as well as an organisation, and the form does not check for a loop of two records that are part of each other.
- A person or organisation deleted elsewhere leaves a dead reference in `people` or `part_of`.

## Open questions and verification

- Kept tests: `clients/app/test/extensions/entities.test.ts`. It covers the `&` and `entity:` reference, other names, saving with people and "part of", what those two fields list, the kind the form opens on, dropping a self reference, the error messages, what a row shows on the right, the page's facts and links, and deleting with Undo.
- Not verified: the "Linked from" list. No kept test renders it, so what it shows for tasks and events comes from the manifest's description only.
