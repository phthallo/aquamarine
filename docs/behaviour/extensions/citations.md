# References (citations)

## Summary

References is a community extension (`community/citations`) with a "References" tab for the works the person cites. It looks a work up by DOI, ISBN or address. A note cites it with `~` or `cite:`. Its page lists the notes that cite it, and it exports BibTeX.

| | |
|---|---|
| Scopes | none |
| Collection | `refs` |
| MCP tools | `citations_add`, `citations_list`, `citations_get`, `citations_update` |
| Reference | prefix `~`, keyword `cite:`, shown as the work's label, such as "Watson and Crick 1953" |

The extension's id is `citations`, not `refs`. The app's reference picker uses `ref-*` classes, and an extension owns the classes named after its id.

## The simple case

The person opens References, presses "New reference", pastes `10.1038/171737a0` and presses "Look up". The form opens filled in:

- Type: Journal article
- Title: Molecular Structure of Nucleic Acids…
- Authors: Watson, J. D. and Crick, F. H. C., one per line
- Year: 1953
- Journal: Nature
- Volume 171, Issue 4356, Pages 737-738

They press Save. The reference's page shows these facts, its cite key `watson1953molecular` and the work cited in APA style. In a note they type `cite:wat` and pick it. The note shows a link reading "Watson and Crick 1953".

## The interaction, event by event

### Looking up

The one field takes a DOI, an ISBN or an address. Each read goes through the server's `web.read` and is untrusted: it only fills a form the person checks and saves.

- **A DOI:** any text holding `10.<digits>/<suffix>`, including a doi.org address. It is read from Crossref (`https://api.crossref.org/works/<doi>`, as JSON). The read fills type, title, authors as "Family, Given", year, journal or book, publisher, volume, issue, pages, ISBN and address.
- **An ISBN:** 10 or 13 digits, with dashes or spaces allowed. It is read from Open Library (`/api/books?bibkeys=ISBN:<isbn>&jscmd=data`, as JSON). The read fills the title with any subtitle, authors turned to "Family, Given", year and publisher.
- **An address** starting with `http://` or `https://`: its page's metadata and JSON-LD are read. The reads fill title, authors, year, site and canonical address, with today as Accessed. Authors come from the JSON-LD when it names any: one it calls a `Person` is turned to "Family, Given", and any other, such as an organisation, stays as written. Without JSON-LD authors, the one in the page's metadata is used as written.

Every value read is cut to the schema's length. Control and invisible characters are removed, and so is markup. A failed read shows its sentence under the field, such as "This page could not be read." Text that is none of the three shows "Enter a DOI, an ISBN or an address starting with https://." and reads nothing. "Enter by hand" opens the empty form.

### Labels and keys

Every save sets the label from the authors' family names and the year:

- one author: "Watson 1953";
- two: "Watson and Crick 1953";
- three or more: "Wilkins et al. 1953".

With no authors, the label is the title, cut to 60 characters. An empty cite key is made from:

- the first author's family name, in lowercase ASCII;
- the year;
- the first title word that is not "a", "the", "of" or the like.

A key another reference has gets b, c and so on added. A key typed by hand that another reference has is refused under the field with "Another reference has this key." A reference added over MCP without a label or key gets both on the next visit to the tab.

### BibTeX

"Export BibTeX" shows every reference, sorted by key, in one read-only text field to select and copy. "BibTeX" in a reference's "⋯" menu shows its own entry. The entry types are:

| Type | BibTeX entry | Field for the journal or book |
|---|---|---|
| Journal article | `@article` | `journal` |
| Book | `@book` | |
| Book chapter | `@incollection` | `booktitle` |
| Web page | `@misc` | `howpublished` |
| Other | `@misc` | |

Other formatting:

- The title is wrapped in braces, so its capitals survive.
- Page ranges use `--`.
- `& % $ # _` are escaped, and braces and backslashes are dropped.
- Empty fields are left out.

### The reference's page

"APA citation" shows the work in APA style, with Copy, which takes the same words without the italics:

- An author's given names become initials, and a name saved without a comma stays whole. Two or more authors are joined with "&" before the last. With more than 20, the first 19 and the last show, with "…" between them.
- With no author the title comes first. With no year it reads "(n.d.)".
- The journal and its volume are in italics for an article, the book for a chapter, and the title for everything else.
- It ends with the DOI as a doi.org address, or else the address.

"Notes" and "Cited in", the notes that cite it, follow when there are any. The facts are on the right, or below when the view is 760px wide or less. With more than six authors, the facts show the first six and how many more there are.

### The list and deleting

Each row shows the title with the journal, book or site under it, and the label on the right, or the year when the work has no author. The search box, "Search references", shows from the first reference, and the list follows as you type. It matches what the reference page shows, with or without accents. Sorts (Author, Newest, Recently added) and a Type filter show from ten references, or while one of them is in use. A search or filter that matches nothing leaves "Nothing matches “<search>”", or "Nothing matches these filters" with "Clear filters". "Delete reference" deletes at once and shows "Deleted <label>" with Undo, which brings it back with its id, so the notes citing it link again.

## Design choice: adding a reference

There was no reference screen. Three options were drawn in [the study pack options](../../design/study-pack/index.html) ([PNG](../../design/study-pack/options.png)):

- A: one field for a DOI, ISBN or address, then the filled form (Zotero's "Add Item by Identifier");
- B: the full form with the type first (Mendeley);
- C: paste BibTeX.

The pick is A:

- Most works have an identifier, so one field and Enter does the typing.
- The filled form shows what was found before anything is saved.
- "Enter by hand" covers the rest.

B makes the person type what the identifier already knows. C needs a BibTeX entry, which a reader usually doesn't have.

## Interactions with other systems

- **Encryption:** References has no scopes, so `web.read` works where notes are end-to-end encrypted. Only the identifier or address leaves the device. An encrypted `refs` collection is sealed on the device.
- **AI and MCP:**
  - `citations_add` takes the same fields.
  - Capture sends works to cite there.
  - With Use AI off, everything works.
- **Highlights:** PDF highlights stay in the Highlights extension; References does not read them.

## Edge cases

- `web.read` allows 30 reads every 10 minutes, and an address takes two. A lookup past that shows the server's sentence.
- A DOI unknown to Crossref, or a book unknown to Open Library, can still be entered by hand.
- Crossref lists at most 50 authors here, and the rest are dropped.

## Open questions and verification

- Kept tests: `clients/app/test/extensions/citations.test.ts`. It covers:
  - lookups by DOI, ISBN and address from trimmed real answers, including dropped hidden characters;
  - failed lookups;
  - labels, keys and the `~`/`cite:` claim;
  - BibTeX;
  - the APA citation and what Copy takes;
  - Undo.
- Contract case `extensions/study-pack` registers the manifest, refuses a bad ISBN, and calls `citations_add`.
- Not verified here: the live Crossref and Open Library answers. The test answers are trimmed copies of their documented shapes.
