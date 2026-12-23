# Page properties

## Summary

Properties are the fields stored in a note's frontmatter, the block between two `---` lines at the top of its text. The page editor shows tags, category and date as one line of fields under the meta line, shows them and other keys on the same kind of line in read mode, and lets the user change all of them in source mode. A change to a field is a change to the note's text and is saved with it ([page editor](page-editor.md)). Aliases are a property that [links and backlinks](links-and-backlinks.md) use.

## The simple case

The user opens a note, which opens in edit mode, and clicks "Add tags" under the title. A list offers the tags the workspace already has: "home" and "money". They type "garden" and press Enter. A chip "garden" appears. Eight hundred milliseconds later the toolbar's save state reads "Saved" and the note's text now starts with a frontmatter block that lists the tag. Read mode shows a "garden" chip after the tag icon.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Showing
    Showing --> Focused: click or Tab into a field
    Focused --> Showing: Escape or focus leaves with no change
    Focused --> Editing: first change (chip added or removed, text typed)
    Editing --> Saved: autosave
    Editing --> Showing: all values empty (frontmatter removed)
```

### Starting

- **Fields.** In edit and source modes one line under the title holds three fields, each after an icon instead of a label: tags as chips, the category, and the date written as the app writes dates elsewhere ("Mon 23 Nov", following the date format preference; a date in another year adds the year). The fields have no border until pointed at or focused. An empty field shows "Add tags", "Category" or "Date". When all three are empty, the line is faint until the pointer is over the title, the toolbar or the fields, or a field has focus; on a touch screen it is shown at full strength. Tab moves through the fields. Clicking the date opens the date picker; while focused it is a date input, where a date typed only in part keeps the old one and deleting every part clears it.
- **Read mode** shows the properties that have a value on the same kind of line: tags as chips, the category and the formatted date after their icons, `source` as its site's name linking to the address after a link icon, `clipped` as a formatted date after a scissors icon, and any other key as "key: value"; `untrusted` is not shown. With no values the line is not shown. Edit and source modes show `source` and `clipped` the same way, read-only, on a line above the fields ([clip page](../external/web-read.md#clip-page)). Read mode also shows the outline of headings (with two or more headings) and, below the text, "Linked from" ([links and backlinks](links-and-backlinks.md)).
- **Source mode.** Shows the frontmatter as text. Any key can be added there.
- **Opening a tag field** lists known tags. Typing narrows the list and adds an entry "Add “<text>”".

### Ending at once

Focusing and leaving a field without a change does nothing. Escape closes the suggestion list.

### Becoming extended

The first change makes the editor dirty ([page editor](page-editor.md#becoming-extended)). The text is rewritten by line: only the lines of the changed key are replaced. Other keys, other block lists and their order are kept as they were.

### While extended

- Enter adds the typed tag, a click on a suggestion fills the field, Backspace on an empty tags field removes the last chip, and the × on a chip removes it.
- Commas split the typed text into several tags. A leading "#" is removed.
- Duplicates are dropped.

### Finishing

On save the body carries the new frontmatter. When every value is empty, the frontmatter block is removed. When the body had no frontmatter, one is added. The server reads the frontmatter on each save (`crates/aquamarine-server/src/routes/pages/yaml.rs` and the page save in `pages.rs`) and updates the page's tags, category, date, icon and aliases from it. In an encrypted workspace the device reads it instead. A key it does not know is kept in the text and ignored by the server.

If the frontmatter is not valid YAML, the server keeps the text and ignores the properties. The fields show what the client could read. Not confirmed what the user sees.

> Technical note: the client reads and writes frontmatter line by line without a YAML parser. The server reads a subset of YAML the way Ruby's `YAML.safe_load` did; what that reader refuses counts as no properties. A form the client cannot read but YAML can may differ between the two.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Edit mode | Fields are editable. | No effect. |
| Read mode | Properties are listed, not editable. | Not applicable. |
| Source mode | Frontmatter is plain text. | Changes show in the fields after the mode changes. |
| Tags typed with "#" | The "#" is removed. | No effect. |
| Several tags in one entry | Split at commas. | No effect. |
| Encrypted workspace, key on this device | Properties are part of the sealed body. | No effect. |
| Encrypted workspace, note locked | Not shown. | Not applicable. |
| Narrow window or pane | The line wraps; chips wrap inside the tags field. | No effect. |
| Web app | Same. | No effect. |
| Unknown key | Shown in read mode as text. Kept when other keys change. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes a suggestion list. | The typed text in the field stays until the field loses focus. Not confirmed. |
| Click outside | Closes a suggestion list. | Typed text not yet added as a chip is dropped. Not confirmed. |
| Navigate away | Nothing to save. | The editor saves first ([navigation](../foundations/navigation.md#finishing)). Typed text not yet added as a chip is lost. |
| Switch workspace | The editor closes. | The editor saves its change on leaving; it is queued in this workspace's outbox. |
| Window hidden or closed | No effect. | A change on its timer is saved on this device. |
| Server unreachable | No effect. | The change shows and waits in the outbox. |
| Signed out | The editor is gone. | A change already queued is kept for the same person's next sign-in. |
| Key unavailable | Properties are hidden. | The save is refused. |
| Changed elsewhere | The fields show the new values. | The typed values stay. See [page editor](page-editor.md#open-questions-and-verification). |
| Deleted elsewhere | The editor shows "This page was deleted." | The change is lost. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Any member can edit properties.

**Encryption.** Properties are in the body, so they are sealed with it. The server cannot list tags of a sealed note. Not confirmed how tag pages behave for sealed notes.

**Offline and sync.** Saved on this device and queued.

**Other devices and members.** They see changed properties within 30 seconds.

**History and undo.** Undo works inside the open editor only.

**Containers.** None.

**Archived and locked state.** Archived notes keep their properties. Locked notes hide them.

**Workspace folder.** The file's frontmatter is the note's properties. A page with fields but no frontmatter gets a block written from its tags, icon, category, date and last updated day ([workspace folder](../workspace-folder/workspace-folder.md)).

**Publishing.** Properties are shown on the public page only when the publish panel's "Properties" toggle under "Show on page" is on; it is off by default. They then show as a list of key and value ([publishing](publishing.md)).

**Extensions.** Extensions that read pages see the tags and category.

**AI and MCP.** The AI and MCP clients can read and set tags, category and date.

**Notifications and webhooks.** An accepted save fires `page.updated`.

**Preferences.** The date format preference sets how the date reads at rest. The frontmatter always stores `YYYY-MM-DD`.

## Edge cases

- **Aliases** are a block list of titles. A note is found by an alias like by its title ([links and backlinks](links-and-backlinks.md)).
- **A tag written with different case** is a different tag. Not confirmed.
- **Removing the last value** removes the whole frontmatter block, including keys only this editor wrote.
- **Frontmatter in the middle of a note** is not frontmatter.

## Open questions and verification

- What the user sees when frontmatter is invalid, and tag case handling, are not confirmed.
- Kept tests: `clients/app/test/pages.test.tsx` "writes tags, category and date into the frontmatter and reads them back from typed frontmatter". `clients/app/test/markdown.test.js`: "adds a frontmatter block to a bare body and removes it when every value is empty"; "reads and replaces a block list, keeping other block lists whole"; "keeps keys it was not given"; "strips frontmatter and reads properties". `clients/app/test/shared_fields.test.tsx`: "offers known tags, adds the typed one, and removes the last chip with Backspace"; "edits the value as typed and fills it from a suggestion".

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
