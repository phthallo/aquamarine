# Saved

## Summary

Saved is a community extension (`community/saved`) with one tab. It lists the web pages the person sent as links from a capture box, and the photos, videos and files they added. The app reads each page and keeps its text as a note in the folder "Saved". An item has the page's title, site and author, and is unread or read, and archived or not.

| | |
|---|---|
| Scopes | none |
| Collections | `items` |
| MCP tools | `saved_list`, `saved_get` |
| Code in the app | `clients/app/src/saved.ts`, `saved_address.ts`, `saved_consent.ts`, `saved_files.ts`, `saved_folder.ts`, `saved_join.ts`, `saved_offline.ts`, `saved_rules.ts`, `saved_search.ts`, `saved_sync.ts` |

## The simple case

The person copies a page's address, pastes it into the box on Today and types "for the boat trip". The address shows as a link in the row above the text. They press Enter. The entry in the daily note is a line with the link, then the words, and says "Filed to Saved", with Undo. A moment later the link's words change from the address to the page's title. The Saved tab lists the page as unread. A press on it opens the note with its text.

## The interaction, event by event

### In the box

A paste becomes a link when the whole paste is one `http` or `https` address and the caret's line has no words. An address that is typed, or pasted inside a sentence, stays text. The link shows the site and the path under it, or "Saved 12 Dec" when the page was saved before. Its button removes it, with Undo. The box on Today, the docked box, the launcher, the phone's box and another day's box all take links. A box that asks the AI keeps the address as text.

### Sending

The entry has one line for each link, before the words. On Task, the links go in the task's notes and nothing is saved.

The first link turns the extension on without asking. When the person has turned Saved off, or it can't be installed, the entry keeps a link to the address.

A page that was saved before gets no second item. Its item becomes unread, goes to the top and leaves the archive. Two addresses are one page when they differ only in the part after `#`, in `utm_…`, `fbclid` or `gclid`, in the final `/`, in the capitals of the host, or in `http` and `https`. A part after `#` that starts with `#/` or `#!` counts, since some sites use it for separate pages. After a read, the address the page gives for itself and the one it was redirected to count too, if they are on the same site and have the part that tells the page from the site's others, such as `spring-tides` or `v=dQw4`. So an article that names the site's front page, or that was redirected to a page for errors, stays apart from that page. So do two addresses when one has a number in its query that the other has nowhere, such as `?page=2`.

The desktop launcher runs no extensions, so its links are kept on the device, encrypted where notes are, and the main window files them after its next sync. The main window then says "Filed to Saved", with Undo.

The Undo beside "Filed to Saved" deletes the item and archives its note, or puts an item that was there before back as it was. The entry stays and links the address, under the person's own words if they changed the title there. When the line was changed so much that the link can't be replaced, nothing is undone and a message says "The entry was edited, so its link stays saved." The Undo under the entry's check mark does the same and also removes the entry.

### Reading the page

The app asks the server to read the page (`POST /web/read` with `as: "save"`, see [reading a web page](../external/web-read.md)). The server keeps nothing. The device that sent the link writes the note, whose properties say where the text is from (`source`, `clipped`, `untrusted: true`).

These addresses are never sent to the server. Their item says "Link only" and has no "Try again":

- an `http` address, or one with a user name or a password;
- a host on the local network: an IP address, a name without a dot, or one that ends in `.local`, `.internal`, `.lan`, `.home`, `.corp`, `.ts.net` or similar;
- an address with a parameter such as `token`, `key`, `code` or `X-Amz-Signature`;
- an address with a random value of 20 or more characters in its path or in a parameter, such as an id or a share link;
- an address with a part after `#` that starts with `#/` or `#!`.

The part after `#` is never sent, so the server would read another page for the last of these.

| What happens | The item |
|---|---|
| The page has text | The title, site, author, date, DOI and kind of the page, and the note |
| No text | The title, and "No text to keep" |
| 401, 402, or a redirect to a sign-in page | "Needs a sign-in" |
| 404 or 410 | "Page not found" |
| Any other refusal | "Couldn't be read" |
| The server can't be reached, or 30 pages were read in 10 minutes | "Not read yet". The device tries again after a later sync. |
| Notes are encrypted and the person hasn't allowed the reading | "Not read yet", with "Allow reading" |

