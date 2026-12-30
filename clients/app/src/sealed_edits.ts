// What a change that this app proposed for an end-to-end encrypted note
// (routes/ai/sealed_changes.rs) leaves the note's text as, by the rules that
// the server applies to a plain one. Loaded with the first such change.
import { ApiError } from "./api";
import type { AiAction } from "./types";
import { wasmRuns } from "./wasm_runs";

const text = (action: AiAction, key: string) => { const value = action.arguments[key]; return typeof value === "string" ? value : ""; };

export async function edited(action: AiAction, body: string): Promise<string> {
  const { browser_task_place } = await wasmRuns();
  const placed = browser_task_place(body, text(action, "title"), JSON.stringify(action.arguments.cards ?? []));
  if (!placed) throw new ApiError(422, "Not added: the canvas could not be read.", { final: true });
  return placed;
}
