import { createSignal, onCleanup, Show } from "solid-js";
import type { Store } from "../store";
import { ApiError } from "../api";
import { Button } from "~/ui/button";
import { AddRow } from "~/ui/add-row";
import { attempt, holdDelete, notice } from "../notify";
import { saveFile } from "../platform";
import { Row, SwitchRow } from "./settings/row";
import type { LaunchList } from "../types";

// The homepage's launch list: the switch for its form, how many addresses it
// holds, the addresses as CSV, and removing one or all of them. The page
// never lists the addresses themselves.
export function LaunchListGroup(props: { store: Store }) {
  const [list, setList] = createSignal<LaunchList | null>(null);
  const [cleared, setCleared] = createSignal(false);
  // Addresses removed but still in their Undo window.
  const [removing, setRemoving] = createSignal(0);
  void attempt(async () => setList(await props.store.api.launchList()));
  const count = () => (cleared() ? 0 : Math.max(0, (list()?.count ?? 0) - removing()));
  const full = () => !!list() && count() >= list()!.max;
  const setCount = (n: number) => {
    const l = list();
    if (l) setList({ ...l, count: n });
  };

  async function setEnabled(enabled: boolean) {
    const l = list();
    if (!l) return;
    setList({ ...l, enabled });
    if (!(await attempt(() => props.store.api.setLaunchListEnabled(enabled)))) {
      setList((now) => (now ? { ...now, enabled: !enabled } : now));
    }
  }

  async function exportCsv() {
    await attempt(async () => {
      const file = await props.store.api.launchListCsv();
      if (await saveFile(file.filename, file.bytes, file.type)) notice({ text: `Saved ${file.filename}` });
    });
  }

  const held = new Set<() => Promise<void>>();
  // The page can't tell whether an address is on the list before deleting
  // it, so one that isn't is only reported when the Undo window ends.
  function remove(email: string) {
    const commit = holdDelete(`Removed ${email}`, {
      hide: () => setRemoving(removing() + 1),
      show: () => { held.delete(commit); setRemoving(removing() - 1); },
      commit: async () => {
        held.delete(commit);
        try {
          await props.store.api.deleteLaunchSignups(email);
          setCount(Math.max(0, (list()?.count ?? 1) - 1));
        } catch (e) {
          if (e instanceof ApiError && e.status === 404) notice({ text: `${email} wasn't on the list` });
          else notice({ kind: "failed", text: (e as Error)?.message || "That didn't work. Try again." });
        } finally {
          setRemoving(removing() - 1);
        }
      }
    });
    held.add(commit);
  }

  function clear() {
    const commit = holdDelete("Deleted the launch list", {
      hide: () => setCleared(true),
      show: () => { held.delete(commit); setCleared(false); },
      commit: async () => {
        held.delete(commit);
        if (await attempt(() => props.store.api.deleteLaunchSignups())) setCount(0);
        setCleared(false);
      }
    });
    held.add(commit);
  }
  onCleanup(() => { for (const commit of [...held]) void commit(); });

  return (
    <Show when={list()}>
      <div class="settings">
        <div class="group">
          <h2>Launch list</h2>
          <SwitchRow label="Notify me form on the homepage" checked={!!list()?.enabled}
            onChange={(on) => void setEnabled(on)} />
          <Show when={count()} fallback={<div class="row empty">No addresses yet</div>}>
            <Row label={`${count().toLocaleString()} address${count() === 1 ? "" : "es"}`}
              hint={full() ? "The list is full. New addresses aren't saved." : "Nothing is mailed to them."}>
              <div class="row">
                <Button size="sm" variant="outline" onClick={() => void exportCsv()}>Export CSV</Button>
                <Button size="sm" variant="ghost" onClick={clear}>Delete list</Button>
              </div>
            </Row>
            <AddRow label="Remove an address" type="email" submit="Remove" autocomplete="off" onAdd={(email) => remove(email)} />
          </Show>
        </div>
      </div>
    </Show>
  );
}