"Try again" in Saved reads the page again. If the item can't be changed after the note is made, the next try uses the same note. The device tries again by itself when the server failed, and waits for "Try again" when the server refused the change.

### Permission to read, where notes are encrypted

The first link that waits brings a question under the box on Today: "The link isn't read yet. To save a page's text and picture, the server has to open the link. It sees the address, the text and the picture, and keeps none of them." Its buttons are "Allow" and "Not now". When the question about the AI waits too, it comes first, and this one after its answer. Neither answer counts for the other question, and links are read with AI off too.

- "Allow" reads every link that waits.
- "Not now" ends the question for this person on this device. The links keep waiting. "Allow reading" on an item asks again, in a dialog.
- Undo of a deleted item asks nothing. The item waits as before.
- The answer is kept on the device for the person and workspace, so another member who signs in there is asked too. An answer given before the question named the picture doesn't count. Once there is one, Settings has the switch "Server opens links you add". The same answer counts for [link cards on a canvas](../notes/canvas.md#reading-a-links-page), and a yes given there counts here. Where notes aren't encrypted links are read without a question, unless that switch is off.

### The picture

With the text, the server answers a small copy of the picture the page names. The device keeps it with the item, encrypted where Saved is. The app never loads a picture from the page's site, and pictures inside the text aren't kept.

### The title in the entry

The title in the entry changes only while the person has not edited that line.

### Recipes and places

Fixed rules move a new link on, from what the page says about itself (JSON-LD). No AI is used.

- A recipe goes to Recipes.
- A place, such as a café, a hotel or a museum, goes to Organisations and places. So does a Google Maps address that names a place.

The entry then says "Filed to Recipes" and links the record, and Saved has no item. Undo deletes the record. A recipe or a place that already has the same address is linked and not made again. When a place has the same name but another address or none, the page stays in Saved. When the other extension is off, the page stays in Saved. A page that was in Saved before also stays there.

### Photos, videos and files

A file in an entry stays in the daily note only, until the person chooses "Add to Saved" on it, or in the file viewer for a photo. "Upload files", beside "New saved item" at the top of the list, opens the app's file picker, which takes up to 10 files of 25 MB. One notice says how many were added and names each that wasn't, with the reason. It is red only when none was. Its Undo takes out the ones that were added. The item has the file's name as its title, and a note in "Saved" that shows the file. A photo has a small picture. The file itself stays a workspace file, so deleting the item doesn't delete it. Undo of "Add to Saved" refuses when the item got a tag or its details or note were edited since. A file added before gets no second item.

### Copies of one page

Two items of one page become one after a sync. This happens when the page was saved on two devices before either had synced, or when only a read showed that two addresses are one page: the address of one is then known for the other. Two pages that only share a third address stay apart. The older item stays, with the tags of both, and is unread unless both were read. It takes the other's picture when it has none. Links to the other item in notes and tasks go to the one that stays. The other note is archived, also when the person wrote in it. A notice says "Joined 2 copies of How tides work. The other note is in the archive." Its Undo parts them again. The items stay apart for now while one is still to be read, or while a note or task that links one of them has a change that isn't sent. A note that this device can't decrypt is left as it is, with its old link.

### The Saved tab

