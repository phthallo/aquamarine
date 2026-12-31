# Merge two records of one person, organisation, place or project

## Summary

Two records can turn out to be one person, one organisation, one place or one project. A merge hides one of them and keeps the other, which gets what it lacked. Undo shows the hidden record again. Two records can also be marked as not the same.

Needs you asks about two records that may be the same: see [the card](#the-card). A member starts a merge of any two with ["Merge with…"](#merge-with) in the menu of one of them. The kept record says what was [merged into it](#merged-from), with Undo. No shortcut, command or tool offers a merge.

> Technical note: `GET /merges`, `GET /merges/:id`, `POST /merges`, `POST /merges/:id/undo` and `PUT /merges/pairs` ([server routes](../../server-routes.md)), for the app's own signed-in session only. The rules are in `crates/aquamarine-core/src/identity.rs` (`merged_with`, `undone`) and `crates/aquamarine-server/src/routes/identity.rs`. The app runs the same rules as WebAssembly for encrypted records (`clients/app/src/merging.ts`).

## The simple case

"Ana B" is merged into "Ana Bell". "Ana B" leaves every list. "Ana Bell" now also has Ana B's birthday, which was empty, and her phone number next to the email address that both had. Ana B's company differs, so it stays on the hidden record. A task, a note and a talk that link "Ana B" now count as Ana Bell's. Undo brings "Ana B" back as it was and takes the birthday and the phone number off "Ana Bell", and the task, the note and the talk are Ana B's again.

<a id="the-card"></a>

## The card

One card in [Needs you](../today/needs-you.md) asks "Same person?", "Same organisation?", "Same place?" or "Same project?". When more pairs wait, the next one shows after this one.

- **Why.** One line says what the two share: "Both have ana@example.com", "Both have mofay on GitHub" or "Both are called Ana Bell".
- **Name to keep** has both names side by side, or one under the other where the card is narrow. Each says when the record was made and what it holds: "Added in March, 14 notes", or for a project "Added in March, 9 open tasks". The first is chosen. Choosing the other keeps that record instead, with its values.
- **Where the two differ** in a field that holds one value, both values show, the first record's first, with the kept record's chosen. The member can choose the other one. A new choice of the name sets every value again.
- **Everything else** needs no choice: the email addresses, phone numbers and postal addresses of both, and how many open tasks the kept project then has, "also moved in Todoist" when a task that moves is there. "Show 3 more" has the rest, and beside the timeline the addresses too.
- **The name that doesn't stay** becomes one of the kept record's other names while there is room (20), so that search, @ and & still find it.
- **Merge** merges. The line "Merged Ana B into Ana Bell" has Undo until the next decision or until the member leaves the page. Ctrl+Z still undoes it after that. What was edited since stays, and a notice names it. The card then asks again. When another device has merged the two the other way round meanwhile, that merge stands and the line says so.
- **Not the same** keeps the two apart for everyone in the workspace: "Kept separate: Ana Bell and Ana B". Its Undo asks again.
- **Two records of one name** are told apart by when they were made, or, when that was at the same time, by the first field that differs: "Merged Ana Bell (added last week) into Ana Bell (added in March)". The row in Needs you then says "Same person? Ana Bell" and "One added in March, one added last week". It does so too when two long names are alike as far as it shows them.
- **Offline** both buttons are off, with "Connect to merge". If one of the two changed or was deleted since the card showed it, nothing is merged, a notice says so and the card shows them again.

**Which records match.** This device works it out, for plain and encrypted records alike, once the first lists are in and the app is idle, and again after records change, at most every 30 seconds. Two match by the same email address, the same GitHub name, the same account at Instagram, X, Bluesky, Mastodon, Threads, Facebook, LinkedIn, TikTok, Telegram or Discord, or the same name or other name of two words or more. Never by a phone number (nor a WhatsApp or Signal account, which is one), a nickname or a website. Left out are:

- two that link each other, have different birthdays, are of two kinds, or that a member said are not the same, also through a record merged into one of them;
- archived records;
- addresses of a role such as info@, that an organisation or a place has, or that three or more people have, and any detail that more than ten records share.

The one with more filled fields comes first, or the project with more tasks. A device without the key of an encrypted collection of people, organisations or places asks about none of these.

> Technical note: `pairs` in `crates/aquamarine-core/src/identity.rs`, `clients/app/src/same_person.ts` and `clients/app/src/screens/same_person.tsx`.

<a id="merge-with"></a>

## Merge with…

"Merge with…" is in the ⋯ menu and the right-click menu of a person, an organisation or a place, on its page and in its list, above Delete. A project has it in the ⋯ menu ("<name> actions") in Lists and in its right-click menu. The app draws it: the extension whose page it is on can't see it, press it or learn that it was pressed.

- **The search.** A dialog, on a phone the whole screen, "Merge Ana B with…", lists the other records of the same kind, an organisation's with organisations only. Those that match by [the rules of the card](#the-card) come first, each with why: "Both have ana@example.com". The rest follow by name. Of several with one name, each says when it was made and one detail: "Added today, Baker". It lists 50 at a time; typing finds the others, also by their other names. Archived and merged records and the record itself are left out. With no other record it says "No other people".
- **The card.** Choosing one shows the card with these two in the dialog. The one with more filled fields or more tasks comes first. "Not the same" and the line why are there only when the two match by the rules.
- **After Merge** the dialog closes and the record that stays is open. The notice "Merged Ana B into Ana Bell" has Undo, and so has Ctrl+Z. Needs you doesn't ask about the two after that Undo, unless they match.
- **What can't be merged.** For an archived record the dialog says "An archived record can't be merged. Restore it first." When the other one was deleted, archived or merged since it was listed, nothing is merged and the dialog says so.
- **Offline** the item is off, with "Connect to merge". On a device without the key of an encrypted collection, and in the demo, it isn't there.

Escape and Close leave with nothing merged, and the keyboard goes back to the menu's button.

<a id="merged-from"></a>

## Merged from

The kept record has one line in its details: "Merged from Ana B", or "Merged from 2 records", those that came with a merged record included. On a person's page it is in Overview, on an organisation's or a place's page under the facts, and in a project's dialog under the last field. The app draws it, so the extension doesn't see it. It opens a dialog with each hidden record, the newest merge first:

- **What stayed only there:** each value that the kept record lacks or has another of, as it is now. Nothing shows when there is none.
- **Undo** does what the card's Undo does, at any time after the merge. What was edited since stays, and a notice names it: "Undone. What was edited since stays: birthday."
- **A chain.** A was merged into B, and B into this one: A has "Undo B first" in place of the button.

From a project's dialog with changes it asks "Discard changes?" first, as Undo can change the same fields. The dialog closes when nothing merged is left, also when another device undid the last one. Offline the line is off, with "Connect to merge". On a device without the key it isn't there.

> Technical note: `clients/app/src/merge_menu.ts`, `clients/app/src/screens/merge_with.tsx`, `clients/app/src/merged_line.ts` and `clients/app/src/screens/merged_from.tsx`. In an extension's page the app's script in the frame (`frame.js`) adds the item, and sends only the record's id when it is pressed.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Two
    Two --> Merged: merge (commit)
    Two --> Two: refused (discard)
    Merged --> Merged: merge the same two again
    Merged --> Apart: Undo (commit)
    Two --> Apart: not the same (commit)
    Apart --> Merged: merge (commit)
    Apart --> Two: not the same, taken back (commit)
    Merged --> Deleted: delete the kept record (commit)
    Deleted --> Merged: Undo of the delete (commit)
    Deleted --> [*]: a day later
```

### Starting

A merge names the record to hide and the record to keep. Both must be of one kind: two people, two organisations, two places or two projects.

### Ending at once

These are refused, and nothing changes:

| The two are | Answer |
|---|---|
| one record | "A record can't be merged with itself." |
| of two kinds, also an organisation and a place | "Only two records of one kind can be merged." |
| other extension records, such as gifts | "Only people, organisations, places and projects can be merged." |
| a project and an extension record, deleted, or in another workspace | "not found" |
| archived, one or both | "An archived record can't be merged. Restore it first." |
| merged into a third one, one or both | "This record was merged into <id>. Change that one instead.", with that record's id |
| changed since the app read them | "One of these records changed since your device read it. Read both again and retry." |
| over a limit together | "Together they have 22 other names, and one record holds at most 20. Remove some first." |

Merging two that are already merged, in either direction, answers the merge that stands.

### Becoming extended

Cannot happen. A merge is one request.

### While extended

Cannot happen.

### Finishing

The kept record changes like this:

- An empty field gets the hidden record's value.
- A list gets the items it lacks. Case and spacing don't count for other names, nor case for an email address or a GitHub name, nor a label.
- A field that both have keeps its value. The other value stays on the hidden record, and so does the hidden record's name. The app can ask for the other value instead (`take`), and always asks for the name to be added to the other names. A value of the kept record that was replaced this way is then only in what Undo needs, and no screen shows it. A value that stays on the hidden record shows under ["Merged from"](#merged-from) and is in the workspace export.
- A link from the hidden record to the kept one is not copied.
- A file of the hidden record, such as a photo, is kept when an extension deletes it from the kept one.
- It gets the tags of both.
- If the hidden record holds text from outside, such as a public form's answers, the kept one is marked as holding it too.

A merged project's tasks move to the kept project, done ones and subtasks included, and move in Todoist too ([integrations](../external/integrations.md)). A task that is later put in the hidden project goes to the kept one, also by Undo of an AI change from before the merge.

**Links** to the hidden record count as links to the kept one: those of notes, canvases, tasks, events and the records of extensions, such as a talk, a gift or a goal, and those in a workflow's conditions and a saved view's calendar feed.

- What the server gives out names the kept record in them. A list that would then name it twice names it once, and a link from the kept record to the hidden one is left out.
- Asking what links either of the two, or filtering by its id, finds what links both. Through a chain, all of them stand for the last record.
- The stored link keeps the old id, and so does the text of a note or a canvas. Saving a record that was read this way doesn't change a link that was left as it was, nor one that was left out. A list without a link to a hidden record is saved as it is sent. An edit of an item that stands for several, such as a friend who is linked as both records, is made in each of them. After Undo every link names the record it was made for.
- When both have a birthday, the calendar, Today and search show the kept record's only. The same goes for other all-day events that repeat every year with one rule and that an extension made for the two. Any other repeating event of the hidden record still shows, next to the kept one's.

A project's tasks are the exception: they are moved, as above, and Undo moves them back.

> Technical note: `Merges` in `crates/aquamarine-core/src/identity.rs` (`follow`, `unfollow`), read once for an answer by `standing` in `crates/aquamarine-server/src/routes/identity.rs`.

The hidden record stays whole. It is left out of lists, of search, of how many records use a tag, and of what the AI, MCP clients and captures are given. It can't be edited, archived or deleted. It is still read by its id, is in the workspace export and counts towards a collection's 5000 records. A hidden project's keyword stays taken.

**Undo** goes field by field. A field that nobody edited since the merge gets the value it would have without that merge: its earlier value, with what the later merges that still stand give. One that was edited since stays, and the answer names it (`left`). Tags count as one field, and a new name for a tag is no edit. The tasks that moved and are still in the kept project go back, but one that a later merge brought too goes back with that merge; `left` has "tasks" when some are elsewhere. The mark for text from outside goes when no such text can be left: not while another marked record is merged here, nor when the kept record was edited at all since the merge, as an edit can move the text to another field. Another merge or its Undo is no edit. 90 days after the merge the mark always stays, because the log of changes goes back no further. The two then count as not the same; the card takes that back, as it asks again. A repeated Undo answers as the first one did.

**Not the same** is kept for the two records, in either order, whatever is edited later. It can be taken back, and a merge takes it back.

**Deleting the kept record** in Aquamarine also deletes every record merged into it. None of them is in a list, a search, a count, the change feed, the export or a tool any more. Deleting the hidden one is refused.

**Undo of that delete**, by the notice or Ctrl+Z, brings the kept record back with all that was merged into it, hidden as before: values, tags, photos, handwriting, the links that name it, what was marked as not the same, and the merges, so that Undo of each merge still works.

- For a person, an organisation or a place, the server keeps the hidden records and the merges aside, encrypted, and gives them back when the record is made again under its id in the same workspace. The daily clean-up deletes them for good once they are 24 hours old, so 24 to 48 hours after the delete, with the files that nothing else needs.
- After that, Undo brings back the kept record alone, and a notice that stays says so: "The record that was merged into it could not be brought back.", or "2 records that were merged into it could not be brought back."
- A project's delete is sent only when its Undo is over, so the server deletes the group at once and keeps nothing.
- Undo a second time, or on another device too, changes nothing.

A kept project that is deleted in Todoist takes no other with it: see Edge cases.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| A chain | A merged into B, then B into C: both stand for C. Undoing the first merge is refused until the second is undone. | No effect. |
| Two merges into one record | Each has its own Undo, in any order. What the other one also gives stays. | No effect. |
| Encrypted collection | The device that has the key makes the merge or its Undo, and sends the kept record and what Undo needs sealed. | Turning encryption on, and moving to a new key, takes the hidden records and what Undo needs along, also of a record that was deleted in the last day. |
| Encrypted notes | No effect. | No effect. |
| Member (not owner) | Same as owner. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Leaves the card, or closes the dialog. Nothing is merged. | Cannot happen. |
| Click outside | Closes the dialog. Nothing is merged. The card in Needs you stays. | Cannot happen. |
| Navigate away | Cannot happen. | Cannot happen. |
| Switch workspace | Cannot happen. | Cannot happen. |
| Window hidden or closed | Cannot happen. | Cannot happen. |
| Server unreachable | Nothing is merged. A merge is not queued. | The same. |
| Signed out | Nothing is merged. | The same. |
| Key unavailable | The card, "Merge with…" and "Merged from" don't show. | Nothing is merged. |
| Changed elsewhere | The merge and an edit wait for each other. An edit of the kept record keeps what the merge gave it. | The same. |
| Deleted elsewhere | "not found". | The same. |
| Input changes | Cannot happen. | Cannot happen. |

Either the whole merge or Undo is saved, or none of it. Two merges of the same two at once make one.

## Interactions with other systems

**Permissions.** Any member of the workspace can merge, undo and mark, and all of it counts for everyone. An extension's page has "Merge with…" and "Merged from", but only the app draws and answers them. Tokens, extensions, runners, AI runs and MCP clients can't, and get the same refusal whether or not a record exists.

**Encryption.** The server can't check that two encrypted records are of one kind or not archived; the app does. It stores the sealed record and the sealed Undo data only while both records are as the device read them. Tags and the mark for text from outside stay with the server. See the [privacy model](../../privacy-model.md).

**Offline and sync.** The change feed names both records. The hidden one comes without its data and with the id it was merged into, so a device drops it. A device keeps which record stands for which, also for a start without a network, and reads it again when the feed names a merge or its Undo. Records that link the hidden one are not in the feed; the device follows their links itself. A device that saves such a link after the Undo stores it for the kept record.

**A change made offline** to the hidden record, sent after the merge, goes to the kept one: its empty fields are filled, its lists get the items they lack, and what was written in long text, such as notes, joins the text that is there. A notice that stays names each other field that already had another value there, with the value that was typed: "The record you changed was merged into “Ana Bell”. Not changed there: job (Cook)." Fields of the form that were not changed don't count. A delete made offline deletes nothing, and a notice says so. With a connection, an edit of the hidden record in a form that was already open is refused, and the form keeps its words.

**Other devices and members.** They see the change with the next sync. A screen that shows the hidden record goes to the kept one. "Not the same" is in no feed; it is read with the merges.

**History and undo.** Activity has one entry for the merge and one for its Undo, with both records and the tasks that moved. On the hidden record it reads "merged into another or separated".

**Containers.** Both records are in one workspace. A project's tasks move with it.

**Archived and locked state.** Archived records are refused. The kept record can be archived later; the hidden ones stay hidden.

**Workspace folder.** No interaction.

**Publishing.** No interaction.

**Extensions.** People and Organisations and places have the records that can be merged. An extension that lists its records doesn't get hidden ones, and gets the links of the others to the kept record. Asked for the events of one record, it gets those made for the hidden ones too, the record's own first, so that it can change or delete each. Removing an extension keeps its records and merges, and adding it again brings both back.

**AI and MCP.** No tool merges. A tool that reads one record by the hidden one's id answers the kept one, and `about` does too. A tool that changes a hidden record is refused with the id of the kept one.

**Notifications and webhooks.** Each task that moves sends `task.updated`. A task or an event that only links the hidden record sends nothing; its next webhook names the kept one.

**Preferences.** No preference applies.

## Edge cases

- If both projects are in Todoist, the old one stays there, empty. Deleting it there does not end the merge; Undo adds it there again.
- If the kept project is deleted in Todoist, it is deleted here as any project is, but the ones merged into it are projects of their own there and are kept. Each merge into it ends: that project is shown again, as it was, with the tasks that moved with it and are still here. What was merged into that one stays merged.
- A task that is under another one in Todoist moves with that one there.
- The app follows links as it reads them: in a note's text, "Linked from", the link graph, extension views, saved views, a project's address, tabs and task filters. The text of a note still has the old name.
- An app from before this shows the hidden record where a link names it, and can't change it.
- Undo of a merge that was made before the collection was encrypted by an earlier version of the server is refused, as what it needs was deleted.
- The title of a birthday event keeps the name it was made with.
- A link that is taken off, saved and put back, also by Undo of that edit in the app, now names the kept record. After Undo of the merge it still does, and not the record it was first made for.
- The same goes for a link in a list that is itself inside an item of a list, when that inner list is changed. No extension that comes with Aquamarine has such a link.
- Deleting a person also deletes their log entries, gifts, debts and events, and Undo makes them again. One that was made for the hidden record is made for that one again. An app from before this makes it for the kept record.
- After Undo of a delete, a record that holds text from outside and was edited since the merge keeps its mark for good, also after Undo of the merge.
- If a record with the id of a hidden one was made meanwhile, that one stays as it is and the merge is not brought back.
- If the kept person has no birthday event of its own, the hidden one's shows for it. Changing the kept person's birthday then changes that event, and Undo doesn't change it back.
- Both birthday events stay in Google Calendar when events are sent there.
- A workflow of one tool that changes the hidden record fails with the id of the kept one.

## Open questions and verification

- Kept tests: contract cases `identity/merge-undo`, `identity/projects`, `identity/edited-then-undo`, `identity/one-of-two-undone`, `identity/ai-undo-after-merge`, `identity/outside-text`, `identity/two-at-once`, `identity/task-joins-during-merge`, `identity/edit-waits-for-merge`, `identity/chain`, `identity/deleted`, `identity/delete-undone`, `identity/permissions`, `identity/refusals`, `identity/not-the-same`, `identity/lists-leave-out-hidden`, `identity/encrypted`, `identity/chosen-values`, `identity/links-follow`, `identity/own-links-follow`, `identity/lists-saved-as-sent`, `identity/edit-reaches-each-link`, `identity/birthdays-show-once`, `identity/views-and-checks-follow`, `service-sync/todoist-projects-merged` and `service-sync/todoist-merged-project-deleted-there`. Unit tests in `crates/aquamarine-core/src/identity.rs`: `a_merge_fills_empty_fields_and_joins_lists_without_repeats`, `a_link_to_a_hidden_record_reads_as_one_to_the_last_of_its_chain` `a_save_of_what_was_read_keeps_the_stored_links`, `a_saved_list_keeps_equal_items_and_gives_each_stored_link_its_edit`, `a_save_over_no_link_to_a_merged_record_is_saved_as_sent`, `undo_of_one_of_two_merges_keeps_what_the_other_gives`, `a_late_change_to_a_hidden_record_fills_the_kept_one_and_names_the_rest`, `pairs_to_ask_about_leave_out_all_that_no_member_should_be_asked` and `a_save_of_all_that_was_read_changes_nothing`; in `crates/aquamarine-server/src/routes/workflow_conditions.rs`: `a_condition_on_a_hidden_record_holds_for_what_links_the_kept_one`.
- Not confirmed: how the tasks of a large project arrive in the real Todoist, which limits requests.
