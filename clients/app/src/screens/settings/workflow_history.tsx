// A workflow's earlier settings, export and import (plan W8). Loaded only
// when a workflow's pane opens or Import is pressed. History follows the
// note history dialog: versions on the left, the chosen one shown against
// the workflow as it is now. Restoring saves the version's settings, which
// keeps the replaced ones as a version in turn, with Undo.
import { createResource, createSignal, For, Show } from "solid-js";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import type { Store } from "../../store";
import type { Workflow, WorkflowAttrs } from "../../types";
import { diffText } from "../../text_diff";
import { fmtDay, fmtTime, noteTitle } from "../../format";
import { dayOf } from "../../zone";
import { attempt, errorText, notice, undoNote } from "../../notify";
import { saveFile } from "../../platform";
import { confirm } from "../confirm";
import { blocksHint, type Names } from "./workflow_blocks";
import { changedKeys, exportFile, importFile, LABELS, settingsOf, settingsText, type WorkflowVersion } from "../../workflow_export";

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

// The links under a workflow's runs: History and Export.
export default function WorkflowHistory(props: { store: Store; workflow: Workflow; saved: (w: Workflow) => void }) {
  const exportOne = async () => {
    const bytes = new TextEncoder().encode(exportFile([props.workflow]));
    try { await saveFile(fileName(props.workflow.name), bytes, "application/json"); } catch (e) { notice({ kind: "failed", text: errorText(e) }); }
  };
  return (
    <div class="row gap-4 mb-3">
      <Button variant="link" size="sm" class="h-auto p-0" onClick={() => openWorkflowHistory(props.store, props.workflow, props.saved)}>History</Button>
      <Button variant="link" size="sm" class="h-auto p-0" onClick={() => void exportOne()}>Export</Button>
    </div>
  );
}

export function openWorkflowHistory(store: Store, workflow: Workflow, saved: (w: Workflow) => void) {
  return openDialog<void>((close) => {
    const [versions] = createResource(() => store.api.workflowVersions(workflow.id));
    const [picked, setPicked] = createSignal<string | null>(null);
    const chosen = () => versions()?.find((v) => v.id === picked()) ?? versions()?.[0] ?? null;
    const now = settingsOf(workflow);
    const phrase = (s: Record<string, unknown>) => blocksHint({ starts: (s.starts ?? []) as Workflow["starts"], conditions: (s.conditions ?? null) as Workflow["conditions"] }, names(store), store.timeFormat).join(" · ");
    const parts = () => {
      const v = chosen();
      return v ? diffText(settingsText(now, phrase), settingsText(v.settings, phrase)) : [];
    };
    // Starts and conditions read as one "When" line in the diff, so they are named so here.
    const changed = (v: WorkflowVersion) => [...new Set(changedKeys(now, v.settings).map((k) => (k === "starts" || k === "conditions" ? "when" : (LABELS[k] ?? k).toLowerCase())))];
    const restore = async () => {
      const v = chosen();
      if (!v) return;
      const back = v.settings as Partial<WorkflowAttrs>;
      const put = async (attrs: Partial<WorkflowAttrs>) => saved(await store.api.updateWorkflow(workflow.id, attrs));
      if (!(await attempt(() => put(back)))) return;
      close();
      undoNote("Restored an earlier version", () => put(now as Partial<WorkflowAttrs>), () => put(back));
    };
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent class="note-history max-w-[min(860px,calc(100vw-32px))]">
          <DialogTitle>History of {workflow.name}</DialogTitle>
          <Show when={!versions.error} fallback={<p class="error">{errorText(versions.error)}</p>}>
            <Show when={versions()}>{(list) => <Show when={list().length !== 0} fallback={
              <>
                <EmptyState title="No earlier versions yet">The settings a save replaces are kept here.</EmptyState>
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
              <div class="form-actions">
                <Button disabled={!chosen() || !changed(chosen()!).length} onClick={() => void restore()}>Restore this version</Button>
                <Button variant="outline" onClick={() => close()}>Close</Button>
              </div>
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
    body: `${attrs.length === 1 ? "It is added paused" : `${list}. They are added paused`} and asks before saving changes. Resume ${attrs.length === 1 ? "it" : "each"} once you've read ${attrs.length === 1 ? "it" : "them"}.`,
    action: "Add"
  }))) return;
  const made: Workflow[] = [];
  const refused: string[] = [];
  for (const a of attrs) {
    try { made.push(await store.api.createWorkflow(a)); } catch (e) { refused.push(`${a.name}: ${errorText(e)}`); }
  }
  if (made.length) {
    void reload();
    undoNote(made.length === 1 ? `Added ${made[0].name}` : `Added ${made.length} workflows`, async () => {
      for (const w of made) await store.api.deleteWorkflow(w.id);
      await reload();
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
