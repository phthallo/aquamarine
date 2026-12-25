// An entry in the phone's capture box. `notes`: the notes it goes in, as
// messages name them.
export interface BoxEntry { id: string; notes: string }

// How many of `entries` couldn't be added, per workspace, and that as text.
export function notAdded(entries: BoxEntry[]) {
  const counts = new Map<string, number>();
  for (const { notes } of entries) counts.set(notes, (counts.get(notes) ?? 0) + 1);
  return [...counts].map(([notes, n]) => ({ n, text: `${n === 1 ? "1 entry" : `${n} entries`} from the phone's box couldn't be added to ${notes}` }));
}
