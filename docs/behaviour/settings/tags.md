# Tags

## Summary

The "Tags" tab of Settings, in the "Workspace" group, lists every tag in the workspace with how many items use it, and lets the user rename a tag, give it a colour and delete it. A tag is made by writing `#name` on a task or in a note; this tab only manages existing ones. Settings and its tabs are described in [preferences](preferences.md); how tags get onto notes is in [page properties](../notes/page-properties.md).

Tag changes made here go straight to the server and wait for its answer; they are not queued. The colour shows on tag chips everywhere once the server accepts.

Each row has a name field (at most 40 characters), a line "N uses" or "1 use", seven colour swatches ("Gray", "Blue", "Teal", "Green", "Amber", "Rose", "Violet") and a "Delete" button. With no tags the tab says "No tags yet. Type #name in a task or note to add one."

## The simple case

The user opens Settings, then "Tags". They click the "Rose" swatch on the row for `reading`. The swatch is marked chosen and every `#reading` chip in the app turns rose. They click into the name field, change `reading` to `books`, and press Enter. The row and every chip now say `books`.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Listed
    Listed --> Dirty: edit the name
    Dirty --> Waiting: Enter or focus leaves
    Dirty --> Listed: unchanged or blank (nothing sent)
    Listed --> Waiting: click a swatch
    Waiting --> Listed: server accepts
    Waiting --> Listed: server refuses (error note)
    Listed --> Confirming: Delete
    Confirming --> Waiting: confirm
    Confirming --> Listed: cancel
```

### Starting

Opening the tab reads the tag list. Until it arrives the tab shows a "Loading" row. If the read fails, the tab shows a "Failed to load" row with the reason and a "Try again" button in place of the list. The list shows 8 tags a page, with a pager under it when there are more ([preferences](preferences.md#paging-in-lists)).

### Ending at once

Leaving the name field with the same name, or with only spaces, sends nothing and the field keeps what was typed (see Open questions). Clicking the swatch already chosen sends the same colour again; nothing changes.

### Becoming extended

Editing the name makes the field dirty. The old name still shows everywhere else.

### While extended

Typing edits the field. Single-letter shortcuts do not act. Colour swatches move with the arrow keys; each arrow press changes the colour at once.

### Finishing

**Rename.** On Enter or when focus leaves, the name is trimmed and sent. When the server accepts, the row shows the server's name and every chip shows the new name in the old tag's colour, and the app syncs at once so the rewritten notes and tasks replace its copies. If the server refuses (for example the name is taken, "Name has already been taken"), an error note shows with the server's message and the field goes back to the old name.

**Recolour.** Each click on a swatch is sent. When the server accepts, chips change colour.

**Delete.** Asks `Delete #<name> from <N> items?` (or "1 item") with "Delete" and "Cancel". On accepting, the row disappears when the server accepts, and the app syncs at once. Deleting removes the tag and its links to tasks and notes.

The tag's own page ("Delete tag") holds the delete instead: it goes to Today and shows "Deleted #<name>" with Undo for 10 seconds, and the tag leaves the Tags widget, the tag pickers and the tag filters of Search and Tasks meanwhile; chips on tasks and notes keep it until the delete is sent, but clicking one, or "Open" in its menu, says "#<name> was deleted." instead of opening the tag's page. Renaming it in the window is refused with "#<name> was deleted. Undo the delete to rename it." The delete is sent when the window ends, or earlier on a workspace switch, sign-out or page close; a second delete of the same tag in the window sends nothing more. If the server answers that the tag is gone (another device deleted it first), the delete counts as done. If it refuses, the tag comes back and the app says "#<name> wasn't deleted: <reason>".

