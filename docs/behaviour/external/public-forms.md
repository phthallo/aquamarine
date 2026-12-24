# Public forms

## Summary

A public form is a published note with a form under its text, and no word, character or backlink counts. Each answer a visitor sends becomes a new record of an extension's collection, such as a guest in an RSVP list. The visitor needs no account. The record is marked as outside text, so AI runs that read it are labelled the way they are for web clips.

The author turns it on in the publish panel under "Publish as" by picking "Form" as the type and choosing the collection under "Adds to" ([publishing](../notes/publishing.md)). "Form" is greyed out when no installed extension has a collection that can take answers. The page lives at the note's published address and takes answers at `<address>/form`. Everything else about published pages works as for any page ([published pages for visitors](published-pages-for-visitors.md)).

Layout choice: three layouts were considered: one column of labelled fields under the note, the fields beside the note on wide screens, and one question per screen. One column won. It needs no script, reads the same on a phone, and keeps the note's text as the one focal point above a single filled "Send" button. One question per screen needs a script or a round trip per field.

## The simple case

The author has an RSVP extension with a `guests` collection and publishes a note "Party" as a form over it. A visitor opens the link and sees the note, then a field for each property of the collection's schema: "Name", "Coming?" as a dropdown, "Guests (optional)" as a number, "Note (optional)" as a text area. They fill it in and press "Send". The page reloads with "Answers sent." The author finds a new guest record in the extension, marked `untrusted`.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Form: open the page
    Form --> Errors: Send, a field wrong (discard)
    Errors --> Form: fix and send again
    Form --> Sent: Send, valid (commit)
    Form --> Closed: collection sealed, removed or requiring a field not shown (discard)
    Form --> Limited: too many answers (discard)
