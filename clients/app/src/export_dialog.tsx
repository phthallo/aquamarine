import { createSignal } from "solid-js";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { Segmented } from "~/ui/segmented";
import type { Store } from "./store";
import type { Task } from "./types";
import { exportTasks, type TaskFormat } from "./exports";

const FORMATS = [["csv", "CSV"], ["md", "Markdown"], ["ics", "Calendar (.ics)"]] as const;

// The list's tasks as a file, in the format picked here.
export async function exportTaskList(store: Store, tasks: Task[], name: string) {
  const [format, setFormat] = createSignal<TaskFormat>("csv");
  const n = tasks.length;
  const go = await openDialog<boolean>((close) => (
    <Dialog open onOpenChange={(next) => { if (!next) close(false); }}>
      <DialogContent class="confirm export-dialog">
        <DialogTitle>Export {n === 1 ? "1 task" : `${n} tasks`}</DialogTitle>
        <Segmented label="Format" options={FORMATS} value={format()} onChange={setFormat} />
        <div class="form-actions">
          <Button onClick={() => close(true)}>Export</Button>
          <Button variant="outline" onClick={() => close(false)}>Cancel</Button>
        </div>
      </DialogContent>
    </Dialog>
  ));
  if (go) await exportTasks(store, tasks, format(), name);
}
