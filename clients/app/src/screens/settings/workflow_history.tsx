// A workflow's earlier settings, export and import (plan W8). Loaded only
// when History, Export or Import is chosen. History follows the
// note history dialog: versions on the left, the chosen one shown against
// the workflow as it is now. Restoring saves the version's settings, which
// keeps the replaced ones as a version in turn, with Undo.
import { createResource, createSignal, For, Show } from "solid-js";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { FormActions } from "~/ui/form-actions";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { ApiError } from "../../api";
import type { Store } from "../../store";
import type { Workflow, WorkflowAttrs } from "../../types";
import { diffText } from "../../text_diff";
import { fmtDay, fmtTime, noteTitle } from "../../format";
import { dayOf } from "../../zone";
import { attempt, EditedSince, errorText, notice, Partly, Refused, runAll, undoNote } from "../../notify";
import { saveFile } from "../../platform";
import { confirm } from "../confirm";
import { blocksHint, type Names } from "./workflow_blocks";
import { changedKeys, exportFile, importFile, LABELS, settingsOf, settingsText, type WorkflowVersion } from "../../workflow_export";
import "../../styles/later/note_editor.css";

function names(store: Store): Names {
  return {
    project: (id) => store.projects.get(id)?.name,
    note: (id) => { const p = store.pages.get(id); return p && noteTitle(p); },
    member: (id) => store.memberName(id)
  };
}

function when(store: Store, iso: string) {
  const tz = store.pref("timezone") || undefined;
  const day = fmtDay(dayOf(new Date(iso), tz), dayOf(new Date(), tz));
  return `${day[0].toUpperCase()}${day.slice(1)} ${fmtTime(iso, store.timeFormat, tz)}`;
}

const fileName = (name: string) => `${name.replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || "workflow"}.workflow.json`;

export async function exportWorkflow(workflow: Workflow) {
  const bytes = new TextEncoder().encode(exportFile([workflow]));
  try { await saveFile(fileName(workflow.name), bytes, "application/json"); } catch (e) { notice({ kind: "failed", text: errorText(e) }); }
}

