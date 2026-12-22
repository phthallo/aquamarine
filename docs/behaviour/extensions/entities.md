# Organisations and places

## Summary

Organisations and places is a community extension (`community/entities`, id `entities`) with a tab for the employers, schools, clubs, cafés and venues in the person's life. Each record has a name, a kind (organisation or place), a category, ways to reach it, the organisation it is part of, the people there and notes. The record's page also lists every record that links to it. A `&` or `entity:` in a note links a record.

| | |
|---|---|
| Scopes | none |
| Collection | `entities` |
| MCP tools | `entities_add`, `entities_list`, `entities_get`, `entities_update` |
| Reference | prefix `&`, keyword `entity:`, opens the record |
| Links | `people` and `part_of` appear as links |

The tab is named "Orgs and places" in Collections and the sidebar, and its pages are headed "Organisations and places". The extension has no scope, because it reads and writes only its own records.

## The simple case

The person opens the tab and presses "New organisation". They save "Riverside High" with category "school", website "https://riverside.example" and, in People, one person from their People tab. The page opens with "Added Riverside High". It shows the facts "Website riverside.example" and "People" with a link to the person, and under "Linked from" what mentions it. They press "New place" and save "Gym hall" with address "2 Mill Lane" and Part of "Riverside High". The gym's page shows "Part of" with a link to the school.

## The interaction, event by event

### Paths

| Path | Shows |
|---|---|
| `""` | The list |
| `new` | The form for a new organisation |
| `new-place` | The form for a new place |
| `<id>` | The record's page |
| `<id>/edit` | The form for that record |

A path that names a deleted record shows "This was deleted" and a back link.

### The list

Each row shows the name, the category and address joined by " · " (when either is set), and the kind on the right. The search box reads "Search organisations and places". Sort is "Name" or "Recently added" (newest first). The filter "Kind" offers "Organisations" and "Places". The list shows 50 rows at a time. With no records the page reads "No organisations or places yet". When the search or filter matches nothing it reads "Nothing matches", with "Clear" while a search or filter is active. "New organisation" (key `n`) and "New place" are in the header. On a phone, "New place" moves into the header's "More" menu and "New organisation" keeps its label, as "New tracker" and "New goal" do in Trackers and Goals, so the header never shows a bare "+".

### The page

The header shows the name, and the kind and category joined by " · ". It has "Edit" (key `e`) and "Delete organisation" or "Delete place". Under it, only the facts that are set show:

- **Website:** a link that shows the address without `https://`, `www.` and a trailing slash, and opens the full address.
- **Email:** a `mailto:` link.
- **Phone:** a `tel:` link made from the digits and any `+`.
- **Address**, **Part of** and **People:** the last two are links to the records.

"Notes" shows the notes text. "Linked from" lists the records that link to this one, or reads "Nothing links <name> yet".

### The form

The form has Name (required, up to 120 characters), Category (up to 60; the hint is "company, school, club" or "café, venue, park"), Address, Website, Email, Phone, "Part of", People and Notes (up to 5,000). The kind is fixed by the button that opened the form and is not shown, so a record keeps its kind when edited.

On save:

- Text is trimmed. The Website field is a text field with a URL keyboard hint and the placeholder "example.com". An address without `http://` or `https://` gets `https://` in front of it.
- "Part of" takes one `entities/` reference, and People takes up to 50 `people/` references. Anything else the pickers send is dropped.
- An emptied field is removed from the record.
- A record's own reference in "Part of" is dropped, so it can't be part of itself.
- An empty name shows "Give it a name." An email without an `@` and a domain part shows "Write an email address such as name@example.com." Either keeps the form.

A new record opens its page with "Added <name>". An edit shows "Saved".

### Deleting

"Delete organisation" or "Delete place" deletes the record at once, without asking, and shows "Deleted <name>" with Undo. Undo brings the record back with its id and tags. Deleting does not change records that referred to it.

## Interactions with other systems

- **Mentions and links:** `&` or `entity:` in a note, a task or an event links a record. Fields `people` and `part_of` are declared links, so the People tab and other records can show them.
- **AI and MCP:**
  - An MCP client with `write:extensions` or `write:extensions:entities` adds and changes records with `entities_add` and `entities_update`. `entities_list` takes a `query` that matches a name, category, address or note.
  - Capture sends a company, school, club, café or venue with details worth keeping to `entities_add`.
- **People:** the people at an organisation are references to People records. The extension does not check that they exist.

## Edge cases

- A record added over MCP is not changed by the form's rules. A `part_of` that names its own record is not removed until it is saved from the form.
- "Part of" accepts any record of this extension, a place as well as an organisation, and the form does not check for a loop of two records that are part of each other.
- A person or organisation deleted elsewhere leaves a dead reference in `people` or `part_of`.

## Open questions and verification

- Kept tests: `clients/app/test/extensions/entities.test.ts`. It covers the `&` and `entity:` reference, saving with people and "part of", dropping a self reference, the error messages, the page's facts and links, and deleting with Undo. The contract case `extensions/trackers-entities-goals` checks that the manifests register, what the schemas refuse, and the MCP tools.
- Not verified: the "Linked from" list. No kept test renders it, so what it shows for tasks and events comes from the manifest's description only.
