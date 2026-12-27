import { For } from "solid-js";
import type { Store } from "../store";
import type { AiBlock } from "../types";
import type { Nav } from "./shell";
import { useStore } from "../solid";
import { Button } from "../ui/button";

export type CoveredBlock = Extract<AiBlock, { type: "covered" }>;

// The open tasks that already cover what a message asked for.
export function CoveredLine(props: { store: Store; nav: Pick<Nav, "task">; tasks: CoveredBlock["tasks"] }) {
  const store = useStore(props.store);
  const title = (t: { id: string; title: string }) => (store().tasks.get(store().serverId(t.id)) ?? store().tasks.get(t.id))?.title ?? t.title;
  return (
    <span class="tray-covered">Already a task: <For each={props.tasks}>{(t, i) => <>{i() ? ", " : ""}<Button variant="link" tone="quiet" size="sm" class="h-auto p-0" onClick={() => props.nav.task(t.id)}>{title(t)}</Button></>}</For></span>
  );
}
