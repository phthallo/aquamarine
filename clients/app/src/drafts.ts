// Draft notes (plan U5) from a local model's run on this device. Where
// notes are end-to-end encrypted, this device writes the new note itself,
// sealed and marked as a draft, so its text never reaches the server
// unsealed (screens/run_drafts.tsx shows drafts). Loaded with a device run.
import type { Api } from "./api";
import type { Store } from "./store";
import type { DeviceToolCall, DeviceToolResult } from "./types";
import { notesSealed } from "./suggest_setting";

// More than this in one run is the model looping; the rest go to the
// server, which proposes them.
const DRAFTS_PER_RUN = 5;

const text = (value: unknown) => (typeof value === "string" ? value : "");

// `store.api` for a run this device drives, answering a new note itself
// where notes are sealed. Every other call, and every call where notes are
// plain, goes to the server as before.
export async function draftingApi(store: Store, runId: string): Promise<Api> {
  const api = store.api;
  if (!(await notesSealed(store))) return api;
  let made = 0;
  const own =async (call: DeviceToolCall): Promise<DeviceToolResult | null> => {
    const args = (call.arguments ?? {}) as Record<string, unknown>;
    if (call.name !== "notes_create" || args.kind === "folder" || args.kind === "section") return null;
    if (made >= DRAFTS_PER_RUN) return null;
    made++;
    const title = text(args.title).trim() || "Untitled";
    const parent = text(args.parent_id);
    const page = store.createPage(title, text(args.body), parent && store.pages.has(parent) ? parent : null, "page", undefined, true);
    await store.flush();
    const id = store.serverId(page.id);
    store.ai.addDeviceDraft(runId, id);
    return { id: call.id, content: `Saved as a draft note "${title}" (id ${id}). The user sees it as a draft they keep or discard. Don't make it again.`, is_error: false };
  };
  const deviceToolCalls = async (run: string, calls: DeviceToolCall[]) => {
    const here: DeviceToolResult[] = [];
    const away: DeviceToolCall[] = [];
    for (const call of calls) {
      const answer = run === runId ? await own(call) : null;
      if (answer) here.push(answer);
      else away.push(call);
    }
    // The server takes 1 or more; with none it learns of a stop at the next turn.
    const { results } = away.length ? await api.deviceToolCalls(run, away) : { results: [] };
    return { results: [...results, ...here] };
  };
  // Everything else runs on the real `api`, so state it keeps stays in one place.
  return new Proxy(api, {
    get: (target, key) => {
      if (key === "deviceToolCalls") return deviceToolCalls;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}