export function openWorkflowHistory(store: Store, workflow: Workflow, saved: (w: Workflow) => void) {
  return openDialog<void>((close) => {
    const [versions] = createResource(() => store.api.workflowVersions(workflow.id));
    const [picked, setPicked] = createSignal<string | null>(null);
    const chosen = () => versions()?.find((v) => v.id === picked()) ?? versions()?.[0] ?? null;
    // The settings on screen, which a version is compared with.
    const [now, setNow] = createSignal(settingsOf(workflow));
    const phrase = (s: Record<string, unknown>) => blocksHint({ starts: (s.starts ?? []) as Workflow["starts"], conditions: (s.conditions ?? null) as Workflow["conditions"] }, names(store), store.timeFormat).join(", ");
    const parts = () => {
      const v = chosen();
      return v ? diffText(settingsText(now(), phrase), settingsText(v.settings, phrase)) : [];
    };
    // Starts and conditions read as one "When" line in the diff, so they are named so here.
    const changed = (v: WorkflowVersion) => [...new Set(changedKeys(now(), v.settings).map((k) => (k === "starts" || k === "conditions" ? "when" : (LABELS[k] ?? k).toLowerCase())))];
    const stored = async () => {
      const current = (await store.api.workflows()).find((w) => w.id === workflow.id);
      if (!current) throw new Refused("This workflow was deleted.");
      return current;
    };
    const [restoring, setRestoring] = createSignal(false);
    const restore = async (v: WorkflowVersion) => {
      // "Try again" in the notice can be pressed while the button's own runs.
      if (restoring()) return;
      setRestoring(true);
      try {
        const current = await stored(), before = settingsOf(current);
        if (changedKeys(before, now()).length) {
          setNow(before);
          saved(current);
          throw new ApiError(409, "Not restored: this workflow changed on another device. Check the comparison, then restore again.");
        }
        let last = before;
        const put = async (settings: Record<string, unknown>) => {
          const answer = await store.api.updateWorkflow(workflow.id, settings as Partial<WorkflowAttrs>);
          last = settingsOf(answer);
          saved(answer);
        };
        await put(v.settings);
        close();
        const back = (verb: "undo" | "redo", settings: Record<string, unknown>) => async () => {
          if (changedKeys(settingsOf(await stored()), last).length) {
            const refusal = new EditedSince(verb);
            if (verb === "undo") refusal.message += " The settings from before the restore are in History.";
            throw refusal;
          }
          await put(settings);
        };
        undoNote("Restored an earlier version", back("undo", before), back("redo", v.settings));
      } finally {
        setRestoring(false);
      }
    };
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent class="note-history max-w-[min(860px,calc(100vw-32px))]">
          <DialogTitle>History of {workflow.name}</DialogTitle>
          <Show when={!versions.error} fallback={<p class="error">{errorText(versions.error)}</p>}>
            <Show when={versions()}>{(list) => <Show when={list().length !== 0} fallback={
              <>
                <EmptyState size="line" title="No earlier versions yet" />
                <div class="form-actions"><Button variant="outline" onClick={() => close()}>Close</Button></div>
              </>
            }>
              <div class="note-history-panes">
                <ul class="note-history-list" aria-label="Versions">
                  <For each={list()}>{(v) => (
                    <li>
                      <button type="button" aria-current={chosen()?.id === v.id ? "true" : undefined} onClick={() => setPicked(v.id)}>{when(store, v.replaced_at)}</button>
                    </li>
                  )}</For>
                </ul>
                <div class="note-history-preview">
                  <Show when={chosen()}>{(v) => (
                    <>
                      <p class="hint">{changed(v()).length ? `Differs from now in ${changed(v()).join(", ")}` : "The same as now"}</p>
                      <div class="note-history-diff ai-diff">
                        <For each={parts()}>{(p) => p.op === "eq" ? p.text : p.op === "del" ? <del>{p.text}</del> : <ins>{p.text}</ins>}</For>
                      </div>
                    </>
                  )}</Show>
                </div>
              </div>
              <FormActions submit="Restore this version" disabled={restoring() || !chosen() || !changed(chosen()!).length} onSubmit={() => { const v = chosen()!; void attempt(() => restore(v)); }} cancel="Close" onCancel={() => close()} />
            </Show>}</Show>
          </Show>
        </DialogContent>
      </Dialog>
    );
  });
}

// Picks a workflow file and adds its workflows, paused and asking first,
// with Undo. Each workflow the server refuses is named with its reason.
// `reload` reads the list again after an add and after its undo.
export async function importWorkflows(store: Store, reload: () => unknown) {
  const file = await pick();
  if (!file) return;
  let attrs: ReturnType<typeof importFile>;
  try { attrs = importFile(await file.text()); } catch (e) { return notice({ kind: "failed", text: errorText(e) }); }
  const list = attrs.map((a) => a.name).join(", ");
  if (!(await confirm(attrs.length === 1 ? `Add ${attrs[0].name}?` : `Add ${attrs.length} workflows?`, {
    body: `${attrs.length === 1 ? "It is added paused" : `${list}. They are added paused`} and asks before saving changes. Turn ${attrs.length === 1 ? "it" : "each"} on once you've read ${attrs.length === 1 ? "it" : "them"}.`,
    action: "Add"
  }))) return;
  const made: Workflow[] = [];
  const refused: string[] = [];
  for (const a of attrs) {
    try { made.push(await store.api.createWorkflow(a)); } catch (e) { refused.push(`${a.name}: ${errorText(e)}`); }
  }
  if (made.length) {
    void reload();
    const added = (list: Workflow[]) => (list.length === 1 ? `Added ${list[0].name}` : `Added ${list.length} workflows`);
    undoNote(added(made), async () => {
      const current = new Map((await store.api.workflows()).map((w) => [w.id, settingsOf(w)]));
      const deleted = await runAll(made, async (w) => {
        const now = current.get(w.id);
        if (now && changedKeys(now, settingsOf(w)).length) throw new EditedSince("undo");
        await store.api.deleteWorkflow(w.id);
      });
      await reload();
      return new Partly(made.length - deleted.length, added(deleted), "workflow");
    });
  }
  if (refused.length) notice({ kind: "failed", text: `Not added: ${refused.join("; ")}` });
}

function pick(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null), { once: true });
    input.addEventListener("cancel", () => resolve(null), { once: true });
    input.click();
  });
}
