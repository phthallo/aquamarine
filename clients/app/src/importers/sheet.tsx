import { createSignal, For, Show, type JSX } from "solid-js";
import type { Verb } from "../ai_session";
import { kindSummary } from "../ai_session";
import type { Store } from "../store";
import type { AiAction } from "../types";
import { ChangeSet } from "~/ui/change-set";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { attempt, notice, undoNote } from "../notify";
import { ImportStopped } from "../vault_import";
import { applyPlan, undoApplied, type Applied, type EnsureWorkflow } from "./apply";
import type { ChangeSetPlan, Parent, Write } from "./plan";
import type { RejectReason } from "./types";
import "./importers.css";
import { Facts } from "~/ui/facts";

// An import or a blueprint as one change set in a dialog: every row listed
// and ticked, accept all or the ticked ones, and one Undo for all of it.

const REASON: Record<RejectReason, string> = {
  "too-large": "over 2 MB",
  "not-text": "not UTF-8 or UTF-16 text",
  "no-title": "no title",
  "not-json": "not JSON",
  trashed: "in the trash",
  canceled: "canceled",
  "not-found": "not found"
};

export interface ReviewOptions {
  title: string;
  plan: ChangeSetPlan;
  ensure?: EnsureWorkflow;
  pauseWorkflow?: (id: string) => Promise<unknown>;
  // Runs the whole review again, for Retry after a stopped write.
  again?: () => void;
}

// "Keep › Archive" for where a note goes.
function placeOf(store: Store, plan: ChangeSetPlan, parent: Parent): string {
  const names: string[] = [];
  for (let at = parent, n = 0; at && n < 50; n++) {
    if ("page" in at) {
      const page = store.pages.get(at.page);
      names.unshift(page?.title || "Untitled");
      at = page?.parent_id ? { page: page.parent_id } : null;
    } else if ("folder" in at) {
      const folder = plan.folders.get(at.folder)!;
      names.unshift(folder.title);
      at = folder.parent;
    } else {
      const w = plan.writes.get(at.note);
      names.unshift(w?.kind === "note" ? w.title : "");
      at = w?.kind === "note" ? w.parent : null;
    }
  }
  return names.join(" › ");
}

function detail(store: Store, plan: ChangeSetPlan, write: Write, projectName: (row: string) => string): string {
  switch (write.kind) {
    case "note": return placeOf(store, plan, write.parent);
    case "task": {
      const p = write.project;
      const project = !p ? "" : "id" in p ? store.projects.get(p.id)?.name ?? "" : projectName(p.row);
      const due = write.task.due_on ? `due ${write.task.due_on}` : "";
      const steps = write.task.checklist.length ? `${write.task.checklist.length} ${write.task.checklist.length === 1 ? "step" : "steps"}` : "";
      return [project, due, steps].filter(Boolean).join(", ");
    }
    case "routine": return `${write.routine.steps.length} ${write.routine.steps.length === 1 ? "step" : "steps"}`;
    case "view": return write.view.detail;
    default: return "";
  }
}

const label = (write: Write) =>
  write.kind === "note" ? write.title : write.kind === "project" ? write.project.name : write.kind === "task" ? write.task.title : write.kind === "routine" ? write.routine.name : write.kind === "view" ? write.view.view.name : write.workflow.name;

// Opens the review; resolves once it is closed, with what was written.
export function reviewChangeSet(store: Store, opts: ReviewOptions): Promise<Applied | null> {
  const { plan } = opts;
  if (!plan.rows.length) {
    const text = plan.unchanged ? `Nothing new. ${plan.unchanged} already here.` : "Nothing to add.";
    notice(plan.refused.length ? { kind: "warning", text: [text, ...plan.refused].join(" ") } : { text });
    return Promise.resolve(null);
  }
  // Saved views come last, under their own heading when other rows come first.
  const at = plan.rows.findIndex((r) => plan.writes.get(r.id)?.kind === "view");
  const firstView = at > 0 ? plan.rows[at] : undefined;
  return openDialog<Applied | null>((close) => {
    const [actions, setActions] = createSignal<AiAction[]>(plan.rows);
    const [busy, setBusy] = createSignal(false);
    const [skipped, setSkipped] = createSignal(false);
    const projectName = (row: string) => { const w = plan.writes.get(row); return w?.kind === "project" ? w.project.name : ""; };

    const decide = async (picked: AiAction[], verb: Verb) => {
      if (verb !== "apply") { close(null); return; }
      setBusy(true);
      let applied: Applied | null = null;
      await attempt(async () => {
        try {
          applied = await applyPlan(store, plan, picked.map((a) => a.id), opts.ensure);
        } catch (e) {
          if (!(e instanceof ImportStopped)) throw e;
          close(null);
          notice({ kind: "failed", text: `${e.result.created} of ${e.total} pages written. ${e.message}`, action: opts.again ? { label: "Retry", run: opts.again } : undefined });
        }
      });
      setBusy(false);
      if (!applied) return;
      const made: Applied = applied;
      setActions((list) => list.map((a) => (picked.includes(a) ? { ...a, status: "applied" } : a)));
      const text = kindSummary(picked, true);
      undoNote(text, undoApplied(store, made, text, opts.pauseWorkflow));
      close(made);
    };
    const item = (action: AiAction, tick: JSX.Element | null) => {
      const write = plan.writes.get(action.id)!;
      return (
        <>
          <Show when={action.id === firstView?.id}><li class="imp-group group-label">Saved views</li></Show>
          <li>
            <label class="imp-row">
              {tick}
              <span class="n">{label(write) || "Untitled"}</span>
              <span class="w">{detail(store, plan, write, projectName)}</span>
            </label>
          </li>
        </>
      );
    };
    const meta = () => [
      plan.unchanged ? `${plan.unchanged} already here` : "",
      plan.rejected.length ? `${plan.rejected.length} skipped` : ""
    ].filter(Boolean);
    return (
      <Dialog open onOpenChange={(next) => { if (!next && !busy()) close(null); }}>
        <DialogContent class="imp-sheet">
          <DialogTitle>{opts.title}</DialogTitle>
          <ChangeSet label={kindSummary(plan.rows)} actions={actions()} item={item} decide={decide} busy={busy()} inDialog />
          <For each={plan.refused}>{(line) => <p class="imp-meta imp-refused">{line}</p>}</For>
          <Show when={meta().length}>
            <p class="imp-meta">
              <Facts of={meta()} />
              <Show when={plan.rejected.length}>
                {" "}<button type="button" class="link" aria-expanded={skipped()} onClick={() => setSkipped(!skipped())}>{skipped() ? "Hide skipped" : "Show skipped"}</button>
              </Show>
            </p>
          </Show>
          <Show when={skipped()}>
            <ul class="imp-skipped">
              <For each={plan.rejected}>{(r) => <li><span class="p">{r.path}</span><span class="r">{REASON[r.reason]}</span></li>}</For>
            </ul>
          </Show>
        </DialogContent>
      </Dialog>
    );
  });
}
