// The open action items of a note, read on this device by the rules of the
// tool `meetings_tasks` (crates/aquamarine-core/src/meetings.rs).
import { dateOrder } from "./date_phrases";
import type { Store } from "./store";
import type { Page } from "./types";
import { runsJson, wasmRuns } from "./wasm_runs";
import { dayOf } from "./zone";

export interface ActionItem {
  // The task's title: `what`, after the owner's name when it is no member's.
  title: string;
  what: string;
  owner: string | null;
  due_on: string | null;
  // Whether "Make tasks" makes a task for it.
  make: boolean;
  // The id of its task, when it has one.
  task: string | null;
}

export async function actionItems(store: Store, page: Page): Promise<ActionItem[]> {
  if (!page.body?.includes("[ ]")) return [];
  const { action_items } = await wasmRuns();
  const tasks = new Map([...store.tasks.values()].filter((t) => t.page_id === page.id).map((t) => [t.title.toLowerCase(), t.id]));
  const members = store.assignable.map(({ user_id, name }) => ({ user_id, name }));
  const today = dayOf(new Date(), store.timezone);
  const items: ActionItem[] = JSON.parse(action_items(page.body, today, dateOrder(store.pref("date_format")) ?? "", runsJson(members), runsJson([...tasks.keys()])));
  return items.map((item) => ({ ...item, task: item.task ?? tasks.get(item.title.toLowerCase()) ?? null }));
}
