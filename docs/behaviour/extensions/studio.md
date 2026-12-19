# Studio

## Summary

Studio is a community extension for making art and writing. It adds one tab, "Studio", that holds six parts: "Library" (reference images), "Moodboards", "Palettes", "Commissions", "Posts" and "Characters". Each part is a list of records with its own record page and form ([extension records](extension-records.md)). Palettes can be saved as a theme, downloaded as CSS or as an Adobe swatch file (`.ase`), or copied to a note. A moodboard is a canvas note with library images on it. Each planned post has one event on the calendar. A daily workflow drafts captions for the posts due soon. Studio also adds MCP tools and five blueprints. It ships in `community/studio/` and appears in the server's index ([community extensions](community-extensions.md)); it is installed and turned on like any other extension ([manage extensions](manage-extensions.md)). It returns HTML, which the app cleans and draws in a sandboxed frame ([views and widgets](extension-views-and-widgets.md)).

It is reached from the "Studio" entry under "Extensions" in the sidebar, from a link to one of its records, from an event on the calendar, and from the command "Draft captions for the next posts". It works in an encrypted workspace; the limits are under Modifiers.

## The simple case

The person installs and turns on Studio and confirms the scopes it asks for. "Studio" appears under "Extensions". They open it and land on "Library", which says "No library yet" with a "New reference" button. They press it, enter a title, choose an image and press "Save". The image is kept at full size as a workspace file and shows in the gallery. They open the "Palettes" tab, press "New palette", type one colour per line, such as `#1d3557 Navy`, and press "Save". The palette page shows each swatch and a "CSS" section. They press "Save as theme". The palette is now in their saved themes and can be picked in Settings, Theme ([theme](../settings/theme.md)).

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> List
    List --> List: pick another part
    List --> Form: New
    Form --> Record: Save (commit)
    Form --> List: Cancel (discard)
    List --> Record: open a row
    Record --> Form: Edit
    Record --> Record: Save as theme, Download, Copy to a note, Mark as posted, Add new library images (commit)
    Record --> Moodboard: Start a moodboard, Open moodboard
    Record --> List: Delete, Undo
