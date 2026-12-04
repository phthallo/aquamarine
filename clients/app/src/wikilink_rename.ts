import { noteWikilinks, stripEdges } from "./markdown";

// Rewrites [[wikilinks]] when a note is renamed, finding them as
// aquamarine-core's markdown::parse does (see noteWikilinks).

// Whether `title` can be written inside [[...]]: `]`, `|` and `#` end a
// wikilink title.
export function canLink(title: string) {
  const t = stripEdges(title);
  return t !== "" && !/[\]|#]/.test(t);
}

// The source with the wikilinks to `oldTitle` pointing at `newTitle`,
// keeping their heading, alias and embed mark. Titles match without regard
// to case. Null when nothing links to `oldTitle`. Throws when `newTitle`
// cannot be linked (see canLink).
export function renameLinks(source: string, oldTitle: string, newTitle: string): string | null {
  if (!canLink(newTitle)) throw new RangeError("A title linked to with [[...]] cannot be blank or contain ], | or #");
  const next = stripEdges(newTitle);
  const old = stripEdges(oldTitle).toLowerCase();
  const hits = noteWikilinks(source).filter((l) => l.title.toLowerCase() === old);
  if (!hits.length) return null;
  let out = "";
  let at = 0;
  for (const { titleFrom, titleTo } of hits) {
    out += source.slice(at, titleFrom) + next;
    at = titleTo;
  }
  return out + source.slice(at);
}
