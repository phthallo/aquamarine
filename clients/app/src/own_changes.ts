// The words of a change of a collection made without an extension: what it
// would do, what it did, and what goes out of sight with it. The server gives
// its parts with the names that the fields have now (ai/own_collections.rs).
import type { AiAction, OwnPart } from "./types";
import { quoted } from "./screens/own_words";

// A name in a line of the app's own words, kept apart from them where it is
// written from right to left.
const named = (name: string | null | undefined) => (name ? `\u2068${quoted(name)}\u2069` : "a field");
const records = (n = 0) => `${n} ${n === 1 ? "record" : "records"}`;

export function partText({ op, name, to, count }: OwnPart, done: boolean): string {
  const says = (would: string, did: string, rest = "") => `${done ? did : would} ${named(name)}${rest}`;
  switch (op) {
    case "remove": return says(name ? "Delete the field" : "Delete", name ? "Deleted the field" : "Deleted");
    case "type": return says("Change", "Changed", ` to ${to}`);
    case "rename": return says("Rename", "Renamed", ` to ${named(to)}`);
    case "due": return says("Mark", "Marked", " as due");
    case "not_due": return says("Mark", "Marked", " as not due");
    case "move": return says("Move", "Moved");
    case "add": return done ? says("", "Added") : says("Add the field", "");
    default: return `${done ? "Added" : "Add"} ${records(count)}`;
  }
}

// A waiting change of fields or records, which has its own words here.
export const ownAsk = (action: AiAction) => (action.status === "proposed" && action.tool === "collections_change" && action.collection?.parts.length ? action.collection : undefined);

// The question of one waiting change: "Delete the field “Back by”", or how
// many changes it makes. The collection's name stands under it.
export function ownTitle(action: AiAction): string | undefined {
  const parts = ownAsk(action)?.parts;
  return parts && (parts.length > 1 ? `Make ${parts.length} changes` : partText(parts[0]!, false));
}

// What a field of each type holds, for one and for several.
const HOLDS: Record<string, [string, string]> = { date: ["date", "dates"], number: ["number", "numbers"], person: ["name", "names"] };

// "2 dates will be deleted after 30 days". Null where nothing goes.
export function lossText({ op, type }: OwnPart, values: number | null): string | null {
  if (values === 0) return null;
  if (values === null) return `Encrypted, so it isn't known how many values ${op === "type" ? "don't fit" : "will be deleted"}`;
  const [one, many] = HOLDS[type ?? ""] ?? ["value", "values"];
  if (op === "type") return values === 1 ? `1 ${one} doesn't fit` : `${values} ${many} don't fit`;
  return `${values} ${values === 1 ? one : many} will be deleted after 30 days`;
}

// "“Dune”, “Emma” and 4 more", of the records that lose a value.
export function lossTitles(titles: string[], values: number): string {
  const names = titles.map((title) => named(title || "Untitled"));
  const more = values - names.length;
  if (more > 0) names.push(`${more} more`);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join("");
}

// What an agent did to the fields, as the notice on the collection says it.
export function didText(parts: OwnPart[]): string {
  const text = parts.length === 1 ? partText(parts[0]!, true) : `Made ${parts.length} changes`;
  return text.charAt(0).toLowerCase() + text.slice(1);
}