```

### Starting

The tab opens on "Library". The parts show as tabs above each list, labelled "Library", "Moodboards", "Palettes", "Commissions", "Posts" and "Characters" (the group is named "Studio"). A part that can be shown more than one way has a small segmented control, "Show as", at the end of that row, such as "Gallery" and "Table" for "Library". The row is the page's only strip of tabs. Neither is shown on a record page or a form. A path other than a part's name is a record id, from a link or a calendar event; the tab finds which part holds that record and opens its page. An id that matches no record shows "This was deleted".

Each list has a "New <thing>" button (also the key `n`): "New reference", "New moodboard", "New palette", "New commission", "New post", "New character". With no records, a list shows "No <part> yet" (for example "No palettes yet") and the same button. Search boxes read "Search library", "Search moodboards" and so on. The lists' ways of showing records:

| Part | Shown as | Grouped or sorted by | Row subtitle |
|---|---|---|---|
| Library | "Gallery" (default), "Table"; tags are editable | Search | Kind with a capital, then the credit, such as "Photo · Ana" |
| Moodboards | List | Search | "Images tagged <tag>", or "The newest images" with no tag |
| Palettes | List; tags are editable | Search | A strip of up to 8 swatches and "<n> colours" |
| Commissions | "Board" (default), "Table" | Board columns by status; sorts "Due" and "Recently changed" | "Due <date>", the price in its currency, "Deposit paid", joined with " · " |
| Posts | "List" (default), "Board" | Board columns by status; sorts "Post date" and "Recently changed" | The post's day and time, where it goes and its status ("Draft", "Ready", "Posted"), joined with " · " |
| Characters | "Gallery" (default), "List" | Search | The role |

A new post starts with its status set to "Draft". A palette is a name, a list of colours and notes. A commission has a title, a status ("Enquiry", "Accepted", "In progress", "Delivered", "Paid", "Cancelled"), a client (a person from People), a price, a currency, "Deposit paid", a due date, a brief and references (library images, notes or other records). A post has a title, "Post at", a status, "Where", an image, a caption and a link. A character has a name, role, portrait, story (a note or folder), description, "Wants" and notes. A reference has a title, image, kind ("Photo", "Artwork", "Pose", "Texture", "Colour", "Screenshot", "Other"), source address, credit and notes.

### Ending at once

"Cancel" on a form returns to the list or the record and changes nothing. Opening a record page, switching parts, and "Download CSS" or "Download swatches (.ase)" change no record.

### Becoming extended

- **Palette form.** The colours field takes one colour per line. A line can hold a six-digit or three-digit hex code with or without `#`, in any case, anywhere in the line, and a name before or after it, such as `#1d3557 Navy`, `Slate 7A8B99`, `#a3b18a, sage` or `fa0`. On "Save" each line is stored as a lowercase six-digit code, then a space and the name. Commas, semicolons, colons, bars and dashes around the name are dropped, and a name is cut to 40 characters. `fa0` is stored as `#ffaa00`. A line with no hex code stops the save and the form stays open with the error `"<the line>" has no hex colour, such as #1d3557`. A palette holds at most 32 colours.
- **Moodboard form.** "New moodboard" asks for a title and a "Library tag". On "Save" Studio first makes a canvas note with the board's title and puts on it a file card for each of the first 40 library images that have a file: those with the tag, or the newest with a blank tag. Then the record is saved with the note's id, and the page shows "Made a moodboard" with "Undo". Editing a moodboard keeps its canvas and makes no new one, and shows "Saved".
- **Start a moodboard.** On a library image that has a file, the button "Start a moodboard" makes a canvas note and a moodboard record, both named after the image, with that image as the only card. It opens the new moodboard page and shows "Made a moodboard" with "Undo". The moodboard has no tag.
- **Add new library images.** On a moodboard page the button "Add new library images" reads the canvas, finds the library images (tagged, or the newest 40) that are not yet on it, and adds a file card for each below everything already there, four to a row. It shows "Added 1 image" or "Added <n> images" with "Undo", which puts the canvas back as it was before and shows "Took the images off". When nothing is new it shows "Every library image tagged <tag> is on it", or "The newest library images are on it" with no tag, and changes nothing.
- **Palette actions.** A palette page has four buttons after "Edit": "Save as theme", "Download CSS", "Download swatches (.ase)" and "Copy to a note".
- **Mark as posted.** A post whose status is not "Posted" has a "Mark as posted" button. It sets the status to "Posted" and shows "Marked as posted" with "Undo", which puts back the earlier status.
- **Draft captions for the next posts.** A command. It turns on the workflow below if it is not on, then runs it at once.

### While extended

