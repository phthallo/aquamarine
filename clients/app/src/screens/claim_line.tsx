import { Show } from "solid-js";
import { WhoPicture } from "~/ui/who";
import { claimOf, givenOf, silentSince } from "../claims";
import { plainText } from "../markdown";
import { waitsOnTask } from "../needs";
import { useNow, useStore } from "../solid";
import type { Store } from "../store";

// The agent that has a task, under what it waits for the member to do or else what
// it last reported, or whom the task was given to.
export function ClaimLine(props: { store: Store; task: string }) {
  const now = useNow();
  const store = useStore(props.store);
  return (
    <Show when={waitsOnTask(store(), props.task)} fallback={<Show when={claimOf(props.task)} fallback={<GivenLine store={props.store} task={props.task} />}>{(claim) => {
      const said = () => silentSince(claim(), props.store, now()) ?? (claim().report ?? "").split("\n").filter((l) => !/^\s*(\||```)/.test(l)).map(plainText).filter(Boolean).join(" ");
      return (
        <div class="claim">
          <Show when={said()}>{(text) => <p>{text()}</p>}</Show>
          <span class="claim-agent"><WhoPicture name={claim().agent} agent size="sm" /><span>{claim().agent}</span></span>
        </div>
      );
    }}</Show>}>{(waits) => (
      <div class="claim">
        <p class="claim-waits">{waits().text}</p>
        <span class="claim-agent"><WhoPicture name={waits().agent} agent size="sm" /><span>{waits().agent}</span></span>
      </div>
    )}</Show>
  );
}

export function GivenLine(props: { store: Store; task: string }) {
  const store = useStore(props.store);
  return (
    <Show when={givenOf(props.task, store())}>{(given) => (
      <div class="claim">
        <Show when={given().away}><p>Not connected now</p></Show>
        <span class="claim-agent"><WhoPicture name={given().agent} agent size="sm" /><span>{given().text}</span></span>
      </div>
    )}</Show>
  );
}
