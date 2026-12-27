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
    <span class="tray-covered"><For each={props.tasks}>{(t, i) => {
      // Inside the button or the brackets, so that no line starts with it.
      const comma = () => (i() < props.tasks.length - 1 ? "," : "");
      return <><Button variant="link" tone="quiet" size="sm" class="h-auto p-0" onClick={() => props.nav.task(t.id)}><span>{i() ? "" : <span class="tray-covered-lead">Already a task: </span>}{title(t)}{t.left_out ? "" : comma()}</span></Button>{t.left_out ? ` (new ${t.left_out} left out)${comma()}` : ""} </>;
    }}</For></span>
  );
}
