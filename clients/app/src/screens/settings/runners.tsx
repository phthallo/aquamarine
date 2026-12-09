import { createResource, createSignal, onCleanup, Show } from "solid-js";
import type { Store } from "../../store";
import type { Runner } from "../../types";
import { Button } from "~/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "~/ui/dialog";
import { attempt, deleteNote, note, undoWindow } from "../../notify";
import { fmtRelative } from "../../format";
import { keysFor } from "../../collection_keys";
import { confirm } from "../confirm";
import { Row, Secret, SettingsList, useLoad } from "./row";
import { forgetRunners } from "./workflow_keys";

const NAME_LIMIT = 100;

function status(r: Runner) {
  if (!r.registered) return "Waiting to start";
  if (!r.approved) return "Waiting for approval";
  if (r.runs_workflows) return "Runs workflows";
  return r.last_used_at ? `Last seen ${fmtRelative(r.last_used_at)}` : "Approved";
}

// Self-hosted runners: machines the member controls that run their device
// workflows. Only a desktop that holds the whole account key adds one, since
// it is also the one that approves it.
export function Runners(props: { store: Store }) {
  const api = () => props.store.api;
  const keys = () => keysFor(props.store);
  const { value: list, setValue: setList, error, load } = useLoad(() => api().runners());
  const [whole] = createResource(async () => {
    await keys().ready(true).catch(() => {});
    return keys().desktop && keys().status?.state === "approved" && !!keys().status?.full;
  });
  const [open, setOpen] = createSignal(false);
  const [name, setName] = createSignal("");
  const [token, setToken] = createSignal<string | null>(null);
  const server = () => (props.store.server || location.origin).replace(/\/+$/, "");
  const changed = () => { forgetRunners(props.store); };

  function close() {
    setOpen(false);
    setName("");
    setToken(null);
  }

  async function add(e: SubmitEvent) {
    e.preventDefault();
    await attempt(async () => {
      const made = await api().createRunner(name().trim());
      setList([...(list() || []), made.runner]);
      setToken(made.token);
      changed();
    });
  }

  // Runners being removed, by id, until their Undo window ends.
  const held = new Map<string, () => Promise<void>>();
  const [hidden, setHidden] = createSignal<string[]>([]);
  const shown = () => list() && list()!.filter((r) => !hidden().includes(r.id));

  // One that was never approved holds no key, so it is signed out after
  // the Undo window. An approved one holds the decrypting half of the
  // account key, so the key is replaced and every collection re-keyed.
  async function revoke(r: Runner) {
    const ok = await confirm(`Remove ${r.name}?`, {
      body: "Signs it out, replaces the account key and moves every encrypted collection to a new key. The keys it kept can't open anything written after this.",
      action: "Remove", danger: true
    });
    if (ok && (await attempt(() => keys().revokeDevice(r.id)))) { changed(); load(); }
  }

  async function remove(r: Runner) {
    if (r.approved) return revoke(r);
    let settle!: () => void;
    const settled = new Promise<void>((done) => (settle = done));
    const current = () => held.get(r.id) === commit;
    const show = () => setHidden(hidden().filter((id) => id !== r.id));
    const commit = async () => {
      if (!current()) return;
      held.delete(r.id);
      settle();
      // A desktop may have approved it during the Undo window; the server
      // then refuses to sign it out without a new account key.
      const latest = await api().runners().then((all) => all.find((x) => x.id === r.id), () => r);
      if (!latest) {
        setList((list() || []).filter((x) => x.id !== r.id));
        show();
        return;
      }
      if (latest.approved) {
        show();
        if (whole()) await revoke(latest);
        else note(`${r.name} was approved meanwhile. Remove it from a desktop that holds your whole account key.`, "error");
        load();
        return;
      }
      if (await attempt(() => api().deleteRunner(r.id))) { setList((list() || []).filter((x) => x.id !== r.id)); changed(); }
      else load();
      show();
    };
    held.set(r.id, commit);
    setHidden([...hidden(), r.id]);
    void undoWindow().then(commit);
    deleteNote(`Removed ${r.name}`, {
      undo: () => {
        if (!current()) throw new Error("It was already removed, so it can't be brought back.");
        held.delete(r.id);
        settle();
        show();
      },
      settled
    });
  }
  onCleanup(() => { for (const commit of [...held.values()]) void commit(); });

  return (
    <div class="group">
      <h2>Runners</h2>
      <SettingsList items={shown()} error={error()} retry={load} empty="No runners" label="Runners">{(r) => (
        <Row label={r.name} hint={status(r)}>
          <Show when={!r.approved || whole()}>
            <Button size="sm" variant="outline" onClick={() => remove(r)}>Remove</Button>
          </Show>
        </Row>
      )}</SettingsList>
      <Show when={whole()} fallback={
        <Show when={!whole.loading}><p class="muted">Add a runner from the desktop app on a computer that holds your whole account key.</p></Show>
      }>
        <div class="row add"><Button size="sm" variant="outline" onClick={() => setOpen(true)}>Add a runner</Button></div>
      </Show>
      <Dialog open={open()} onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent class="max-w-[560px]">
          <DialogTitle>Add a runner</DialogTitle>
          <Show when={token()} fallback={
            <form class="stack tight" onSubmit={add}>
              <input type="text" value={name()} placeholder="Home server" aria-label="Runner name" maxLength={NAME_LIMIT} onInput={(e) => setName(e.currentTarget.value)} />
              <div class="form-actions">
                <Button size="sm" type="submit" disabled={!name().trim()}>Create</Button>
                <Button size="sm" variant="outline" type="button" onClick={close}>Cancel</Button>
              </div>
            </form>
          }>
            <DialogDescription>The runner can read your encrypted notes, so it is as private as the machine it runs on.</DialogDescription>
            <div class="stack tight">
              <Row label="Token" hint="Shown only once." block>
                <Secret value={token()!} />
              </Row>
              <Row label="On the runner's machine" hint="Paste the token when it waits for input. Once it shows a code, approve the runner under Settings > Encryption." block>
                <Secret value={`aquamarine-runner init --server ${server()}`} />
              </Row>
              <Row label="Then start it" block>
                <Secret value="aquamarine-runner run" />
              </Row>
              <div class="form-actions">
                <Button size="sm" onClick={close}>Done</Button>
              </div>
            </div>
          </Show>
        </DialogContent>
      </Dialog>
    </div>
  );
}
