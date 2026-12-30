// Refused changes to end-to-end encrypted notes. Their words never reach the
// server, so this device keeps them sealed with the note's other decisions, or
// apart for a note that isn't there, and holds each new change against them.
import type { AiAction, SuggestionDecision } from "./types";
import type { Store } from "./store";
import { decisionsRead, elsewhereRead, readAgain, recordDecision } from "./suggest_decisions";
import { isRefused } from "./suggest_subject";
import { correction_asked } from "./wasm/aquamarine_wasm.js";
import { wasmReady } from "./wasm";

const SAID = ["title", "body", "text", "heading", "section", "entries"];

type Change = Pick<AiAction, "tool" | "arguments" | "summary">;

function told(action: Change) {
  const { tool, arguments: args } = action;
  const text = (key: string) => (typeof args[key] === "string" ? (args[key] as string).trim() : "");
  const creates = tool === "notes_create";
  const title = text("title");
  const record = text("id") ? `aquamarine/note-${text("id")}` : text("date") ? `aquamarine/daily-${text("date")}` : null;
  return {
    page: text("id") || null,
    kind: creates ? "note" as const : "change" as const,
    data: {
      key: creates ? `${tool}|${title.toLowerCase()}` : `${tool}|${record}`, text: action.summary,
      about: creates ? { names: [title] } : { record },
      fields: Object.fromEntries(SAID.filter((key) => args[key] != null).map((key) => [key, args[key]])), of: "note"
    }
  };
}

// The note of a change that names a day.
const pageOf = (store: Store, action: Change, page: string | null) =>
  page ?? (typeof action.arguments.date === "string" ? store.pageByTitle(action.arguments.date)?.id ?? null : null);

export async function keepRefused(store: Store, action: AiAction) {
  const { page, kind, data } = told(action);
  // One that was decided on another device has lost what it said.
  if (!Object.keys(data.fields).length) return;
  const at = pageOf(store, action, page);
  if (at) return void recordDecision(store, at, kind, "dismissed", data);
  await store.api.createSuggestionDecision(null, { id: crypto.randomUUID(), kind, decision: "dismissed", data });
  readAgain();
}

// Whether the member refused `action` before, and `prompt`, what they typed for
// it, doesn't ask for it now.
export async function wasRefused(store: Store, action: Change, prompt: string): Promise<boolean> {
  const { page, kind, data } = told(action);
  const at = pageOf(store, action, page);
  const [rows, elsewhere] = await Promise.all([at ? decisionsRead(store, at) : ([] as SuggestionDecision[]), elsewhereRead(store), wasmReady]);
  const proposed = { kind, ...data };
  return isRefused(rows, elsewhere, proposed) && !(prompt && correction_asked(prompt, JSON.stringify(proposed)));
}