Saved views narrowed to the tag follow a rename ([saved views](../tasks/saved-views.md#finishing)).

Renaming or deleting also rewrites note bodies and task titles (`crates/aquamarine-server/src/routes/settings_tags.rs`, `retag`). A rename from `reading` to `books` turns `#reading` into `#books`; a delete drops the `#` and leaves the word. In a note this covers inline tags and the frontmatter `tags:` list, where a delete removes the item. A rename also changes the "Tag:" lines of [live lists](../notes/publishing.md#live-lists), which give their note no tag; a delete leaves those lines. Tags inside code spans and code blocks are left alone. Encrypted notes are skipped because the server can't read them: they keep the old `#name`, and the next save of such a note from a device with the key makes the old tag again.

## The tag's own page

`tag/<name>` has one row of tabs under the heading "#<name>". "All" has the tag's name, colour and "Delete tag", then everything that carries the tag: tasks, notes, events and extension records. After it come the member's [saved views](../tasks/saved-views.md) narrowed to the tag, and "+" ("Add a view"), whose new view is narrowed to it. A view opens at `tag/<name>/view/<id>`; in a pane it opens in the pane. When the tag is renamed in another pane or on another device, the page takes the new name, with the same tab open.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Keyboard | Arrow keys move through swatches and pick as they go. | No effect. |
| Name unchanged or blank | Nothing is sent. | No effect. |
| Narrow window | Same. | No effect. |
| Web app or desktop app | Same. | No effect. |
| Encrypted workspace | Same. Tag names are not encrypted. | No effect. |
| Member, admin or owner | Same for all. | No effect. |
| Token scope | `read:tags` to list, `write:tags` to change. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | A confirmation dialog treats it as Cancel. Otherwise no effect. | Does not revert the name field; its text commits when focus leaves. |
| Click outside | A confirmation dialog treats it as Cancel. | Commits the name. |
| Navigate away | The tab closes; nothing is lost. | The typed name is lost unless focus left first. A request already sent completes. |
| Switch workspace | The list is read again. | The typed name is lost. |
| Window hidden or closed | Nothing to keep. | Hiding commits the name; closing loses it. |
| Server unreachable | The tab shows the error in place of the list. | The change fails with an error note; nothing is queued. |
| Signed out | The app returns to sign-in. | Same; the typed name is lost. |
| Key unavailable | Cannot happen. | Cannot happen. |
| Changed elsewhere | Shown when the tab is opened again. | The action goes ahead against the tag as it is now, since requests name the tag by id. When the tag is renamed or recoloured elsewhere while a rename, recolour or delete is running, the server refuses with "The tag or a record that uses it changed meanwhile. Try again." (409), changes nothing, and an error note shows it with a "Try again" button, which sends the same rename, recolour or delete once more. |
| Deleted elsewhere | The row stays until the tab is reopened. | The action is refused as not found. |
| Input changes | No effect. | No effect. |

After any of these the user is left on the Tags tab, with the list as the last accepted answers made it.

## Interactions with other systems

**Permissions.** Any member can rename, recolour and delete tags. A token needs `write:tags`.

**Encryption.** None. Tags are stored readable even in an encrypted workspace.

**Offline and sync.** Not queued. Offline, the tab shows an error or the list it already read. After a change is accepted, other devices fetch everything again at their next sync, because the change feed names the tag but not every record that carries it. A change of only the colour does the same, because the feed doesn't say what changed about the tag. If that fetch fails, each sync after it tries again, also after a restart. Meanwhile the other changes of the feed still arrive, records show the old name, and the tag's own page stays on it.

**Other devices and members.** Everyone shares the tags. Other devices' chips change colour and name within about 30 seconds.

**History and undo.** None. Deleting loses the colour; making the tag again gives the default colour.

**Containers.** Tags belong to the workspace, not to a page or folder.

**Archived and locked state.** Items count toward "uses" whether or not they are archived. A record that was [merged](../records/merge.md) into another does not count. Not confirmed for locked notes.

**Workspace folder.** Tags live in note frontmatter in the folder. Renaming a tag here does not rewrite the files.

**Publishing.** No interaction.

**Extensions.** An extension with `read:tags` can read the list.

**AI and MCP.** An MCP client with `write:tags` can rename and delete tags.

**Notifications and webhooks.** None. Tag changes do not fire a webhook.

**Preferences.** None.

## Edge cases

- **Rename to an existing name.** Refused with the server's message; no merge.
- **Names.** The field accepts 40 characters. Whether other characters are limited is not confirmed.
- **Tag still in text.** Only encrypted notes keep the old `#name` after a rename or delete; see above.
- **Zero uses.** A tag with no uses stays in the list until deleted.

## Open questions and verification

- Kept tests: `crates/aquamarine-contract/tests/cases/settings.rs` cases "settings/tags", "settings/tags-rename-and-refusals" and "settings/tags-changed-meanwhile". No client test covers this tab; `clients/app/test/tag_menu.test.tsx` "recolours a tag inside an editor without marking the editor as edited" covers recolouring from a note. `clients/app/test/task_screens.test.tsx` "deletes the tag only once the confirm is accepted and its Undo window has passed" and "sends a held tag delete once when the page closes, and puts the tag back naming it when the delete fails" cover the tag page's held delete.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
