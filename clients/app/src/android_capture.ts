// The page's side of the phone's capture box (CaptureActivity.kt), which
// stores text while the app is closed. The page tells it which workspace the
// text is for, takes what waits for the open workspace into its notes, and
// deletes what belongs to a workspace the person can no longer open.
import type { PhoneEntry } from "./capture";
import { einkOn, onDisplayChange } from "./eink";
import { notice } from "./notify";
import type { Store } from "./store";
import { notesSealed } from "./suggest_setting";

export interface PhoneCaptures {
  // Deletes this person's text for every workspace not in `accounts`.
  // Answers how many entries went, by workspace.
  drop(server: string, user: string, accounts: string[]): Promise<Record<string, number>>;
  // Deletes everyone's text for a workspace.
  forget(server: string, account: string): void;
}

// CaptureStore.kt `answer`. `ask` numbers a message that wants an answer.
type Message =
  // Without `account` nobody is signed in, or with `signed_in` no workspace is open.
  | { do: "target"; eink: boolean; signed_in?: true; server?: string; account?: string; user?: string; name?: string; several?: boolean; encrypted?: boolean }
  | { do: "take"; server: string; account: string; user: string }
  | { do: "taken"; id: string }
  | { do: "drop"; server: string; user: string; accounts: string[] }
  | { do: "forget"; server: string; account: string };
type Taken = { entries?: PhoneEntry[]; lost?: number };

// The first use of the phone's Keystore after a start can take seconds.
const ANSWER_WAIT = 20_000;

export function watchCapture(store: Store) {
  const box = window.aquamarineCapture;
  if (!box) return;
  const waiting = new Map<number, (answer: object) => void>();
  let asked = 0;
  const send = (message: Message, ask?: number) => box.postMessage(JSON.stringify({ ...message, ask }));
  // Empty when no answer came.
  const ask = <T extends object>(message: Message) => new Promise<T>((resolve) => {
    const id = ++asked;
    const done = (answer: object) => {
      clearTimeout(timer);
      waiting.delete(id);
      resolve(answer as T);
    };
    const timer = setTimeout(done, ANSWER_WAIT, {});
    waiting.set(id, done);
    send(message, id);
  });

  store.phone = {
    drop: (server, user, accounts) => ask({ do: "drop", server, user, accounts }),
    forget: (server, account) => send({ do: "forget", server, account })
  };

  // The box opens for the workspace that was open here last.
  let target = "";
  const tell = async () => {
    const generation = store.generation;
    const { server, me, accountId } = store;
    let message: Message = { do: "target", eink: einkOn() };
    if (store.signedIn && !store.hasWorkspace) message = { ...message, signed_in: true };
    else if (store.signedIn) {
      // Still loading: the box keeps the workspace it has.
      if (!server || !me?.user || me.account.id !== accountId) return;
      const encrypted = await notesSealed(store).catch(() => true);
      if (store.stale(generation)) return;
      message = { ...message, server, account: me.account.id, user: me.user.id, name: store.workspaceName, several: store.accounts.length > 1, encrypted };
    }
    const next = JSON.stringify(message);
    if (next === target) return;
    target = next;
    send(message);
  };

  let looking = false;
  // Something may wait on the phone: at the start, after a switch, when the
  // app comes to the front, and while an entry could not be written.
  let wanted = true;
  let generation = store.generation;
  // The sync, or being offline, at the last look. An entry that can't be
  // written is tried again after the next sync, not at every change.
  let tried: Date | "offline" | null = null;
  const said = new Set<string>();

  const look = async () => {
    const { server, me, accountId } = store;
    // Today's date comes with a sync. Offline, the last one known has to do.
    const moment = store.offline ? "offline" : store.syncedAt;
    if (looking || !wanted || !moment || moment === tried) return;
    if (!store.signedIn || !server || !me?.user || me.account.id !== accountId || !store.today) return;
    looking = true;
    wanted = false;
    tried = moment;
    const started = store.generation;
    try {
      const { entries, lost } = await ask<Taken>({ do: "take", server, account: me.account.id, user: me.user.id });
      if (!entries) {
        wanted = true;
        return;
      }
      if (lost) notice({ kind: "failed", text: lost === 1 ? "A note written in the phone's box couldn't be read and is lost" : `${lost} notes written in the phone's box couldn't be read and are lost` });
      if (!entries.length || store.stale(started)) return;
      let stored = 0;
      const refused = await store.captureChat.takeIn(entries, (id) => {
        stored++;
        send({ do: "taken", id });
      });
      if (store.stale(started)) return;
      if (stored < entries.length) wanted = true;
      if (refused && !said.has(refused)) {
        said.add(refused);
        notice({ kind: "failed", text: `Text from the phone's box is not in your notes yet. ${refused}` });
      }
    } catch (e) {
      console.warn("Text from the phone's box could not be taken in", e);
      wanted = true;
    } finally {
      looking = false;
      // A switch or a nudge while this one ran.
      check();
    }
  };

  const check = () => {
    if (store.generation !== generation) {
      generation = store.generation;
      wanted = true;
      tried = null;
      said.clear();
    }
    void tell();
    void look();
  };

  box.onmessage = ({ data }) => {
    const { ask: id, answer, look: nudged } = JSON.parse(data) as { ask?: number; answer?: object; look?: boolean };
    if (id != null) waiting.get(id)?.(answer ?? {});
    if (!nudged) return;
    wanted = true;
    tried = null;
    void look();
  };
  store.subscribe(check);
  onDisplayChange(() => void tell());
  check();
}
