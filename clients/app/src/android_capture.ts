// The page's side of the phone's capture box (CaptureActivity.kt), which
// stores text while the app is closed. The page tells it which workspace the
// text is for, gives it a token to send that text with, takes what waits for
// the open workspace into its notes, and deletes what belongs to a workspace
// the person can no longer open.
import { ApiError, staysQueued } from "./api";
import { embedMarkdown, uploadError } from "./attachments";
import type { PhoneEntry } from "./capture";
import { keysFor } from "./collection_keys";
import { einkOn, onDisplayChange } from "./eink";
import { notice } from "./notify";
import type { Store } from "./store";
import type { AiSettings } from "./types";
import { agreedHosts, CAPTURE_TERMS, captureAiAgreed, notesSealed, providerEndpoint, type AiEndpoint } from "./suggest_setting";

export interface PhoneCaptures {
  // Deletes this person's text for every workspace not in `accounts`.
  // Answers how many entries went, by workspace.
  drop(server: string, user: string, accounts: string[]): Promise<Record<string, number>>;
  // Deletes this person's text for a workspace.
  forget(server: string, account: string, user: string): void;
  // What this person has in the box for `account`, or for every workspace.
  // Empty when the phone didn't answer.
  waiting(server: string, user: string, account?: string): Promise<Partial<BoxWaiting>>;
  // The entries that the server refused, or that the phone had no key to open,
  // at their last try, in any workspace.
  readonly refused: ReadonlySet<string>;
  // Text and files are being taken in. The AI starts when they are.
  readonly taking: boolean;
  // Tells the box which provider reads what it sends, from settings just read.
  reads(settings: AiSettings): void;
}

// `entries`: the ids of those that aren't in the notes yet, by workspace. A box
// that the phone has no key to open counts as one.
// `drafts`: the workspaces whose box has files that weren't saved.
export interface BoxWaiting { entries: Record<string, string[]>; drafts: string[] }

// CaptureStore.kt `answer`. `ask` numbers a message that wants an answer.
type Message =
  // Without `account` nobody is signed in, or with `signed_in` no workspace is
  // open. `reader` names the provider that reads what the box sends, and is
  // empty when the server would give it to none. Without it the box keeps the
  // one it has for this workspace. `reads`: the consent to send that provider
  // text while notes are encrypted, null without one. Left out like `reader`.
  | { do: "target"; eink: boolean; signed_in?: true; server?: string; account?: string; user?: string; name?: string; several?: boolean; encrypted?: boolean; reader?: string | undefined; reads?: Reads | null | undefined }
  | { do: "take"; server: string; account: string; user: string }
  | { do: "file"; server: string; account: string; user: string; id: string; file: string; at: number }
  | { do: "taken"; id: string }
  | { do: "drop"; server: string; user: string; accounts: string[] }
  | { do: "forget"; server: string; account: string; user: string }
  | { do: "waiting"; server: string; user: string; account: string | undefined }
  | { do: "token"; server: string; account: string; user: string; token: string };
interface Reads { host: string; terms: number }
interface PhoneFile { id: string; name: string; type: string; size: number }
type Waiting = PhoneEntry & { files?: PhoneFile[] };
// `token`: whether the phone can send entries for this workspace itself.
// `unread`: the ids of what the phone has no key to open, which may pass.
type Taken = { entries?: Waiting[]; lost?: number; unread?: string[]; token?: boolean };
// One piece of a file, base64. `gone`: the phone can never read it.
type Piece = { data?: string; last?: boolean; gone?: boolean };

// The phone didn't answer: the entry waits for the next look.
class NoAnswer extends Error {}

