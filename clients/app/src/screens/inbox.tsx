import { createMemo, For, Show } from "solid-js";
import { Plus } from "lucide-solid";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import { Button } from "~/ui/button";
import { OverflowMenu } from "~/ui/overflow-menu";
import { isoDate, parseTime } from "../format";
import { TaskRow, byCompleted, byDue, todayDate } from "./tasks";
import { PendingTasks, pendingTasks } from "./ai_inline";
import type { Task } from "../types";

const inInbox = (t: Task) => t.status === "inbox" && !t.parent_id;

// Captured tasks not yet planned, and the unscheduled ones completed today,
// whose check reopens them.
export function Inbox(props: { store: Store; nav: Pick<Nav, "capture"> }) {
  const store = useStore(props.store);
  const top = () => [...store().tasks.values()].filter((t) => !t.parent_id);
  const open = createMemo(() => top().filter((t) => t.status === "inbox").sort(byDue));
  const doneToday = createMemo(() => {
    const today = todayDate(store());
    return top().filter((t) => {
      const at = parseTime(t.completed_at);
      return t.status === "done" && !t.scheduled_at && at && isoDate(at) === today;
    }).sort(byCompleted);
  });
  return (
    <>
      <header>
        <h1>Inbox</h1>
        <OverflowMenu actions={[{ label: "Quick add", icon: Plus, collapse: "never", run: () => props.nav.capture() }]} />
      </header>
      <PendingTasks store={props.store} bulkKey="inbox" where={inInbox} />
      <For each={open()} fallback={
        <Show when={!pendingTasks(store(), inInbox).length}>
          <div class="empty">Nothing in the inbox <Button size="sm" variant="outline" onClick={() => props.nav.capture()}>Quick add</Button></div>
        </Show>
      }>{(t) => <TaskRow store={props.store} task={t} showDue />}</For>
      <Show when={doneToday().length}>
        <section class="section">
          <h2>Done today <span class="count">{doneToday().length}</span></h2>
          <For each={doneToday()}>{(t) => <TaskRow store={props.store} task={t} />}</For>
        </section>
      </Show>
    </>
  );
}

export function inboxScreen(store: Store, nav: Nav): Screen {
  return mountScreen(() => <Inbox store={store} nav={nav} />);
}
