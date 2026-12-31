// The records that a merge hides, each with the one it was merged into, so
// that a link to either is one to the record that is kept (merges.ts loads
// them). Ids are random, so what is known of another workspace does no harm.
let pairs: [from: string, into: string][] = [];
let into = new Map(pairs);

export const mergedPairs = () => pairs;
export const isHidden = (id: string) => into.has(id);

// `text`: what `loadMerges` stored on this device.
export function takeMerges(text: string | null) {
  try { pairs = JSON.parse(text || "[]"); } catch { pairs = []; }
  into = new Map(pairs);
}

// An id, or a link or address that ends in one, as that of the kept record.
export function kept(link: string): string {
  let id = link.slice(-36);
  for (let n = 0; into.has(id) && n < into.size; n++) id = into.get(id)!;
  return link.slice(0, -36) + id;
}

// For Undo of a delete (deleted_merges.ts). How many records were merged into
// each one that this device deleted, and the reads of each record that links a
// hidden one: what the reader got, with the fields that are stored otherwise.
// A last read without such a link is null.
export const mergedGone = new Map<string, number>();
export const hiddenLinks = new Map<string, ({ read: Record<string, unknown>; stored: Record<string, unknown> } | null)[]>();