A form keeps what was typed until "Save" or "Cancel". The record page of a palette shows its swatches (the colour's name, if any, and its hex code under each), its tags, its notes, and a "CSS" section with the CSS that "Download CSS" saves. A moodboard page shows "Open moodboard", which opens the canvas note, and a line: "Library images tagged <tag> go on it." or "The newest library images go on it.", then "Move, resize and add to them on the canvas." The person moves and resizes the cards with the canvas itself ([files](../notes/files.md)).

A moodboard's canvas is an ordinary note. The "Moodboard" blueprint's canvas has four groups, "Mood", "Colour", "Texture" and "References".

### Finishing

- **Save.** A saved record shows its page with the status note "Saved". An image chosen in a form is stored as a workspace file at full size, named after the collection with eight random characters (such as `references-1a2b3c4d.png`), never the record's title, so two records never share a file; the record keeps the file's name. A save stopped by a form error keeps the chosen image for the retry. Saving a post or deleting it changes the calendar as described below.
- **Delete.** "Delete <thing>" on a record page removes the record, returns to the list and shows "Deleted <thing>" with "Undo", which makes the record again with the same id and tags. Deleting a moodboard does not delete its canvas note; deleting a library image does not remove its card from a canvas.
- **Save as theme.** The palette is saved as a theme with the palette's name, for both the light and the dark scheme, with the theme mode set to follow the system. The app shows "Saved theme <name>" with "Undo", which removes the theme again. If a theme with that name exists, the button shows the failure "You already have a theme called <name>. Rename the palette or delete that theme first." and changes nothing. Another error shows its own message.
- **Download CSS.** Saves `<name>.css` through the app's save-file step: the palette's name in lowercase with runs of other characters turned into `-` (the file is `palette.css` when nothing is left). The file is a `:root` block with one variable per colour, `--<palette>-<colour name>: <hex>;`. A colour with no name, or whose name makes an empty variable name, is numbered by its position, from 1. A name used twice gets `-<position>` added to the second.
- **Download swatches (.ase).** Saves `<name>.ase`, an Adobe swatch exchange file with one RGB colour per palette colour, named by its name or its hex code. Photoshop, Illustrator, Affinity, Krita and Procreate import it.
- **Copy to a note.** Makes a note, at the top level, titled "<palette name> palette". Its body is a table with the columns "Colour" and "Hex", one row per colour, and a `css` code block with the same CSS. It shows "Made the note <title>" with "Undo", which archives that note. Each press makes another note.

#### Save as theme, exactly

The theme's colours come from the palette, one set for each scheme:

| Token | Light scheme | Dark scheme |
|---|---|---|
| Background | the lightest colour, mixed toward white until its relative luminance is at least 0.8 | the darkest colour, mixed toward black until its relative luminance is at most 0.03 |
| Text | the darkest colour, mixed toward black until it reaches a contrast of 7:1 on the background | the lightest colour, mixed toward white until it reaches 7:1 |
| Muted text | text mixed toward the background as far as it stays at 4.5:1 or more | same |
| Accent | the most saturated colour, mixed toward black until it reaches 3:1 on the background | the same colour, mixed toward white |
| Text on accent | black or white, whichever has more contrast on the accent | same |

The surface, second surface and line tokens are the background mixed 3, 6 and 18 percent toward the text. A palette with poor contrast is adjusted, not refused. A palette with one colour uses it for the background and text of each scheme, adjusted the same way.

#### The posts on the calendar

Every planned post has one calendar event linked to its record. The event is titled "Post: <post title>", is not all-day, has the post's "Where" as its location, starts at "Post at" and lasts 15 minutes. The event is made or corrected:

- when the extension starts;
- when "Posts" is opened as a list;
- after other changes in the workspace, two seconds after they stop, at most once a minute.

One pass runs at a time, with at most one waiting. A pass makes the event of a post that has none, changes the one whose title, location or start differs, deletes extra events for the same post, deletes the event of a post whose "Post at" is not a valid time, and deletes events whose post no longer exists. A post made by an MCP client therefore gets its event within a minute, or when "Posts" is opened. An event opens its post: the event's record link opens Studio on that post. When more events exist than one list returns (200), a pass asks for each post's events one by one and does not delete events whose post is missing.

#### The caption workflow

Studio declares the workflow "Get posts ready" ([workflows](../workflows.md)): every day at 08:00, on the server. Its purpose is "draft captions for the posts planned for the next two days". The run lists the posts due today and in the next two days, and for each one that is not posted and has an empty caption writes a short caption in the member's voice from its title, where it goes and any linked notes, and saves it with `studio_posts_update`. It leaves a caption the person wrote and posts nothing anywhere. The "Posting plan" blueprint adds it. The command "Draft captions for the next posts" sets it up and runs it at once. Whether changes wait for approval follows the member's "Ask first" choice in Settings, Workflows.

When "Posts" is encrypted end to end, the server cannot read the posts and nothing is decrypted there: the run lists no post, changes nothing and ends with "Waiting: the posts are end-to-end encrypted, and this run can't read them." The "Posts" list then shows the line "Captions skip encrypted posts for now (<n> posts)" ("1 post" for one) above the list, with the button "Open workflow", which opens the workflow in Settings, Workflows. It counts the posts due today and in the next two days that are not posted, have no caption, and were last changed before the workflow's last run. The line is not shown before the workflow is set up or has run, while changes of the workflow wait for review (a run that proposes captions could read the posts), or while "Posts" is not encrypted.

#### Blueprints

A blueprint adds notes, templates, routines and views in one step.

| Blueprint | Adds |
|---|---|
| Moodboard | A canvas note "Moodboard" in the folder "Studio/Moodboards" with groups "Mood", "Colour", "Texture" and "References"; a "Library" gallery view of the images. Studio's next pass (below) gives the canvas a moodboard record, so it is listed under "Moodboards". |
| Manuscript | An "Outline" note in "Manuscript"; templates "Chapter" (`word_goal: 3000`) and "Scene" (`word_goal: 1000`) in "Manuscript/Templates"; the routine "Morning pages" on weekdays (5, 45 and 5 minutes); a "Characters" gallery view. |
| Practice routines | The template "Practice session" in "Studio/Practice", tagged `practice`; the routines "Warm-up sketches" (Monday, Wednesday, Friday) and "Weekend study" (Saturday); a "Practice by tag" view of notes grouped by tag. |
| Commission views | A note "New commission checklist" in "Studio"; the views "Commissions by status" (board) and "Commissions due" (table of status, due date, price and currency). |
| Posting plan | The view "Posts by status" (board by status, in post-date order) and the workflow above. |

The `word_goal` in the templates is what the [Word count widget](community-extensions.md) shows progress against.

#### MCP tools

A client with a token for `read:extensions` or `write:extensions` sees these tools; each name is shown with the extension's prefix.

| Part | Tools |
|---|---|
| Library | `references_add` (a title and the source page's address in `source`; an image can only be added in the app), `references_list` (`query` matches a title, credit, note or tag; `tag` keeps one tag), `references_update` |
| Moodboards | `boards_create` (`title`, `tag`, a library tag whose images go on it, and `tags`) and `boards_list`, which returns each board's `note_id`; to add a library image to a board, use `notes_add_card` with the reference's `file`. There is no tool to change a moodboard. |

**Board records and canvases.** Each calendar pass (see "The posts on the calendar") also matches moodboards to canvases. A moodboard record without a `note_id`, such as one `boards_create` made, gets a canvas named after it with the library images a new moodboard gets, and its `note_id` is set. An active canvas titled "Moodboard" that no moodboard record names, such as the blueprint's, gets a record with that title and no tag. Until Studio runs on one of the member's devices, a board made over MCP has no canvas.
| Palettes | `palettes_add`, `palettes_list`, `palettes_update`; `colors` is a list such as `["#1d3557 Navy", "#e63946"]` with a lowercase `#rrggbb` code and an optional name; `colors` on update replaces the whole list |
| Commissions | `commissions_add`, `commissions_list`, `commissions_update`; `client` holds `people/<record id>` from People's `people_find`; `due` is `YYYY-MM-DD`; `filter` such as `{ "status": "in_progress" }` |
| Posts | `posts_add`, `posts_list`, `posts_update`; `post_at` is an ISO date and time |
| Characters | `characters_add`, `characters_list`, `characters_update` |

There is no `_get` tool: `_list` returns whole records, and a server limit of 20 tools for each extension leaves no room for one per part.

No tool deletes a record. The capture text tells the assistant to add a reference, palette, commission, planned post or character the person mentions with the `studio_*_add` tools, and to give a palette's colours as `#rrggbb` codes. A palette added over MCP is stored as given, without the tidying the form does, so a line that does not match `#rrggbb` with an optional name is refused by the record's schema.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Extension off | The tab says "This tab's extension is off." No calendar events are made or corrected. | Turning it on draws the tab and runs a calendar pass. |
| Encrypted workspace | Notes are sealed. Studio reads and writes them decrypted on this device, so moodboard canvases and "Copy to a note" notes are sealed. | The workflow runs on the server, which reads only plain post records; see Encryption below. |
| Encrypted collection | The extension's row asks to encrypt the collections it declares. Sealed records are opened on the device. | A record this device cannot open shows as not available. |
| Moodboard with a tag | Images tagged with it go on the canvas. | A tag typed later is used the next time "Add new library images" runs. |
| Moodboard without a tag | The newest library images go on it. | Same. |
| No hex code on a palette line | The save is refused with the line quoted. | The form keeps the typed text. |
| Member | Cannot turn extensions on. | Can use Studio once an admin turned it on. Saving a theme needs the `write:settings:theme` scope the admin confirmed. |
| Narrow window (under 768 px) | The parts show as tabs over the list, with "Show as" at the end of the row. | The sidebar is a drawer ([narrow window](../shell/narrow-window.md)). |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Closes a confirm. A form stays open. | Same. |
| Click outside | No effect. | No effect. |
| Navigate away | A form's typed text is lost. | A save, a download or a calendar pass already started continues. |
| Switch workspace | The extension stops. | A run of "Get posts ready" already started continues on the server. |
| Window hidden or closed | Typed text is lost. | A calendar pass in flight may stop; the next pass corrects the events. |
| Server unreachable | Saves and actions fail with an error shown in the tab. | A save of a record made offline queues like any record write ([extension records](extension-records.md)); creating a canvas, saving a theme and storing an image need the server. |
| Signed out | The extension stops. | Same. |
| Key unavailable | Encrypted records cannot be opened or saved. | A canvas this device cannot open cannot be filled; "Add new library images" fails. |
| Changed elsewhere | The tab draws again when its records change. | A form keeps the text typed. A calendar event moved elsewhere is put back to the post's time at the next pass. |
| Deleted elsewhere | The page shows "This <thing> was deleted". | A save fails. A post deleted elsewhere loses its event at the next pass. |
| Input changes | No effect. | No effect. |

The person is left on the tab, the record page or the form.

## Interactions with other systems

**Permissions.** Studio asks for `read:notes`, `write:notes` (moodboard canvases and copied palettes), `read:calendar`, `write:calendar` (post events), `read:workspace` (to hear of synced changes, so a post added over MCP gets its calendar event; a price with no currency shows as a plain number) and `write:settings:theme` (Save as theme). Registering the extension needs an owner or admin. A member can use it once it is on. The MCP tools follow the token's `read:extensions` and `write:extensions`.

**Encryption.** Records of an encrypted collection are sealed on the device. A note Studio makes is sealed when notes are end-to-end encrypted. Library images are workspace files and follow the workspace's file encryption; their names never carry a record's title. "Get posts ready" runs on the server, which cannot read the records of an encrypted collection and decrypts nothing, so with "Posts" encrypted it waits and says so, as described under "The caption workflow" ([workflows](../workflows.md)).

**Offline and sync.** Record saves queue offline and are sent when the server answers ([extension records](extension-records.md)). Making a canvas note, storing an image, the calendar pass and saving a theme go to the server and fail offline. The calendar pass runs again at the next change or at the next time "Posts" is opened.

**Other devices and members.** Records are shared with the workspace. Each device runs its own copy of the extension and its own calendar passes; two devices correcting the same post's event reach the same result. A saved theme belongs to the member who saved it.

**History and undo.** "Undo" is offered after Delete, "Mark as posted", "Add new library images", "Save as theme", "Copy to a note", "Start a moodboard" and saving a new moodboard. There is none after the downloads, which change nothing in the workspace. The Undo of a new moodboard deletes its record and archives its canvas, and the Undo of "Copy to a note" archives the note. Archiving goes through the app's own archive, so the app shows "Archived <title>" with its own "Undo", which restores the note, and the note is in Archived. The undo of "Add new library images" restores the canvas as it was when the button was pressed, so changes made on the canvas in between are lost.

**Containers.** Per workspace. Blueprint notes go in the folders named above; "Copy to a note" and a moodboard's canvas go at the top level.

**Archived and locked state.** A record this device cannot open shows as not available. A moodboard whose canvas note was archived or deleted shows its page, and "Add new library images" fails.

**Workspace folder.** Moodboard canvases and copied palettes are notes and mirror to the workspace folder like any note ([workspace folder](../workspace-folder/workspace-folder.md)). Library images are workspace files. Records are not mirrored.

**Publishing.** None. A moodboard canvas is a note and can be published like one ([publishing](../notes/publishing.md)).

**Extensions.** Owned here. A commission's client is a People record, picked from People and shown as a link. A commission's references can be library images, notes or records of other extensions. The manifest declares reference entries for library images, palettes, commissions, posts and characters, which open in Studio; moodboards are reached from their notes instead.

**AI and MCP.** See MCP tools above. The workflow "Get posts ready" is an AI run: its runs and changes show in Settings, Workflows.

**Notifications and webhooks.** None. A post is not posted anywhere by Studio; its calendar event is the only reminder.

**Preferences.** Studio has no setting of its own. Saved themes appear in Settings, Theme ([theme](../settings/theme.md)).

## Edge cases

- Two palette lines for colours with the same name get `-<position>` in the CSS variable of the second.
- A palette name with no letters or digits downloads as `palette.css` or `palette.ase` and prefixes its CSS variables with `palette`.
- A palette saved as a theme twice fails the second time; the first theme is not changed.
- A library image with no file (an entry added over MCP with only a title and source) shows no "Start a moodboard" button and never goes on a canvas.
- A moodboard fills with at most 40 images at a time. More tagged images go on after the first are placed, by pressing "Add new library images" again.
- A card moved or resized on the canvas stays where the person put it. A card deleted from the canvas comes back the next time "Add new library images" runs, because its image is no longer on the canvas.
- A post whose "Post at" is invalid has no event.
- A post marked "Posted" keeps its event.
- A moodboard record with a note id of a deleted canvas fails on "Add new library images".

## Design choices

**One tab with parts, not a tab per collection.** Every other community extension has one sidebar tab. Six tabs from one extension would crowd the sidebar. Notion keeps a database per page and links them from one workspace page, Milanote keeps boards inside one workspace, and Eagle keeps one library window with folders on its side. Each of them keeps a creative library behind one entry point. Options considered:

- A: one tab per collection.
- B: one tab with the parts as tabs over each list. Chosen.
- C: one tab with a side list of the parts. Rejected: a second column inside a page next to the sidebar is cramped at 390 px and 768 px.

**"Show as" sits at the end of the parts row, not as a second strip of tabs.** Two stacked strips of tabs (the parts, then "Gallery" and "Table") read as two levels of navigation of the same weight. The parts are where the person is; "Show as" only changes how the list is drawn, so it is a small segmented control (`ext-toggle`, as Recipes and Subscriptions use for their view choices) at the end of the parts row. Options considered:

- A: a second strip of tabs under the parts. Rejected: two strips of equal weight.
- B: a segmented control at the end of the parts row. Chosen.
- C: a "Show as" menu button. Rejected: it hides a choice of two or three behind a click.

**Palette colours are typed one per line as "#hex Name".** A grid of colour pickers does not take a list pasted from Coolors, Adobe Color or Lospec as it comes, and a typed line does. A line with no hex code is refused with the line quoted.

**Save as theme adjusts a palette and never refuses one.** The lightest colour is the light background and the darkest the dark one, each pushed toward white or black until text can reach 7:1. Text is 7:1 or more, muted text 4.5:1 or more, and the most saturated colour is the accent at 3:1 against the background. Text on the accent is black or white, whichever reads better. A palette with poor contrast is adjusted, not blocked.

**Moodboards are canvases.** A canvas (JSON Canvas) holds the library images as file cards, so the person moves and resizes them with the app's canvas. A moodboard record remembers its canvas and its library tag, so "Add new library images" can add images tagged later, and "Undo" takes them off again.

**Word count's daily goal changes through a command.** The command "Change daily word goal" steps through Off, 250, 500, 1,000 and 2,000, because a widget can only run commands and cannot hold a form. See [community extensions](community-extensions.md).

## Open questions and verification

- Known gap: with "Posts" encrypted, "Get posts ready" waits and drafts nothing. A run on a device or a runner gets only notes and People in its decrypted context, not an extension's own records, so captions for encrypted posts need that context extended to records.
- Not confirmed: how the reference entries without a prefix are reached from a note's picker ([reference picker](reference-picker.md)).
- Not confirmed: whether another member's turned-on state is visible to an admin.
- The index entry version (1.0.0) will change when the extension updates; `community/index.json` is the source.
- Kept tests in `clients/app/test/extensions/studio.test.ts`: "keeps one calendar event per planned post, from the tab or an MCP client, and drops it with the post", "tidies typed colours, refuses a line with none, and saves a palette as a theme that stays readable", "hands over a palette as CSS and as an Adobe swatch file", "starts a moodboard canvas from a library image, adds tagged images later, and Undo takes them off", "makes the canvas of a board an MCP client created, and a board for the blueprint's canvas", "shows the parts as the one strip of tabs, with the part's Show as choice at its end", "takes back a palette copied to a note", "says the captions wait for this device while Posts is encrypted".

Verified against the code on branch `wp/5.4-studio` after commit `4df5d1457`.
