import { createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import type { Store } from "../store";
import { Button } from "~/ui/button";
import { fmtRelative } from "../format";
import { attempt, holdDelete, undoNote } from "../notify";
import { LoadState, SwitchRow, useLoad } from "./settings/row";
import type { AccessRequest } from "../types";
import { Facts } from "~/ui/facts";

// Whether sign-ups are open, and the requests for an account sent while
// they are closed. Approve and Dismiss send nothing to the address. Read
// once for both the requests near the top of Server stats and the switch
// near its end.
export function useSignups(store: Store) {
  const { value: data, setValue: setData, error, load } = useLoad(() => store.api.adminSignups());
  const [hidden, setHidden] = createSignal<string[]>([]);
  const requests = () => (data()?.requests ?? []).filter((r) => !hidden().includes(r.id));
  const patch = (id: string, change: Partial<AccessRequest>) => {
    const d = data();
    if (d) setData({ ...d, requests: d.requests.map((r) => (r.id === id ? { ...r, ...change } : r)) });
  };

  async function setOpen(open: boolean) {
    const d = data();
    if (!d) return;
    setData({ ...d, open });
    if (!(await attempt(() => store.api.setSignupsOpen(open)))) setData({ ...d, open: !open });
  }

  async function approve(r: AccessRequest) {
    if (!(await attempt(() => store.api.approveAccessRequest(r.id, true)))) return false;
    patch(r.id, { approved_at: new Date().toISOString() });
    undoNote(`Approved ${r.email}`, async () => {
      await store.api.approveAccessRequest(r.id, false);
      patch(r.id, { approved_at: null });
    });
    return true;
  }

  const held = new Map<string, () => Promise<void>>();
  function dismiss(r: AccessRequest) {
    const show = () => setHidden(hidden().filter((id) => id !== r.id));
    held.set(r.id, holdDelete(`${r.approved_at ? "Removed" : "Dismissed"} ${r.email}`, {
      hide: () => setHidden([...hidden(), r.id]),
      show: () => { held.delete(r.id); show(); },
      commit: async () => {
        held.delete(r.id);
        if (await attempt(() => store.api.dismissAccessRequest(r.id))) {
          const d = data();
          if (d) setData({ ...d, requests: d.requests.filter((x) => x.id !== r.id) });
        }
        show();
      }
    }));
  }
  onCleanup(() => { for (const commit of [...held.values()]) void commit(); });

  return { data, error, load, requests, setOpen, approve, dismiss };
}

export type Signups = ReturnType<typeof useSignups>;

// Waiting requests shown before Show all.
const FIRST = 3;

// One request: the address, the note cut to two lines until it is
// pressed, and when it came.
function Request(props: { request: AccessRequest; children: JSX.Element }) {
  const [full, setFull] = createSignal(false);
  const r = () => props.request;
  return (
    <div class="row request">
      <div>
        <div class="request-email">{r().email}</div>
        <Show when={r().note}>
          <button type="button" class={full() ? "request-note" : "request-note clamp"} aria-expanded={full()} onClick={() => setFull(!full())}>{r().note}</button>
        </Show>
        <div class="hint"><Facts of={[fmtRelative(r().created_at), !r().verified && "not confirmed"]} /></div>
      </div>
      <div class="row">{props.children}</div>
    </div>
  );
}

// The requests, shown while sign-ups are closed or any are left: those
// waiting first, a few at a time, then the approved ones folded away.
export function AccessRequests(props: { signups: Signups }) {
  const s = props.signups;
  const [all, setAll] = createSignal(false);
  const waiting = () => s.requests().filter((r) => !r.approved_at);
  const approved = () => s.requests().filter((r) => r.approved_at);
  const shown = () => (all() ? waiting() : waiting().slice(0, FIRST));
  let list!: HTMLDivElement;
  let heading!: HTMLHeadingElement;
  // The pressed button leaves with its row, so focus goes to the row that
  // takes its place, or to the heading when none is left.
  const refocus = (at: number) => queueMicrotask(() => {
    const next = list.querySelectorAll<HTMLButtonElement>("button[data-approve]");
    (next[Math.min(at, next.length - 1)] ?? heading).focus();
  });
  const act = async (r: AccessRequest, run: () => unknown) => {
    const at = shown().indexOf(r);
    if ((await run()) !== false) refocus(at);
  };
  function showAll() {
    setAll(true);
    queueMicrotask(() => list.querySelectorAll<HTMLButtonElement>("button[data-approve]")[FIRST]?.focus());
  }
  return (
    <Show when={s.data()} fallback={<Show when={s.error()}><div class="group"><h2>Access requests</h2><LoadState error={s.error()} retry={s.load} /></div></Show>}>
      {(d) => (
        <Show when={!d().open || s.requests().length}>
          <div class="group">
            <div class="group-head">
              <h2 ref={heading} tabindex="-1">Access requests</h2>
              <Show when={waiting().length}><span class="hint">{waiting().length} waiting</span></Show>
            </div>
            <div ref={list}>
              <For each={shown()} fallback={<div class="row empty">{approved().length ? "None waiting" : "No requests"}</div>}>{(r) => (
                <Request request={r}>
                  <Button size="sm" variant="outline" data-approve aria-label={`Approve ${r.email}`} onClick={() => void act(r, () => s.approve(r))}>Approve</Button>
                  <Button size="sm" variant="ghost" aria-label={`Dismiss ${r.email}`} onClick={() => void act(r, () => s.dismiss(r))}>Dismiss</Button>
                </Request>
              )}</For>
            </div>
            <Show when={!all() && waiting().length > FIRST}>
              <div class="row"><Button variant="link" class="stats-more" onClick={showAll}>Show all {waiting().length}</Button></div>
            </Show>
            <Show when={approved().length}>
              <details class="requests-approved">
                <summary>Approved ({approved().length})</summary>
                <For each={approved()}>{(r) => (
                  <Request request={r}>
                    <Button size="sm" variant="ghost" aria-label={`Remove ${r.email}`} onClick={() => s.dismiss(r)}>Remove</Button>
                  </Request>
                )}</For>
              </details>
            </Show>
          </div>
        </Show>
      )}
    </Show>
  );
}

// The Open sign-ups switch.
export function SignupsSwitch(props: { signups: Signups }) {
  const s = props.signups;
  return (
    <Show when={s.data()}>
      {(d) => (
        <div class="group">
          <h2>Sign-ups</h2>
          <SwitchRow label="Open sign-ups" checked={d().open} onChange={(open) => void s.setOpen(open)}
            hint={d().open ? "Anyone can make an account." : "New people request access. Workspace invitations still work."} />
        </div>
      )}
    </Show>
  );
}
