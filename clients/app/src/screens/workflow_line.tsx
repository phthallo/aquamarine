import { Show } from "solid-js";
import type { AskedWorkflow } from "../capture";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { Button } from "../ui/button";
import "../styles/workflow_line.css";

// The workflow a message asked to run: started, waiting to start by itself, or
// waiting for Run, with the reason when it was refused.
export default function WorkflowLine(props: { store: Store; nav: Pick<Nav, "go">; id: string; asked: AskedWorkflow }) {
  const said = () => ({ ask: "Not started", queued: "Waiting to start", starting: "Starting", started: "Started" })[props.asked.state];
  return (
    <p class="tray-asked">
      <span class="tray-asked-name" title={props.asked.name}>{said()}: {props.asked.name}</span>
      <Show when={props.asked.state === "started"}>
        <Button variant="link" tone="quiet" size="sm" class="h-auto p-0" onClick={() => props.nav.go(`workflows?workflow=${props.asked.id}`)}>Open workflow</Button>
      </Show>
      <Show when={props.asked.state === "ask"}>
        <Button variant="link" size="sm" class="h-auto p-0" aria-label={`Run ${props.asked.name}`} onClick={() => void props.store.captureChat.runWorkflow(props.id)}>Run</Button>
      </Show>
      <Show when={props.asked.error}>{(error) => <span class="error">{error()}</span>}</Show>
    </p>
  );
}
