import { createSignal, onCleanup, Show } from "solid-js";
import type { Store } from "../store";
import { ApiError } from "../api";
import { Button } from "~/ui/button";
import { AddRow } from "~/ui/add-row";
import { attempt, deleteNote, note, undoWindow } from "../notify";
import { saveFile } from "../platform";
import { Row, SwitchRow } from "./settings/row";
import type { LaunchList } from "../types";

// The homepage's launch list: the switch for its form, how many addresses it
// holds, the addresses as CSV, and removing one or all of them. The page
// never lists the addresses themselves.
export function LaunchListGroup(props: { store: Store }) {
  const [list, setList] = createSignal<LaunchList | null>(null);
  const [cleared, setCleared] = createSignal(false);
  void attempt(async () => setList(await props.store.api.launchList()));
  const count = () => (cleared() ? 0 : list()?.count ?? 0);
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
      if (await saveFile(file.filename, file.bytes, file.type)) note(`Saved ${file.filename}`);
    });
  }

  async function remove(email: string) {
    try {
      await props.store.api.deleteLaunchSignups(email);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return "That address isn't on the list.";
      throw e;
    }
    setCount(Math.max(0, (list()?.count ?? 1) - 1));
    note(`Removed ${email}`);
  }

  // Held back until the Undo window ends, as other deletes are.
  let held: (() => Promise<void>) | null = null;
  function clear() {
    let settle!: () => void;
    const settled = new Promise<void>((done) => (settle = done));
    const commit = async () => {
      if (held !== commit) return;
      held = null;
      settle();
      if (await attempt(() => props.store.api.deleteLaunchSignups())) setCount(0);
      setCleared(false);
    };
    held = commit;
    setCleared(true);
    void undoWindow().then(commit);
    deleteNote("Deleted the launch list", {
      undo: () => {
        if (held !== commit) throw new Error("It was already deleted, so it can't be brought back.");
        held = null;
        settle();
        setCleared(false);
      },
      settled
    });
  }
  onCleanup(() => { if (held) void held(); });

  return (
    <Show when={list()}>
      <div class="settings">
        <div class="group">
          <h2>Launch list</h2>
          <SwitchRow label="Notify me form on the homepage" checked={!!list()?.enabled}
            onChange={(on) => void setEnabled(on)} />
          <Row label={`${count().toLocaleString()} address${count() === 1 ? "" : "es"}`} hint="From the homepage's Notify me form. Nothing is mailed to them.">
            <div class="row">
              <Button size="sm" variant="outline" disabled={!count()} onClick={() => void exportCsv()}>Export CSV</Button>
              <Button size="sm" variant="ghost" disabled={!count()} onClick={clear}>Delete list</Button>
            </div>
          </Row>
          <AddRow label="Remove an address" type="email" submit="Remove" autocomplete="off" onAdd={remove} />
        </div>
      </div>
    </Show>
  );
}
