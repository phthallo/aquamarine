import { onCleanup, Show } from "solid-js";
import { askedWords, followAsked, mayStop, stopAsked } from "../asked_run";
import type { AskedWorkflow } from "../capture";
import { attempt } from "../notify";
import { causeOf } from "../run_result";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { Button } from "../ui/button";
import "../styles/workflow_line.css";

// The workflow a message asked to run: waiting to start by itself, started
// with what became of it, or waiting for Run, with the reason when it was
// refused. `follow`: nothing around it follows the run.
export default function WorkflowLine(props: { store: Store; nav: Pick<Nav, "go">; id: string; asked: AskedWorkflow; follow?: boolean }) {
  const store = useStore(props.store);
  if (props.follow) followAsked(props.store, () => props.asked);
  const error = () => { const { error, run } = props.asked; return error ?? (run?.status === "failed" && run.error ? causeOf(run.error) : undefined); };
  let line!: HTMLParagraphElement;
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try { await attempt(() => stopAsked(props.store, props.id, props.asked)); } finally { stopping = false; }
  };
  return (
    <p class="tray-asked" ref={line}>
      <span class="tray-asked-name" title={props.asked.name}>{askedWords(store(), props.asked)}: {props.asked.name}</span>
      <Show when={props.asked.state === "started" || props.asked.state === "stopped"}>
        <Button variant="link" tone="quiet" size="sm" class="h-auto p-0" onClick={() => props.nav.go(`workflows?workflow=${props.asked.id}`)}>Open workflow</Button>
      </Show>
      <Show when={mayStop(props.asked)}>{(_) => {
        let button!: HTMLButtonElement;
        // The button goes when the run ends, and the focus with it.
        onCleanup(() => { if (document.activeElement === button) queueMicrotask(() => line.querySelector("button")?.focus({ preventScroll: true })); });
        return <Button ref={button} variant="link" tone="quiet" size="sm" class="h-auto p-0" aria-label={`Stop ${props.asked.name}`} onClick={() => void stop()}>Stop</Button>;
      }}</Show>
      <Show when={props.asked.state === "ask"}>
        <Button variant="link" size="sm" class="h-auto p-0" aria-label={`Run ${props.asked.name}`} onClick={() => void props.store.captureChat.runWorkflow(props.id)}>Run</Button>
      </Show>
      <Show when={error()}>{(text) => <span class="error">{text()}</span>}</Show>
    </p>
  );
}