```

### Starting

Opening the page reads the collection's schema at that moment. A field is shown for each property a form can show, in the order the schema is stored, or in the publisher's chosen order when the publication names its fields (through the API).

| Schema property | Field |
|---|---|
| `string`, `maxLength` up to 200 | one-line text |
| `string` with no `maxLength` or a longer one | text area, at most 5000 characters |
| `string` with `format` `date`, `email` or `uri` | date, email or address field |
| `enum` of text values | dropdown of the choices, labelled by `x-labels` where given |
| `number` or `integer` | number field, with `minimum` and `maximum` |
| `boolean` | checkbox |
| arrays, objects, `$ref`, an `enum` with other values, `x-input` `hidden`, `image` or `note`, any `x-ref`, keys outside `A-Z a-z 0-9 _ -` | not shown |

A property with no `type` counts as text, and a list of types counts as its first one besides `null`. The label is the property's `title`, or its key with `_` and `-` read as spaces and the first letter capitalised (`due_date` reads "Due date"), the same as the app's saved views (`viewField` in `views/generic/model.js`). Fields the schema does not require read "(optional)". At most 30 fields are shown.

### Ending at once

The visitor can leave at any time; nothing is sent until "Send".

### Becoming extended

Not applicable: the page is one plain form.

### While extended

Not applicable.

### Finishing

**Send.** The server checks, in this order: the anti-forgery token; that the page is still a live form (404 otherwise); a hidden field people never fill (when filled, the answer looks like success and nothing is saved); the rate limits; that the collection can still take answers; then each field against its schema. Text is cleaned of hidden characters and HTML comments.

- A field wrong (422): the form shows again with the entries kept and an error under each wrong field: "Fill this in.", "Use at most N characters.", "Enter a date, like 2027-01-31.", "Enter an email address, like name@example.com.", "Enter an address starting with https://.", "Pick one of the choices.", "Enter a whole number.", "Enter a number from A to B."
- The schema refuses the answers for a reason the fields do not show, or the collection is full (422): the server's message shows under the form.
- The collection was sealed, removed or uninstalled, or requires a field the form doesn't show (503): "This form isn't taking answers right now."
- Rate limits (429): "Too many answers. Try again in a few minutes." 10 submissions per 3 minutes from one address across all published forms, 5 per address per page and 60 per page in 10 minutes.
- Valid: the record is saved and the page redirects to `?sent=1`, which shows "Answers sent."

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| End-to-end encrypted collection | Refused at publish: "This collection is end-to-end encrypted, so a public form can't add to it". Not listed under "Adds to". | Sealed after publishing: the page says it isn't taking answers, and sends are refused with 503. |
| Missing collection or extension | Refused: "Choose a collection of an installed extension for the form". | The page says it isn't taking answers. |
| Fields named through the API | Each must be one a form can show ("A form can't show age"), and every required field must be among them ("The form must include every required field: coming"). | No effect. |
| Collection with no field a form can show | Refused: "This collection has no fields a form can show". | Cannot happen. |
| Collection that requires a field a form can't show, such as a link to a person | Refused: "A form can't show Person id, which the collection requires. Choose another collection." Not listed under "Adds to". | An update of the extension did this: the page says it isn't taking answers, and sends are refused with 503. |
| Field the extension's update hides or newly requires | Publishing again leaves out a field a form can no longer show and adds a newly required one. | A hidden field leaves the form at once. A newly required one closes the form until the note is published again. |
| Password | The visitor enters it first, as on any page. | No effect. |
| Canvas | Refused: "A canvas can only be published as a canvas". | Cannot happen. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect: the page has no script. | Cannot happen: no extended state. |
| Click outside | No effect. | Cannot happen. |
| Navigate away | Nothing is sent. | Cannot happen. |
| Switch workspace | Cannot happen: visitors have no workspace. | Cannot happen. |
| Window hidden or closed | Nothing is sent. | Cannot happen. |
| Server unreachable | The browser shows its own error; nothing is saved. | Cannot happen. |
| Signed out | Cannot happen: visitors are not signed in. | Cannot happen. |
| Key unavailable | Cannot happen: sealed collections take no answers. | Cannot happen. |
| Changed elsewhere | A schema changed since the page loaded applies on Send; the form shows again with the new fields' errors. | Cannot happen. |
| Deleted elsewhere | An unpublished, archived or expired page answers as any gone page; a send to it is 404. | Cannot happen. |
| Input changes | Keyboard, touch and mouse all work; fields follow the browser. | Cannot happen. |

## Interactions with other systems

**Permissions.** Any member who can publish can make a form over any installed extension's collection.

**Encryption.** Answers are stored as the server stores any plain record, encrypted at rest. A collection that is end-to-end encrypted takes no answers, since the server cannot seal them.

**Offline and sync.** The new record reaches devices through the change feed like any other.

**Other devices and members.** Each answer is its own record; answers never overwrite each other.

**History and undo.** A member deletes an unwanted answer like any record.

**Containers.** No interaction.

**Archived and locked state.** Archiving the note takes the page down.

**Workspace folder.** No interaction.

**Publishing.** Every other setting of the page applies.

**Extensions.** The record is the extension's own, validated against its schema and its collection's size limit.

**AI and MCP.** The record carries `"untrusted": true`. An AI run that reads such a record through the extension's list or get tools is marked as having read outside text (`untrusted_read`), as for a web clip. A member's own edits to the record keep the mark.

**Notifications and webhooks.** The record's change goes out to webhooks and workflows like any record change.

**Preferences.** No interaction.

## Edge cases

- A visitor can only add records; nothing on the page shows other answers.
- The "Adds to" list in the app shows the collections the server says a form can add to: not end-to-end encrypted, with a field a form can show, and requiring none it can't. The server checks again at publish.
- When the published form's collection is no longer one of them, "Adds to" reads "Choose a collection".

## Open questions and verification

- Picking a subset of fields is possible through the API only.
- Contract cases `published/form`, `published/form-refusals`, `published/form-schema-changes`, `published/form-answers-read-by-ai`, `published/visitor-posts-are-limited`; `cargo test -p aquamarine-server --lib form::`.

Verified against Aquamarine commit `6c3276edb` with branch `wp/4.3-public` on top.
