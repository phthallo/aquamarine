// An agent asked about a selection in an end-to-end encrypted note
// (agent_tasks.ts `askInPlace`). The server starts the agent's run and says
// what it is told (routes/ai/device_asks.rs). This app reads the lines from
// its own copy of the note, asks the member's model, and sends each change
// sealed, to wait in the note's margin. The rules are the server's own,
// built as WebAssembly.
import { quotedLine } from "./ai_session";
import { ApiError } from "./api";
import { driveDeviceRun } from "./device_loop";
import { nowLine } from "./device_time";
import type { Store } from "./store";
import type { AiRun, DeviceLoopOffer, DeviceToolCall } from "./types";
import { wasmRuns } from "./wasm_runs";

export interface AskedNote { id: string; title: string; body: string }

const quoted = (text: string) => { const line = text.trim().split("\n")[0]!; return `“${line.length > 80 ? `${line.slice(0, 77)}...` : line}”`; };

// Runs the ask to its end, and answers its run.
export async function askOnDevice(store: Store, agentId: string, note: AskedNote, range: { from: number; to: number }, ask: string): Promise<AiRun> {
  const problem = await store.writeBlocked("pages");
  if (problem) throw new ApiError(403, problem);
  // This workspace's, also once another one is open.
  const { api, timezone } = store;
  const sealing = api.sealing!;
  const { ask_selection, ask_prompt, ask_changed } = await wasmRuns();
  const lines = said(() => ask_selection(note.body, range.from, range.to));
  const memory = await store.sealedMemory().catch(() => undefined);
  const offer = await api.post<DeviceLoopOffer>(`/agents/${agentId}/asks/device`, { page_id: note.id, block_from: range.from, block_to: range.to });
  const text = offer.instructions + ask_prompt(note.title, note.id, ask, lines) + (memory ? `\n\n<memory>\n${memory.trimEnd()}\n</memory>` : "") + nowLine(timezone);

  // Sends the change, or says why it can't be made.
  const propose = async ({ name, arguments: sent }: DeviceToolCall) => {
    const args = (sent && typeof sent === "object" ? sent : {}) as Record<string, unknown>;
    const arg = (key: string) => (typeof args[key] === "string" ? args[key] : "");
    if (arg("id") !== note.id) throw new ApiError(422, "Change only the note that was asked about.");
    const key = name === "notes_insert_after" ? "after" : "line";
    said(() => ask_changed(note.body, lines, name, arg(key), arg("text")));
    const says = {
      arguments: { [key]: arg(key), text: arg("text"), ...(arg("reason") && { reason: arg("reason") }), ...(arg("link") && { link: arg("link") }) },
      summary: `${key === "after" ? "Add to" : "Edit"} ${quoted(note.title || "Untitled")}: ${quotedLine(arg("text").trim().split("\n")[0]!)}`
    };
    const send = async () => {
      const id = crypto.randomUUID();
      const { ciphertext, key_version } = await sealing.wrapped(id, says);
      await api.post(`/ai/runs/${offer.run_id}/asked_changes`, { tool: name, sealed: { id, ciphertext, key_version } });
    };
    await send().catch(async (e) => {
      if (!(e instanceof ApiError && e.status === 409) || e.data?.code === "ended") throw e;
      // The notes moved to a new key since.
      await sealing.reload();
      await send();
    });
    return "The change waits for the person. Nothing has changed yet. Don't make it again.";
  };
  await driveDeviceRun(api, offer, text, async (calls) => {
    const results = [];
    for (const call of calls) {
      try {
        results.push({ id: call.id, content: await propose(call), is_error: false });
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 422)) throw e;
        results.push({ id: call.id, content: e.message, is_error: true });
      }
    }
    return results;
  });
  return api.aiRunStatus(offer.run_id);
}

// The rule's own words say why not.
function said(rule: () => string): string {
  try {
    return rule();
  } catch (e) {
    throw new ApiError(422, (e as Error).message);
  }
}