The tabs are All, Unread, Read, Archived and [Highlights](#the-highlights-tab). Unread has a count. The list can be searched by title, site, author, tag and the text of the page, sorted by "Recently saved" or by title, and filtered by kind and tag. A row's second line is the site, or what happened when the page has no text here, such as "Not read yet", or "Adding…" for a file. A row opens the note, or the item's own page when it has none. The row's menu has "Open page", "Mark as read", "Archive", "Edit", "Try again" or "Allow reading" for an item that can be read and has no note, and "Delete saved item". "New saved item" takes an address with tags.

### The Highlights tab

"Highlights" comes after the list's own tabs, also while nothing is saved. The app draws it (`clients/app/src/pdf/highlights_tab.tsx`), so the extension never sees a highlight. It lists every [highlight](../notes/files.md#highlights) of the workspace, also those of other members, under the name of its file:

- The file with the newest highlight comes first. Its highlights are in the order of their pages. Each has its text and its note, cut after four lines, and the page it was made on. The first 100 show, and more as the list scrolls.
- The search field and "Tag" are in one [row of filters](../tasks/task-filters.md#the-row). The search looks in the text, the note and the name of the file. "Tag" keeps highlights that have a tag, or whose file has it in Saved.
- A row opens the PDF at the highlight. Its menu has "Remove highlight", with Undo.
- A file that isn't in Saved has "Add to Saved" beside its name.
- A file that was deleted, or that this device can't decrypt, reads "File not available". Its highlights stay in the list and open nothing.
- With no highlights the tab says "No highlights". When they can't be read it says "Couldn't load highlights." with the reason and "Try again".

Highlights are kept by the Highlights extension, in its own collection, so turning Saved off keeps them.

### Offline

The device keeps the text of unread items in IndexedDB, so they open and are found with no network. It keeps the newest first, up to 50 MB for a workspace. The text of an item that was read stays while there is room. Sealed notes are sealed there too. The copy is updated after a sync, at most once a minute, and is deleted on sign-out.

### An item and its note

The two change together:

- A new title on one is written to the other.
- Archiving, unarchiving or deleting the item archives or restores the note, and so does Undo. Archiving or restoring the note does the same to the item.
- When a note is moved out of the folder, the item keeps only the link. The notice with Undo adds "Saved keeps only the link."

This holds for changes made in the app. A change by an MCP client changes one of them only.

A note in Saved has two buttons on its toolbar: "Mark as read", and "Cite" while Citations is on. Cite adds a web page to References with the title, author, year, site, DOI, address and today's date. A page that is there already is not added again. Where notes are encrypted, "Cite" shows only when Citations is encrypted too.

## Interactions with other systems

- **AI:** the AI that files an entry gets the person's words only, never the title or the address. An entry that is only links runs no AI.
- **Encryption:** where notes are encrypted, the items are encrypted too. The server reads a page only after the person allowed it ([above](#permission-to-read-where-notes-are-encrypted)).
- **Tasks:** where notes are encrypted, an entry with links can't become a task, since a task isn't sealed.
- **Browser extension:** "Save page", and "Send to Aquamarine" on a page or a link, keep an item with its note and a line in today's note. The server makes them, from the page as the member sees it. The item has no picture, and a recipe or a place stays in Saved ([capture from the browser](../browser-extension/capture-from-the-browser.md)).
- **Graph:** notes in Saved are in a note's graph only when they are linked to it.

## Edge cases

- A link sent offline before Saved was ever on stays a link to the address.
- The main window waits up to 10 minutes for an entry sent in the launcher to sync. After that it files the link, and the entry keeps the address.
- A browser can't encrypt Saved. Where notes are encrypted and Saved isn't yet, a link sent in a browser stays a link, and a message says to encrypt Saved in the desktop app. "New saved item" says the same and saves nothing.
- When a photo can't be made smaller on this device, or the page's picture can't be fetched, the item has no picture.
- When the server can't be reached to store the picture, the item is kept without one.
- Sending the same page twice in two entries makes one item. Undo on the first leaves the item to the second.
- A page's title in the entry can't format the note or end the link: its brackets and marks are escaped.

## Open questions and verification

- Kept tests: `clients/app/test/extensions/saved.test.tsx` runs the extension with the app's part against the test server: links, files, copies of one page, the picture, and the text kept for offline use. The contract case `web/read-picture` has the picture's limits and the refusal of a private address. `clients/app/test/saved.test.ts` has the addresses that are one page and those never sent. `clients/app/test/composer.test.tsx` has the pastes that become links.
- Not verified: a read of a real page through a real server.
