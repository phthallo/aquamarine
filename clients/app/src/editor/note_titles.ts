import { typoName } from "../fuzzy";
import { canLink } from "../wikilink_rename";
import { noteTitle } from "../format";

export const TITLE_LIMIT = 8;

// The text typed after an open `[[` before the cursor, or null when the
// cursor is not inside one.
export function typedWikilink(before: string): { query: string; length: number } | null {
  const m = before.match(/\[\[([^[\]|#\n]{0,80})$/);
  return m ? { query: m[1], length: m[0].length } : null;
}

// Titles that match `query`, best first, as stored or as shown (a daily
// note's date in the date format): the title starts with it, then a
// word in the title does, then the title holds it, then it is the title with
// one typo. Titles a [[link]] cannot hold are left out. Ties keep the order
// given (most recent first). At most `limit` of them.
export function matchTitles<T extends { title: string | null }>(items: T[], query: string, limit = TITLE_LIMIT): T[] {
  const q = query.trim().toLowerCase();
  const ranked: { item: T; rank: number }[] = [];
  let best = 0;
  for (const item of items) {
    const title = item.title?.trim();
    if (!title || !canLink(title)) continue;
    const rankOf = (t: string) => (!q || t.startsWith(q) ? 4 : t.includes(` ${q}`) ? 3 : t.includes(q) ? 2 : typoName(q, t) ? 1 : 0);
    const shown = noteTitle({ title });
    const rank = Math.max(rankOf(title.toLowerCase()), shown === title ? 0 : rankOf(shown.toLowerCase()));
    if (!rank) continue;
    ranked.push({ item, rank });
    // Enough titles that start with the query: the rest cannot rank higher.
    if (rank === 4 && ++best >= limit) break;
  }
  return ranked.sort((a, b) => b.rank - a.rank).slice(0, limit).map((r) => r.item);
}
