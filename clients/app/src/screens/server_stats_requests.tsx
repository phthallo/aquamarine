import { createSignal, For, onCleanup, Show } from "solid-js";
import type { Store } from "../store";
import { Button } from "~/ui/button";
import { fmtRelative } from "../format";
import { attempt, holdDelete, undoNote } from "../notify";
import { LoadState, SwitchRow, useLoad } from "./settings/row";
import type { AccessRequest } from "../types";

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

// The requests, shown while sign-ups are closed or any are left.
export function AccessRequests(props: { signups: Signups }) {
  const s = props.signups;
  const waiting = () => s.requests().filter((r) => !r.approved_at).length;
  const hint = (r: AccessRequest) => [
    r.note,
    fmtRelative(r.created_at),
    !r.verified && "Address not confirmed",
    r.approved_at && "Approved",
  ].filter(Boolean).join(" · ");
  return (
    <Show when={s.data()} fallback={<Show when={s.error()}><div class="group"><h2>Access requests</h2><LoadState error={s.error()} retry={s.load} /></div></Show>}>
      {(d) => (
        <Show when={!d().open || s.requests().length}>
          <div class="group">
            <div class="group-head">
              <h2>Access requests</h2>
              <Show when={waiting()}><span class="hint">{waiting()} waiting</span></Show>
            </div>
            <For each={s.requests()} fallback={<div class="row empty">No requests</div>}>{(r) => (
              <div class="row">
                <div><div>{r.email}</div><div class="hint">{hint(r)}</div></div>
                <div class="row">
                  <Show when={!r.approved_at}><Button size="sm" variant="outline" aria-label={`Approve ${r.email}`} onClick={() => void s.approve(r)}>Approve</Button></Show>
                  <Button size="sm" variant="ghost" aria-label={`${r.approved_at ? "Remove" : "Dismiss"} ${r.email}`} onClick={() => s.dismiss(r)}>{r.approved_at ? "Remove" : "Dismiss"}</Button>
                </div>
              </div>
            )}</For>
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
