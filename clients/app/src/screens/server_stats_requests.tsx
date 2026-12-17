import { createSignal, For, onCleanup, Show } from "solid-js";
import type { Store } from "../store";
import { Button } from "~/ui/button";
import { fmtRelative } from "../format";
import { attempt, holdDelete, undoNote } from "../notify";
import { SwitchRow } from "./settings/row";
import type { AccessRequest, AdminSignups } from "../types";

// Whether sign-ups are open, and the requests for an account sent while
// they are closed. Approve and Dismiss send nothing to the address.
export function SignUpRequests(props: { store: Store }) {
  const [data, setData] = createSignal<AdminSignups | null>(null);
  const [hidden, setHidden] = createSignal<string[]>([]);
  void attempt(async () => setData(await props.store.api.adminSignups()));
  const requests = () => (data()?.requests ?? []).filter((r) => !hidden().includes(r.id));
  const waiting = () => requests().filter((r) => !r.approved_at).length;
  const patch = (id: string, change: Partial<AccessRequest>) => {
    const d = data();
    if (d) setData({ ...d, requests: d.requests.map((r) => (r.id === id ? { ...r, ...change } : r)) });
  };

  async function setOpen(open: boolean) {
    const d = data();
    if (!d) return;
    setData({ ...d, open });
    if (!(await attempt(() => props.store.api.setSignupsOpen(open)))) setData({ ...d, open: !open });
  }

  async function approve(r: AccessRequest, approved: boolean) {
    if (!(await attempt(() => props.store.api.approveAccessRequest(r.id, approved)))) return;
    patch(r.id, { approved_at: approved ? new Date().toISOString() : null });
    if (approved) undoNote(`Approved ${r.email}`, async () => {
      await props.store.api.approveAccessRequest(r.id, false);
      patch(r.id, { approved_at: null });
    });
  }

  const held = new Map<string, () => Promise<void>>();
  function dismiss(r: AccessRequest) {
    const show = () => setHidden(hidden().filter((id) => id !== r.id));
    held.set(r.id, holdDelete(`${r.approved_at ? "Removed" : "Dismissed"} ${r.email}`, {
      hide: () => setHidden([...hidden(), r.id]),
      show: () => { held.delete(r.id); show(); },
      commit: async () => {
        held.delete(r.id);
        if (await attempt(() => props.store.api.dismissAccessRequest(r.id))) {
          const d = data();
          if (d) setData({ ...d, requests: d.requests.filter((x) => x.id !== r.id) });
        }
        show();
      }
    }));
  }
  onCleanup(() => { for (const commit of [...held.values()]) void commit(); });

  const hint = (r: AccessRequest) => [
    r.note,
    fmtRelative(r.created_at),
    !r.verified && "Address not confirmed",
    r.approved_at && "Approved",
  ].filter(Boolean).join(" · ");

  return (
    <Show when={data()}>
      {(d) => (
        <div class="settings">
          <div class="group">
            <h2>Sign-ups</h2>
            <SwitchRow label="Open sign-ups" checked={d().open} onChange={(open) => void setOpen(open)}
              hint={d().open ? "Anyone can make an account." : "New people request access below. Workspace invitations still work."} />
          </div>
          <Show when={!d().open || requests().length}>
            <div class="group">
              <div class="group-head">
                <h2>Access requests</h2>
                <Show when={waiting()}><span class="hint">{waiting()} waiting</span></Show>
              </div>
              <For each={requests()} fallback={<div class="row empty">No requests</div>}>{(r) => (
                <div class="row">
                  <div><div>{r.email}</div><div class="hint">{hint(r)}</div></div>
                  <div class="row">
                    <Show when={!r.approved_at}><Button size="sm" variant="outline" aria-label={`Approve ${r.email}`} onClick={() => void approve(r, true)}>Approve</Button></Show>
                    <Button size="sm" variant="ghost" aria-label={`${r.approved_at ? "Remove" : "Dismiss"} ${r.email}`} onClick={() => dismiss(r)}>{r.approved_at ? "Remove" : "Dismiss"}</Button>
                  </div>
                </div>
              )}</For>
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}