// The first use of the phone's Keystore after a start can take seconds.
const ANSWER_WAIT = 20_000;
// Between looks at entries that the server's AI is still reading.
const READING_WAIT = 3_000;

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

  const refusedIds = new Set<string>();
  store.phone = {
    drop: (server, user, accounts) => ask({ do: "drop", server, user, accounts }),
    forget: (server, account, user) => send({ do: "forget", server, account, user }),
    waiting: (server, user, account) => ask({ do: "waiting", server, user, account }),
    refused: refusedIds,
    get taking() { return looking; },
    reads: (settings) => {
      const provider = settings.providers.find((p) => p.selected) ?? settings.providers[0];
      const served = !!provider && !provider.local;
      reader = served ? provider.name : "";
      endpoint = served ? providerEndpoint(settings) : null;
      void tell();
    }
  };

  // Both undefined until this workspace's settings were read.
  let reader: string | undefined;
  let endpoint: AiEndpoint | null | undefined;
  // The hosts agreed to at some point since this workspace opened.
  let known: string[] = [];
  // Undefined while the box has to keep what it was told. A host taken back
  // may be the one it has, so then it doesn't wait for the settings.
  const consent = () => {
    if (!store.aiEnabled) return null;
    const hosts = agreedHosts(store, "entries");
    known = [...new Set([...known, ...hosts])];
    if (endpoint === undefined) return known.length > hosts.length ? null : undefined;
    return endpoint && captureAiAgreed(store, endpoint) ? { host: endpoint.host, terms: CAPTURE_TERMS } : null;
  };
  // The box opens for the workspace that was open here last.
  let target = "";
  // Whether the box was told of a consent for the open workspace.
  let agreed = false;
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
      const reads = encrypted ? consent() : undefined;
      message = { ...message, server, account: me.account.id, user: me.user.id, name: store.workspaceName, several: store.accounts.length > 1, encrypted, reader: store.aiEnabled && reads !== null ? reader : "", reads };
    }
    const next = JSON.stringify(message);
    if (next === target) return;
    target = next;
    send(message);
    agreed = !!message.reads;
    // The phone deletes its token with the consent, and takes none before.
    if (message.reads === null) tokenless = true;
    if (agreed && server && me?.user) giveToken({ server, account: me.account.id, user: me.user.id }, generation);
  };

  let looking = false;
  let again: ReturnType<typeof setTimeout> | undefined;
  // Something may wait on the phone: at the start, after a switch, when the
  // app comes to the front, and while an entry could not be written.
  let wanted = true;
  let generation = store.generation;
  // The sync, or being offline, at the last look. An entry that can't be
  // written is tried again after the next sync, not at every change.
  let tried: Date | "offline" | null = null;
  const said = new Set<string>();
  const sayOnce = (text: string) => {
    if (said.has(text)) return;
    said.add(text);
    notice({ kind: "failed", text });
  };

  // Uploads an entry's files. Its text is then their links and the words
  // written with them, and `lost` names the files that can never be added.
  const withFiles = async ({ files = [], ...entry }: Waiting, owner: { server: string; account: string; user: string }) => {
    const links: string[] = [];
    const lost: string[] = [];
    for (const { id, name, type } of files) {
      const added = await store.attachments.receive(id, async () => {
        const pieces: Uint8Array<ArrayBuffer>[] = [];
        for (;;) {
          const { data, last, gone } = await ask<Piece>({ do: "file", ...owner, id: entry.id, file: id, at: pieces.length });
          if (gone) return null;
          if (data == null) throw new NoAnswer("The phone didn't answer");
          pieces.push(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
          if (last) return new File(pieces, name, { type });
        }
      });
      if (added == null) lost.push(name);
      else links.push(embedMarkdown(added));
    }
    return { entry: { ...entry, text: [...links, entry.text.trim()].filter(Boolean).join("\n"), links: links.length }, lost };
  };

  // One at a time: a new token ends the one before, so the phone has to get
  // the last one that the server made.
  let giving = Promise.resolve();
  let tokenless = false;
  const giveToken = (who: { server: string; account: string; user: string }, started: number) => {
    giving = giving.then(() => makeToken(who, started));
  };
  const makeToken = async (who: { server: string; account: string; user: string }, started: number) => {
    if (!who.server.startsWith("https://")) return;
    const sealed = await notesSealed(store).catch(() => true);
    if (!tokenless || (sealed && !agreed) || store.stale(started)) return;
    tokenless = false;
    try {
      const { token } = await store.api.captureToken();
      if (!store.stale(started)) send({ do: "token", ...who, token });
    } catch (e) {
      console.warn("The phone's box has no token to send entries with", e);
      // Asked for again after the next sync, unless the server refused.
      if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500) wanted = true;
    }
  };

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
    clearTimeout(again);
    store.captureChat.phoneReading = false;
    try {
      const owner = { server, account: me.account.id, user: me.user.id };
      const { entries, lost, unread = [], token } = await ask<Taken>({ do: "take", ...owner });
      if (!entries) {
        wanted = true;
        return;
      }
      store.api.aiSettings().then((settings) => {
        if (!store.stale(started)) store.phone?.reads(settings);
      }, () => { /* the box keeps the last one it was told */ });
      if (token === false && !store.stale(started)) {
        tokenless = true;
        giveToken(owner, started);
      }
      if (lost) notice({ kind: "failed", text: lost === 1 ? "A note written in the phone's box couldn't be read and is lost" : `${lost} notes written in the phone's box couldn't be read and are lost` });
      for (const id of unread) refusedIds.add(id);
      if (unread.length) wanted = true;
      if (!entries.length || store.stale(started)) return;
      // Offline, files can't go up, and only the server knows whether it has
      // the entries the phone may have sent.
      let waits = 0;
      // Offline or while the keys load, a missing key may still arrive.
      const refuse = (id: string, lasting: boolean) => {
        if (lasting && !store.offline && keysFor(store).confirmed) refusedIds.add(id);
        else refusedIds.delete(id);
      };
      // Answers whether all of them are in the notes.
      const takeIn = async (some: PhoneEntry[]) => {
        let stored = 0;
        const lasting = new Set<string>();
        const refused = await store.captureChat.takeIn(some, (id) => {
          stored++;
          send({ do: "taken", id });
        }, (id) => lasting.add(id));
        if (store.stale(started)) return false;
        for (const { id } of some) refuse(id, lasting.has(id));
        if (stored < some.length) wanted = true;
        if (refused) sayOnce(`Text from the phone's box is not in your notes yet. ${refused}`);
        else waits += some.length - stored;
        return stored === some.length;
      };
      // Text first: it doesn't wait for the files of others to go up.
      await takeIn(entries.filter((e) => !e.files?.length));
      const shared = entries.filter((e) => e.files?.length);
      for (const [i, waiting] of shared.entries()) {
        if (store.stale(started)) return;
        if (store.offline) {
          wanted = true;
          waits += shared.length - i;
          break;
        }
        try {
          const { entry, lost } = await withFiles(waiting, owner);
          refusedIds.delete(waiting.id);
          if (store.stale(started)) return;
          if (!entry.text) send({ do: "taken", id: entry.id });
          else if (!(await takeIn([entry]))) continue;
          if (lost.length) notice({ kind: "failed", text: `Not added from the phone's box: ${lost.join(", ")}. Too large, or it can't be read.` });
        } catch (e) {
          if (store.stale(started)) return;
          refuse(waiting.id, e instanceof ApiError && !staysQueued(e));
          // Another refusal is tried again when the app next comes to the
          // front, not at every sync: each try sends the files again.
          if (e instanceof NoAnswer || (e instanceof ApiError && e.unreachable)) wanted = true;
          else sayOnce(`Files from the phone's box are not in your notes yet: ${uploadError(e)}`);
        }
      }
      if (waits && store.offline && !store.stale(started) && !said.has("offline")) {
        said.add("offline");
        notice({ kind: "warning", text: `${waits === 1 ? "1 entry" : `${waits} entries`} from the phone's box will show in your notes once you're online` });
      }
    } catch (e) {
      console.warn("Text from the phone's box could not be taken in", e);
      wanted = true;
    } finally {
      looking = false;
      if (!store.stale(started)) {
        store.captureChat.runWaiting();
        if (store.captureChat.phoneReading && !store.offline) {
          again = setTimeout(() => {
            if (store.stale(started)) return;
            tried = null;
            void look();
          }, READING_WAIT);
        }
      }
      // A switch or a nudge while this one ran.
      check();
    }
  };

  const check = () => {
    if (store.generation !== generation) {
      generation = store.generation;
      wanted = true;
      tried = null;
      reader = undefined;
      endpoint = undefined;
      known = [];
      agreed = false;
      tokenless = false;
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
