import { For } from "solid-js";
import { CircleCheck } from "lucide-solid";
import type { Store } from "../store";
import type { AiBlock } from "../types";
import type { Nav } from "./shell";
import { closedWord, taskWhen } from "../result_words";
import { useStore } from "../solid";
import { ResultList, ResultRow } from "../ui/result-row";

export type CoveredBlock = Extract<AiBlock, { type: "covered" }>;
export type CoveredTask = CoveredBlock["tasks"][number];

// "New day left out.", for a value that the task kept its own of.
export const leftOut = (t: CoveredTask) => (t.left_out ? `New ${t.left_out} left out` : "");

// An open task that already covers what a message asked for, as it is now.
export function coveredWords(store: Store, t: CoveredTask) {
  const task = store.knownTask(store.serverId(t.id)) ?? store.knownTask(t.id);
  const when = task ? (closedWord(task) || taskWhen(store, task)) : "";
  // The sentence has no room for what kind of day it is.
  const day = when.replace(/^Due /, "");
  const left = leftOut(t);
  return {
    name: task?.title || t.title || "Untitled",
    note: `Already in your tasks${day && `, ${/^(Today|Tomorrow|Yesterday|Done|Won)/.test(day) ? day.charAt(0).toLowerCase() + day.slice(1) : day}`}${left && `. ${left}`}`
  };
}

// Those tasks as rows, where no entry has a list of its own.
export function CoveredLine(props: { store: Store; nav: Pick<Nav, "task">; tasks: CoveredTask[] }) {
  const store = useStore(props.store);
  return (
    <ResultList>
      <For each={props.tasks}>{(t) => (
        <ResultRow icon={CircleCheck} name={coveredWords(store(), t).name} note={coveredWords(store(), t).note} onOpen={() => props.nav.task(t.id)} />
      )}</For>
    </ResultList>
  );
}
