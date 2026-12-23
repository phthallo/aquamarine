# Saved

## Summary

Saved is a community extension (`community/saved`) with one tab. It lists the web pages the person sent as links from a capture box. The app reads each page and keeps its text as a note in the folder "Saved". An item has the page's title, site and author, and is unread or read, and archived or not.

| | |
|---|---|
| Scopes | none |
| Collections | `items` |
| MCP tools | `saved_list`, `saved_get` |
| Code in the app | `clients/app/src/saved.ts`, `saved_address.ts`, `saved_consent.ts`, `saved_folder.ts`, `saved_rules.ts` |

## The simple case

The person copies a page's address, pastes it into the box on Today and types "for the boat trip". The address shows as a link in the row above the text. They press Enter. The entry in the daily note is a line with the link, then the words, and says "Filed to Saved", with Undo. A moment later the link's words change from the address to the page's title. The Saved tab lists the page as unread. A press on it opens the note with its text.

## The interaction, event by event

### In the box

A paste becomes a link when the whole paste is one `http` or `https` address and the caret's line has no words. An address that is typed, or pasted inside a sentence, stays text. The link shows the site and the path under it, or "Saved 12 Dec" when the page was saved before. Its button removes it, with Undo. The box on Today, the docked box, the launcher, the phone's box and another day's box all take links. A box that asks the AI keeps the address as text.

### Sending

The entry has one line for each link, before the words. On Task, the links go in the task's notes and nothing is saved.

The first link turns the extension on without asking. When the person has turned Saved off, or it can't be installed, the entry keeps a link to the address.

A page that was saved before gets no second item. Its item becomes unread, goes to the top and leaves the archive. Two addresses are one page when they differ only in the part after `#`, in `utm_…`, `fbclid` or `gclid`, in the final `/`, in the capitals of the host, or in `http` and `https`. A part after `#` that starts with `#/` or `#!` counts, since some sites use it for separate pages. After a read, the address the page gives for itself counts too, if it is on the same site.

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

The first link that waits brings a question under the box on Today: "The link isn't read yet. To save a page's text, the server has to open the link. It sees the address and the text, and keeps neither." Its buttons are "Allow" and "Not now". When the question about the AI waits too, it comes first, and this one after its answer. Neither answer counts for the other question, and links are read with AI off too.

- "Allow" reads every link that waits.
- "Not now" ends the question on this device. The links keep waiting. "Allow reading" on an item asks again, in a dialog.
- Undo of a deleted item asks nothing. The item waits as before.
- The answer is kept on the device for the account. Once there is one, Settings has the switch "Server opens links you save".

The title in the entry changes only while the person has not edited that line.

### Recipes and places

Fixed rules move a new link on, from what the page says about itself (JSON-LD). No AI is used.

- A recipe goes to Recipes.
- A place, such as a café, a hotel or a museum, goes to Organisations and places. So does a Google Maps address that names a place.

The entry then says "Filed to Recipes" and links the record, and Saved has no item. Undo deletes the record. A recipe or a place that already has the same address is linked and not made again. When a place has the same name but another address or none, the page stays in Saved. When the other extension is off, the page stays in Saved. A page that was in Saved before also stays there.

### The Saved tab

The tabs are All, Unread, Read and Archived. Unread has a count. The list can be searched, sorted by "Recently saved" or by title, and filtered by kind and tag. A row's second line is the site, or what happened when the page has no text here, such as "Not read yet". A row opens the note, or the item's own page when it has none. The row's menu has "Open page", "Mark as read", "Archive", "Edit", "Try again" or "Allow reading" for an item that can be read and has no note, and "Delete saved page". "New saved page" takes an address and tags.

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
- **Browser extension:** "Send to Aquamarine" makes a task, and "Clip page" makes a note in the folder with no item in the tab ([capture from the browser](../browser-extension/capture-from-the-browser.md)).
- **Graph:** notes in Saved are in a note's graph only when they are linked to it.

## Edge cases

- A link sent offline before Saved was ever on stays a link to the address.
- The main window waits up to 10 minutes for an entry sent in the launcher to sync. After that it files the link, and the entry keeps the address.
- A browser can't encrypt Saved. Where notes are encrypted and Saved isn't yet, a link sent in a browser stays a link, and a message says to encrypt Saved in the desktop app. "New saved page" says the same and saves nothing.
- Two addresses that the page itself shows to be one are merged only when one of them is sent after the other was read.
- Two devices that each save one page before either has synced make two items.
- Sending the same page twice in two entries makes one item. Undo on the first leaves the item to the second.
- A page's title in the entry can't format the note or end the link: its brackets and marks are escaped.

## Open questions and verification

- Kept tests: `clients/app/test/extensions/saved.test.tsx` runs the extension with the app's part against the test server. `clients/app/test/saved.test.ts` has the addresses that are one page and those never sent. `clients/app/test/composer.test.tsx` has the pastes that become links.
- Not verified: a read of a real page through a real server.
