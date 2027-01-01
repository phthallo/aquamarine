import { Api, ApiError, SERVER_ADDRESS_FORMAT, serverAddress, type SignInResult } from "../api";
import type { Account, Me } from "../types";
import type { WebSignInProvider, WebSignInStart } from "../types";
import { TO_RUN } from "../capture";
import { forgetKeyAnswers, forgetKeys } from "../collection_keys";
import { forgetLinkIndex } from "../link_index";
import { outboxDb } from "../outbox_db";
import { inTauri } from "../platform";
import { forgetOfflinePages } from "../offline_shell";
import { PUSH_ACCOUNT } from "../push_state";
import { clearNote, clearUndo } from "../notify";
import { dropFiles, keptDrafts, keptWhere, uploadLock } from "../upload_queue";
import { SYNC_EVERY, FOCUSED_SYNC_EVERY, REFRESH_EVERY, RECENT_WORKSPACES, COPY, COPY_FORGOTTEN, type CopyForgotten, TAB_LOCK, baseOf, UNKNOWN_PERSON, lastPerson, webLocks, keptEntries, type Leave, HOLD_WAIT, SEND_WAIT, KEYCHAIN_TRIES, KEYCHAIN_LOCKED, within, keychain } from "./shared";
import { notAdded } from "../box_entries";
import { sameWindow, windowNames, type SilentWindow } from "../silent_windows";
import { StoreSaved, unsentIn, type Unsendable } from "./saved";

const BROWSER_SIGN_IN = "browser_sign_in";
const refuseFiles = (n = 0) => { if (n) throw new Error(`${n === 1 ? "1 file hasn't" : `${n} files haven't`} uploaded yet. Try again once ${n === 1 ? "it has, or discard it" : "they have, or discard them"}.`); };
const NOTHING: Unsendable = { drafts: [], files: [], entries: [], changes: [], unchecked: [], windows: [] };
// The `server|person` whose files a sign-out, or whose changes an account
// deletion, has yet to delete, as JSON.
const FILES_TO_DROP = "files_to_drop";
const CHANGES_TO_DROP = "changes_to_drop";

interface BrowserSignIn {
  provider: WebSignInProvider;
  start: WebSignInStart;
  expires: number;
}

export abstract class StoreSession extends StoreSaved {
  // Another tab signed out, or in as someone else: this tab signs out too,
  // keeping its unsent writes for the same person's next sign-in. Another
  // tab's switch of workspace changes nothing here.
  protected tokenChanged(e: StorageEvent) {
    if (e.storageArea !== this.storage) return;
    if (this._keychainToken !== undefined) return void this.keychainChanged(e.key, e.newValue);
    if ((e.key !== "token" && e.key !== null) || !this._token || this.read("token") === this._token) return;
    void this.leave("token", () => {
      this.dropSession();
      this.changed();
    });
  }

  // Desktop: the main window and the launcher share the token in the
  // keychain, which tells neither of a change. `session_ended` tells the
  // other window of a sign-out, and `account` of the next sign-in. That
  // sign-in may have cleared `session_ended` again before this window hears.
  protected async keychainChanged(key: string | null, value: string | null) {
    if (key === "session_ended" && value && (this._keychainToken || this.keychainLocked)) {
      // Nothing shared is this window's to clear: the next session may be there already.
      this._keychainToken = null;
      this.keychainOpened();
      await this.leave("token", () => {
        this.dropSession();
        this.changed();
      });
    } else if (key === "account" && this.read(key) && !this.read("session_ended") && this._keychainToken === null && !this.keychainLocked) {
      await this._leaving;
      await this.takeKeychainToken(1);
      const account = this.read(key);
      if (this._keychainToken && account) this.chooseWorkspace(account);
      else this.changed();
    }
  }

  // The last session on this device ended with a sign-out, and not by itself.
  get signedOut() { return this.read("session_ended") === "signout"; }

  protected begin() {
    // A copy here with no session is from one that ended without a sign-out.
    // The next sign-in says whose it may be (finishSignIn).
    if (this.signedIn) this.restore();
    // Signed out, possibly in a tab that no longer held storage's session:
    // no token stored. A keychain that could not be read says nothing.
    const ended = inTauri() ? this._keychainToken === null : !this.signedIn;
    if (ended) forgetKeyAnswers(this);
    // Not while someone unknown is signed in: the files may be theirs.
    if (ended || this.person) {
      for (const place of this.placesToDrop(FILES_TO_DROP)) {
        const [server, person] = place.split("|");
        void this.dropPersonFiles(server, person);
      }
      for (const place of this.placesToDrop(CHANGES_TO_DROP)) {
        const [server, person] = place.split("|");
        void this.dropPersonChanges(server, person, true);
      }
    }
    if (this.signedIn && this.hasWorkspace) {
      if (this._snapshot) void this.openSaved();
      this.start();
    }
  }

  // Unsent changes are kept, however old, while their workspace is still
  // this person's. Once the server's workspace list for the person leaves
  // one out (they left or were removed, or it was deleted), the outboxes
  // and capture lists kept for it on this device go, and the loss is said
  // once per workspace. Other people's and other servers' are left alone.
  protected dropLeftWorkspaces(me: Me, known: Account[]) {
    const server = this.server;
    const user = me.user?.id;
    if (!server || !user) return;
    const mine = new Set(me.accounts.map((a) => a.id));
    // The open workspace's own are left to leaveIfGone, which also stops
    // the writes still in memory.
    if (this.accountId) mine.add(this.accountId);
    // Another person's on this server have no session here any more: their
    // sign-out ran in a tab that no longer held storage's session, so it
    // left them.
    const current = this.sessionCurrent;
    forgetKeyAnswers(this, (slot) => {
      const [s, account, person] = slot.split("|");
      return s === server && (person === user ? !mine.has(account) : current);
    });
    // In the outbox chain, so two answers close together, or a leave that
    // already dropped them, do not drop and report the same writes twice.
    this._outboxWrites = this._outboxWrites.then(async () => {
      const lost = new Map<string, number>();
      const names = new Map(known.map((a) => [a.id, a.name]));
      const held = this.held;
      const heldAccount = held?.key.split("|")[1];
      if (held && heldAccount && !names.get(heldAccount)) names.set(heldAccount, held.workspace);
      // Another open tab's own outbox is left to that tab, whose list may be newer.
      const open = new Set(((await webLocks()?.query())?.held ?? []).map((l) => l.name));
      open.delete(TAB_LOCK + this._tab);
      const keys = await this._outboxDb.keys();
      for (const key of keys) {
        const [s, account, person, tab] = key.split("|");
        if (s !== server || !account || mine.has(account) || !this.keptFor(server, account, person, user)) continue;
        if (tab?.startsWith("tab-") && open.has(TAB_LOCK + tab.slice("tab-".length))) continue;
        lost.set(account, (lost.get(account) ?? 0) + (unsentIn(await this._outboxDb.read(key)) ?? 0));
        await this.dropOutboxes((k) => k === key || k === baseOf(key), (k) => k === key);
      }
      // So are the files another tab is sending.
      const left = (s: string, account: string, person: string, id: string) => s === server && person === user && !mine.has(account) && !open.has(uploadLock(id));
      try {
        const files = await keptWhere(left);
        const { words, files: inBoxes, accounts } = await keptDrafts(left);
        if (files.length + words.length + inBoxes.length) await dropFiles(left);
        for (const account of [...files.map((f) => f.account), ...accounts]) lost.set(account, (lost.get(account) ?? 0) + 1);
      } catch (e) {
        console.warn("Files not uploaded yet for a workspace you left could not be cleared", e);
      }
      for (const [account, count] of lost) {
        if (this.unknownIsMine(`${server}|${account}|${user}`)) this.write(lastPerson(server, account), null);
        if (count > 0) this.saidDropped(count, names.get(account) ?? "");
      }
    }).catch((e) => {
      console.warn("Unsent changes for a workspace you left could not be cleared", e);
    });
    void this.phone?.drop(server, user, [...mine]).then((lost) => {
      for (const [account, count] of Object.entries(lost)) this.saidDropped(count, known.find((a) => a.id === account)?.name ?? "");
    });
  }

  protected saidDropped(count: number, name: string) {
    const changes = count === 1 ? "1 unsent change" : `${count} unsent changes`;
    this.dispatchEvent(new CustomEvent("refused", { detail: `${changes} for ${name || "a workspace"} ${count === 1 ? "was" : "were"} dropped because you no longer have access.` }));
  }

  // Drops the outboxes and lists whose key `matches`, and what is on record as
  // held for a sign-in when its key does (`heldMatches`).
  protected async dropOutboxes(heldMatches: (key: string) => boolean, matches = heldMatches) {
    const held = this.held;
    if (held && heldMatches(held.key)) this.write("held_writes", null);
    for (const key of this._unkept.keys()) if (matches(key)) this._unkept.delete(key);
    // IndexedDB may have recovered since this session couldn't read it.
    for (const db of this._outboxUnread ? [this._outboxDb, outboxDb(this.storage)] : [this._outboxDb]) {
      for (const key of await db.keys()) if (matches(key)) await db.write(key, null);
    }
  }

  // The writes a session that ended left unsent, and the workspace they go
  // to once the same person opens it again.
  protected get held(): { count: number; key: string; workspace: string } | null {
    try {
      const held = JSON.parse(this.read("held_writes") || "null");
      return held && typeof held.key === "string" ? held : null;
    } catch {
      return null;
    }
  }
  // Writes kept before the person was known count only while a sign-in can
  // still take them (`unknownIsMine`): a person is on record, or the
  // session that kept them is. Its mark goes with the session.
  get heldWrites() {
    const held = this.held;
    if (!held) return 0;
    const [server, account, person] = held.key.split("|");
    if (person !== UNKNOWN_PERSON) return held.count;
    const last = this.read(lastPerson(server, account));
    const takeable = last != null && (!last.startsWith(`${UNKNOWN_PERSON}:`) || last === `${UNKNOWN_PERSON}:${this.read("session_mark")}`);
    return takeable ? held.count : 0;
  }
  get leaving() { return this._leaving; }
  get heldWorkspace() { return this.held?.workspace ?? ""; }

  // Every way off a workspace runs this, before anything of the next
  // workspace or session starts. While the server can still be reached the
  // write being sent gets its answer, so it is not kept and sent twice, and
  // capture messages being written to the note land. Then, in one step,
  // open editors queue their drafts, held deletes are queued, the outbox is
  // kept under this workspace's own key, and the generation changes. A
  // sealed save that takes too long is not waited for; it finishes for this
  // outbox after the change. A workspace that is gone keeps nothing.
  // `after` runs before another leave can start. Answers how many writes
  // were left unsent.
  protected leave(reason: Leave, after?: () => void): Promise<number> {
    if (this._leaving) return this._leaving.then(() => this.leave(reason, after));
    const run = this.runLeave(reason).then((unsent) => {
      after?.();
      return unsent;
    });
    const leaving: Promise<number> = run.finally(() => { if (this._leaving === leaving) this._leaving = null; });
    this._leaving = leaving;
    return leaving;
  }

  protected async runLeave(reason: Leave): Promise<number> {
    this.stop();
    const online = reason === "switch" || reason === "signout";
    const keep = reason !== "gone";
    let sent: Promise<unknown> = Promise.resolve();
    let saved: Promise<void> | null = null;
    let key = this._outboxKey;
    let unsent = this.outbox.length;
    // A failure here must still end the workspace, or sync stays halted.
    try {
      this._flushHalted = true;
      // After a 401 the write being sent has its answer already; with the
      // token gone it may never get one.
      if (reason !== "token" && this._flushing) await within(this._flushing, online ? SEND_WAIT : HOLD_WAIT);
      const chat = this.captureChat;
      if (chat.keepsPending) {
        if (online) await within(chat.settled, HOLD_WAIT);
        chat.abandonWrites();
        if (chat.keepsPending) await within(chat.keeping, HOLD_WAIT);
      }
      if (chat.keepingReplies) await within(chat.keeping, HOLD_WAIT);
      if (keep) await within(this.keepDrafts(), HOLD_WAIT);
      // Read in first, so the save covers what was kept before. Without `me`
      // that needs the server, and there is nothing to keep yet.
      if (keep && (this.me || this.outbox.length)) await within(this.loadOutbox(), HOLD_WAIT);
      if (keep) {
        this.dispatchEvent(new Event("save-drafts"));
        sent = this.commitHolds(false, reason === "token" || reason === "unauthenticated");
      }
      unsent = this.outbox.length;
      // Not read in (the read timed out, or the person is unknown offline):
      // the writes go under a key no outbox has yet. No tab holds its lock,
      // so the next load of an outbox for the workspace takes it over.
      if (keep && this._outboxKey == null && unsent && this.server && this.accountId) {
        this._outboxKey = `${this.server}|${this.accountId}|${this.me?.user?.id ?? UNKNOWN_PERSON}|tab-${this._tab}-${crypto.randomUUID()}`;
        // No one used the workspace here before: the writes are whoever's
        // session this is. Once another window signed in, the mark is that
        // person's.
        const last = lastPerson(this.server, this.accountId);
        if (!this.me && this.sessionCurrent && this.read(last) == null) this.write(last, `${UNKNOWN_PERSON}:${this.sessionMark()}`);
      }
      key = this._outboxKey;
      saved = keep && unsent ? this.snapshot() : null;
    } catch (e) {
      console.error("Leaving the workspace", e);
    }
    this._leftAt = this._saveSeq;
    this.nextGeneration();
    // A workspace that is gone: the holds end without sending anything.
    if (!keep) this.commitHolds();
    this.clearRecords();
    // Also when another window signed out, which deleted what is kept of them.
    if (reason === "signout" || this.signedOut) this.trayDrafts.clear();
    await within(Promise.all([saved, online ? sent : null]), HOLD_WAIT);
    if (keep && reason !== "switch" && key != null) await this.holdWrites(baseOf(key), key, unsent - (this._unkept.get(key)?.length ?? 0));
    return unsent;
  }

  // Counts the writes a session that ended left on this device for the
  // workspace and person `base`, in every tab's outbox, for the next
  // sign-in. `unsent` and `own`: this tab's, when its save may still be
  // running. Not over another person's session.
  protected async holdWrites(base: string, own?: string, unsent = 0) {
    let count = unsent;
    const held = this.held;
    const workspace = held?.key === base ? held.workspace : this.workspaceName;
    try {
      for (const k of await this._outboxDb.keys()) {
        if (k !== own && (k === base || k.startsWith(`${base}|tab-`))) count += keptEntries(await this._outboxDb.read(k))?.length ?? 0;
      }
    } catch { /* counted from this tab's alone */ }
    if (this.read("token") != null && !this.sessionCurrent) return;
    try {
      this.write("held_writes", count > 0 ? JSON.stringify({ count, key: base, workspace }) : null);
    } catch (e) {
      console.warn("The count of unsent changes could not be saved", e);
    }
  }

  // Text kept beside the outbox for the open workspace and person under
  // `name`, which a reload must not lose but which is not a write to send.
  // It is dropped with the outbox (dropLeftWorkspaces, forgetWorkspace),
  // which counts `captures`, or `count` where they are sealed. The key names
  // the workspace open now; callers fix it before any await, so a write
  // after a switch still lands in the workspace it belongs to.
  keptKey(name: string) {
    const user = this.me?.user?.id;
    return user && this.hasWorkspace ? `${this.server}|${this.accountId}|${user}|${name}` : null;
  }
  readKept(key: string): Promise<string | null> { return this._outboxDb.read(key); }
  writeKept(key: string, text: string | null): Promise<void> { return this._outboxDb.write(key, text); }

  // Resolves once a sign-out in progress, if any, has finished.
  whenSignedOut() { return this._signingOut ?? Promise.resolve(); }

  // The sign-in this window's token is from. `sign_in` in localStorage names
  // the latest one and is stored with the token, since a keychain that
  // refuses a write keeps an earlier token. Null for a token that a version
  // without these ids stored.
  private _signIn: string | null = null;

  // Another window may have signed out or in since.
  protected override get sessionCurrent() {
    return super.sessionCurrent && (this._keychainToken === undefined || this._signIn === this.read("sign_in"));
  }

  private keepInKeychain(token: string | null, signIn: string | null) {
    return keychain("session_token_set", { token: token && signIn ? `${token}\n${signIn}` : token });
  }

  private keychainOpened() {
    if (!this.keychainLocked) return;
    this.keychainLocked = false;
    this._api = null;
    if (this.error === KEYCHAIN_LOCKED) this.error = null;
  }

  // Reads the token from the keychain, moving one kept in localStorage there:
  // it is newer than the keychain's. A keychain that cannot be used leaves
  // the token in localStorage. A locked one is asked again before giving up.
  protected async takeKeychainToken(tries = KEYCHAIN_TRIES) {
    for (let attempt = 1; ; attempt++) {
      try {
        const [kept, from = null] = (await keychain<string | null>("session_token_get"))?.split("\n") ?? [];
        const signIn = this.read("sign_in"), moved = this.read("token");
        // While it was locked, this window showed the copy of the sign-in it opened with.
        const ended = this.keychainLocked && this._signIn !== signIn;
        if (moved) await this.keepInKeychain(moved, signIn);
        this._signIn = signIn;
        this._keychainToken = ended ? null : moved || (from === signIn && kept) || null;
        this.storage.removeItem("token");
        this.keychainOpened();
        return;
      } catch (e) {
        if ((e as { kind?: string } | null)?.kind !== "locked") {
          this._keychainToken = undefined;
          return;
        }
        if (attempt >= tries) break;
      }
    }
    // A token in localStorage still serves.
    if (this.read("token")) {
      this._keychainToken = undefined;
      return;
    }
    if (!this.keychainLocked) this._signIn = this.read("sign_in");
    this._keychainToken = null;
    this.keychainLocked = true;
    this.error = KEYCHAIN_LOCKED;
  }

  // False while the keychain stays locked; each call asks it once more. One
  // that opens without a token has ended the session: unsent writes and the
  // copy stay for the same person's next sign-in.
  protected async unlocked() {
    if (!this.keychainLocked) return true;
    await this.takeKeychainToken(1);
    if (this.keychainLocked) this.changed();
    else if (!this.signedIn) {
      // Asked twice at once, a second leave could end the next session.
      await (this._leaving ?? this.leave("token", () => {
        this.dropSession();
        this.changed();
      }));
    }
    return !this.keychainLocked && this.signedIn;
  }

  // Desktop: kept in the keychain. A keychain that fails to store it keeps
  // it in memory, so the next launch asks to sign in again.
  protected async setToken(token: string | null) {
    if (inTauri()) this.write("sign_in", (this._signIn = crypto.randomUUID()));
    if (this._keychainToken === undefined) {
      this._token = token;
      this.write("token", token);
    } else {
      this._keychainToken = token;
      await this.keepInKeychain(token, this._signIn).catch(() => {});
    }
    if (token != null) this.write("session_ended", null);
  }

  // Connection and sign-in -------------------------------------------------

  // Checks the address is an Aquamarine server and records which sign-in
  // methods it offers. Throws ApiError when it is not reachable.
  async setServer(url: string) {
    const clean = url.trim().replace(/\/+$/, "");
    if (!serverAddress(clean)) throw new ApiError(0, SERVER_ADDRESS_FORMAT);
    const info = await new Api({ server: clean, fetch: this.fetchFn }).serverInfo();
    if (info?.name !== "Aquamarine") throw new ApiError(0, "That address is not an Aquamarine server.");
    const methods = info.sign_in || {};
    this.write("signin_github", methods.github === true);
    this.write("signin_email", methods.email === true);
    this.write("signin_google", methods.google === true);
    this.write("signups_closed", info.sign_up === "closed");
    this.write("hosted_server", info.hosted === true);
    this.write("server", clean);
    this._api = null;
    this.changed();
  }

  // The server screen opens on the address left here.
  clearServer() {
    if (this.server) this.write("last_server", this.server);
    for (const key of ["server", "signin_github", "signin_email", "signin_google", "signups_closed", "hosted_server", BROWSER_SIGN_IN]) this.write(key, null);
    this._api = null;
    this.changed();
  }

  // The Google or GitHub sign-in under way in the browser. Android may end
  // the app while its tab is in front, and the app then goes on with it.
  get browserSignIn(): BrowserSignIn | null {
    const kept = this.read(BROWSER_SIGN_IN);
    if (!kept) return null;
    const signIn = JSON.parse(kept) as BrowserSignIn;
    if (signIn.expires > Date.now()) return signIn;
    this.keepBrowserSignIn(null);
    return null;
  }

  keepBrowserSignIn(signIn: BrowserSignIn | null) {
    this.write(BROWSER_SIGN_IN, signIn && JSON.stringify(signIn));
  }

  requestCode(email: string) { return this.api.requestCode(email); }

  async redeemCode(email: string, code: string, pending: string) {
    await this.finishSignIn(await this.api.redeemCode(email, code, pending, this.deviceName));
  }

  githubDeviceCode() { return this.api.githubDeviceCode(); }

  // One poll of GitHub's device flow. Signed in when the result is `done`;
  // `slow_down` means wait 5 more seconds before the next poll.
  async githubPoll(deviceCode: string) {
    return this.takeSignIn(await this.api.githubToken(deviceCode, this.deviceName));
  }

  // GitHub or Google in the system browser. Returns the page to open and the code to poll with.
  // With `returnToApp` the browser ends at the Android app's own address.
  webSignInStart(provider: WebSignInProvider, returnToApp: boolean) { return this.api.webSignInStart(provider, this.deviceName, returnToApp); }

  // One poll of the browser sign-in. Signed in when the result is `done`.
  async webSignInPoll(provider: WebSignInProvider, code: string) {
    return this.takeSignIn(await this.api.webSignInToken(provider, code));
  }

  protected async takeSignIn(result: SignInResult) {
    if (!result.token) return result.status || "pending";
    await this.finishSignIn(result);
    return "done";
  }

  // The session before may have ended without a sign-out, such as when the
  // keychain lost its token. Its copies and workspace serve only the same person.
  async finishSignIn(result: SignInResult) {
    const owner = this.copyOwner();
    const same = owner != null && owner.user.id === result.user?.id;
    if (!same) {
      this.forgetCopies();
      this.clearPerson();
      // Said before the new token is here: extensions drop their tokens
      // while no one is signed in.
      this.changed();
    }
    // The launcher may still have the last session, or show its copy while
    // the keychain is locked. setToken clears this again.
    if (inTauri() && !this.read("session_ended")) this.write("session_ended", "lost");
    await this.setToken(result.token ?? null);
    this.write("needs_profile", result.user == null);
    this.signedInAs(result.user?.id ?? null);
    this.keepBrowserSignIn(null);
    this._api = null;
    const last = this.read("account");
    if (same) {
      this.me = owner;
      this._account = null;
      this.remember("account", null);
      // Chosen again below: the change tells the launcher of the sign-in.
      this.write("account", null);
    }
    this.takeAccounts(result, last);
  }

  // The person whose copies are on this device. Null with no copies, or when
  // one is another server's, another person's or can't be read.
  protected copyOwner(): Me | null {
    let owner: Me | null = null;
    for (const key of this.storedKeys()) {
      if (key !== "snapshot" && !key.startsWith("snapshot:")) continue;
      if (!key.startsWith(`snapshot:${this.server}|`)) return null;
      let me: Me | null | undefined;
      try {
        me = JSON.parse(this.read(key) || "null")?.me;
      } catch {
        return null;
      }
      if (!me?.user?.id || (owner && owner.user.id !== me.user.id)) return null;
      owner = me;
    }
    return owner;
  }

  // First sign-in: name and timezone make the user and their first
  // workspace, named `workspace` or after them.
  async createProfile(name: string, workspace = "") {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const result = await this.api.createProfile(name, timezone, workspace);
    this.write("needs_profile", false);
    this.signedInAs(result.user?.id ?? null);
    this.takeAccounts(result);
    // The server puts a workspace the person was invited to first.
    const first = result.accounts?.[0];
    if (first && this.accounts.length > 1) this.chooseWorkspace(first.id);
  }

  async acceptInvitation(id: string) {
    const account = await this.api.acceptInvitation(id);
    this.accounts = [...this.accounts, account];
    await this.switchWorkspace(account.id);
  }

  async declineInvitation(id: string) {
    await this.api.declineInvitation(id);
    if (this.me) this.me = { ...this.me, invitations: (this.me.invitations || []).filter((i) => i.id !== id) };
    this.changed();
  }

  // In this device's time zone, not the one the person's profile was made in.
  async createWorkspace(name: string) {
    const account = await this.api.createWorkspace(name, Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    this.accounts = [...this.accounts, account];
    await this.switchWorkspace(account.id);
  }

  async renameWorkspace(name: string) {
    const id = this.accountId;
    if (!id) return;
    const account = await this.api.renameWorkspace(id, name);
    const named = <T extends { id: string }>(a: T) => (a.id === id ? { ...a, name: account.name } : a);
    this.accounts = this.accounts.map(named);
    if (this.me) this.me = { ...this.me, account: named(this.me.account), accounts: this.me.accounts.map(named) };
    this.changed();
  }

  // Deletes the current workspace and moves to another, or to the
  // workspace chooser when none is left.
  async deleteWorkspace(confirmTakedown = false) {
    const id = this.accountId;
    if (!id) return;
    await this.api.deleteWorkspace(id, confirmTakedown);
    await this.leaveWorkspace(id, this.accounts.filter((a) => a.id !== id));
  }

  // Leaving drops what is still unsent for the workspace, so it is sent
  // first and the leave refused while any is left, but for what can't be sent
  // and the person was `told` of. `all`: also what waits for the other
  // workspaces.
  protected async sendAllFirst(told: Unsendable, all = false) {
    // Twice, as more may be added while the first checks wait. Only those wait
    // for the windows that don't answer.
    const silent = await this.refuseUnsent(told, all);
    await this.refuseUnsent(told, all, silent);
  }

  // Answers the windows that didn't answer, which the person was told of.
  // `known`: the ones found so far.
  private async refuseUnsent(told: Unsendable, all: boolean, known: SilentWindow[] = []) {
    const refuseChanges = (n = 0) => { if (n) throw new Error(`${n === 1 ? "1 change hasn't" : `${n} changes haven't`} synced yet. Try again once ${n === 1 ? "it has" : "they have"}.`); };
    const unchecked = (what: string) => new Error(`This device couldn't check for ${what} yet. Restart Aquamarine to check again, or try again to delete any there are.`);
    // Open editors queue what is still on their timers.
    this.dispatchEvent(new Event("save-drafts"));
    await this.flush();
    refuseChanges(this.pending);
    // The windows first: one that doesn't answer may be why a file waits, and
    // what another one held is on the device once it isn't held.
    const { silent, unsent } = await this.refuseHeldElsewhere(all, told, known);
    const { untold, unread } = await this.refuseWaitingFiles(all, told, silent);
    const changes = await this.changesWaiting(all, silent, unsent);
    // Last: an entry that leaves the box before this is a change by then.
    const box = await this.boxWaiting(all);
    const drafts = await this.draftsKept(all).catch(() => null);
    const refused = this.phone?.refused;
    for (const [id, ids] of box.entries) {
      const n = ids.filter((entry) => !refused?.has(entry)).length;
      if (!n) continue;
      const here = id === this.accountId;
      throw new Error(`${n === 1 ? "1 entry from the phone's box isn't" : `${n} entries from the phone's box aren't`} in ${this.notesOf(id)} yet. ${here ? `Try again once ${n === 1 ? "it is" : "they are"}` : `Open that workspace to add ${n === 1 ? "it" : "them"}`}.`);
    }
    const [draft] = box.drafts;
    if (draft) throw new Error(draft === this.accountId ? "The phone's box has files you haven't saved. Save or clear them there, then try again." : `The phone's box has files for ${this.nameOf(draft)} you haven't saved. Open that workspace, then save or clear them in the box.`);
    refuseChanges(changes.waiting.get(this.accountId!));
    if (changes.entries) throw new Error(`${changes.entries === 1 ? "1 entry isn't" : `${changes.entries} entries aren't`} in your notes yet. Try again once ${changes.entries === 1 ? "it is, or discard it" : "they are, or discard them"} on Today.`);
    const [elsewhere] = changes.waiting;
    if (elsewhere) {
      const [id, n] = elsewhere;
      throw new Error(`${n === 1 ? `1 change in ${this.nameOf(id)} hasn't` : `${n} changes in ${this.nameOf(id)} haven't`} synced yet. Open that workspace to sync ${n === 1 ? "it" : "them"}.`);
    }
    if (untold) throw new Error(`${untold === 1 ? "1 file that hasn't uploaded yet is damaged. Try again to delete it" : `${untold} files that haven't uploaded yet are damaged. Try again to delete them`} too.`);
    const stuck = this.boxEntries(box.entries).filter(({ id }) => !told.entries.some((entry) => entry.id === id));
    if (stuck.length) throw new Error(`${notAdded(stuck).map(({ text }) => `${text}.`).join(" ")} Try again to delete ${stuck.length === 1 ? "it" : "them"} too.`);
    if (changes.damaged.some((key) => !told.changes.includes(key))) throw new Error("This device can't open some changes that haven't synced yet. Try again to delete them too.");
    if (drafts && [...drafts.files, ...drafts.words].some((id) => !told.drafts.includes(id))) throw new Error("You have files or texts that you haven't sent. Try again to delete them too.");
    if (unread && !told.unchecked.includes("files")) throw unchecked("files that haven't uploaded");
    if (changes.unread && !told.unchecked.includes("changes")) throw unchecked("changes that haven't synced");
    // Without another wait: what was added here during those above.
    this.dispatchEvent(new Event("save-drafts"));
    refuseChanges(this.pending);
    refuseFiles(this.attachments.uploads.filter(({ id }) => !this.attachments.unreadable.has(id)).length);
    return silent;
  }

  private nameOf(id: string) { return this.accounts.find((a) => a.id === id)?.name || "another workspace"; }

  // Answers what is refused only where the person wasn't told of it.
  private async refuseWaitingFiles(all: boolean, told: Unsendable, silent: SilentWindow[]) {
    const { waiting, locked, unconfirmed, fault, untold, unread } = await this.filesWaiting(all, told.files, silent);
    if (unconfirmed) throw new Error(`This device can't open ${unconfirmed === 1 ? "1 file that hasn't" : `${unconfirmed} files that haven't`} uploaded yet. ${fault || "Try again once you're online."}`);
    // These have no row to discard them with, and only sign-out deletes them.
    if (locked) throw new Error(`This device can't open ${locked === 1 ? "1 file that hasn't" : `${locked} files that haven't`} uploaded yet. Check that the device is approved and try again, or sign out to delete the file${locked === 1 ? "" : "s"}.`);
    refuseFiles(waiting.get(this.accountId!));
    // One workspace at a time, as the person has to open it.
    const [other] = waiting;
    if (other) {
      const [id, n] = other;
      throw new Error(`${n === 1 ? `1 file in ${this.nameOf(id)} hasn't` : `${n} files in ${this.nameOf(id)} haven't`} uploaded yet. Open that workspace to upload or discard ${n === 1 ? "it" : "them"}.`);
    }
    return { untold, unread };
  }

  // Answers also the changes that only the other windows have.
  private async refuseHeldElsewhere(all: boolean, told: Unsendable, known: SilentWindow[]) {
    const { files, unsent, silent } = await this.heldElsewhere(all, known);
    const n = files.length;
    if (n) throw new Error(`Another window has ${n === 1 ? "1 file that hasn't" : `${n} files that haven't`} uploaded yet. Upload or discard ${n === 1 ? "it" : "them"} there, then try again.`);
    if (silent.some((w) => !told.windows.some(sameWindow(w)))) {
      const windows = windowNames(silent);
      const names = windows.map(({ text }) => text).join(" and ");
      const where = windows.find((w) => w.where)?.where ?? "";
      const [it, has] = inTauri() || silent.length === 1 ? ["it", "it hasn't"] : ["them", "they haven't"];
      throw new Error(`${names[0].toUpperCase()}${names.slice(1)} didn't answer. ${inTauri() ? "Restart Aquamarine to check again" : `Close ${it}, then try again`}, or try again${inTauri() ? "" : ` with ${it} open`} to delete anything ${has} synced or uploaded yet${where}.`);
    }
    return { silent, unsent };
  }

  // The person leaves the open workspace, as a member other than its owner
  // may, and moves to another or to the workspace chooser. `told`: what they
  // were told is deleted (`unsendable`).
  async leaveMembership(confirmUnopened = false, told = NOTHING) {
    const id = this.accountId;
    if (!id) return;
    await this.sendAllFirst(told);
    await this.api.leaveMembership(confirmUnopened);
    const name = this.workspaceName;
    // Made while the server answered: too late to stop, so only said.
    const unsent = await this.leaveWorkspace(id, this.accounts.filter((a) => a.id !== id));
    if (unsent) this.saidDropped(unsent, name);
  }

  // Deletes the person's account, then signs this device out. `told` as for
  // leaveMembership.
  async deleteAccount(code: string, pending: string, confirm: { takedown?: boolean; unopenedKeys?: boolean } = {}, told = NOTHING) {
    await this.sendAllFirst(told, true);
    // Read first: another tab may end the session as soon as the account is
    // gone, and sign-out then leaves the files alone.
    const { server, person } = this;
    await this.api.deleteProfile(code, pending, confirm);
    if (server && person) {
      void this.phone?.drop(server, person, []);
      await this.dropPersonFiles(server, person);
      await this.dropPersonChanges(server, person);
    }
    await this.signOut();
  }

  // Kept in FILES_TO_DROP until the files are gone, so that the next start
  // tries again.
  private dropPersonFiles(server: string, person: string) {
    this.setToDrop(FILES_TO_DROP, server, person, true);
    const dropped = dropFiles((s, _, user) => s === server && user === person).then(() => this.setToDrop(FILES_TO_DROP, server, person, false));
    return within(dropped.catch((e) => console.warn("The files not uploaded yet could not be cleared", e)), HOLD_WAIT);
  }

  // The same for a deleted account's changes, in CHANGES_TO_DROP. `later`: at a
  // later start, whose `session_mark` can be someone else's.
  private dropPersonChanges(server: string, person: string, later = false) {
    this.setToDrop(CHANGES_TO_DROP, server, person, true);
    const dropped = this._outboxWrites.then(() => this.dropOutboxes((key) => {
      const [s, account, user] = key.split("|");
      if (s !== server) return false;
      return later && user === UNKNOWN_PERSON ? this.read(lastPerson(server, account)) === person : this.keptFor(server, account, user, person);
    })).then(() => this.setToDrop(CHANGES_TO_DROP, server, person, false));
    this._outboxWrites = dropped.catch((e) => console.warn("The changes kept for a deleted account could not be cleared", e));
    return within(this._outboxWrites, HOLD_WAIT);
  }

  private setToDrop(list: string, server: string, person: string, waiting: boolean) {
    const place = `${server}|${person}`;
    const others = this.placesToDrop(list).filter((p) => p !== place);
    const places = waiting ? [...others, place] : others;
    try {
      this.write(list, places.length ? JSON.stringify(places) : null);
    } catch (e) {
      console.warn("What to clear at the next start could not be saved", e);
    }
  }

  private placesToDrop(list: string): string[] {
    try {
      const places = JSON.parse(this.read(list) || "[]");
      return Array.isArray(places) ? places : [];
    } catch {
      return [];
    }
  }

  // The person is signed in here again, so theirs are no longer to drop:
  // they may add new ones.
  protected signedInAs(id: string | null) {
    if (id && this.server) for (const list of [FILES_TO_DROP, CHANGES_TO_DROP]) this.setToDrop(list, this.server, id, false);
    this.write("signed_in_user", id);
  }

  // Moves off a workspace that is gone, to the only one left or to the
  // workspace chooser. Answers how many writes for it were dropped.
  protected async leaveWorkspace(id: string, accounts: Me["accounts"], person = this.person) {
    this.forgetWorkspace(id, person);
    const unsent = await this.leave("gone");
    this.accounts = accounts;
    this.me = null;
    this.error = null;
    this._account = null;
    this.relabelWindow();
    this.remember("account", null);
    if (this.sessionCurrent) {
      if (this.read("account") === id) this.write("account", null);
      this.forgetCopy(id);
    }
    this._api = null;
    if (this.accounts.length === 1) this.chooseWorkspace(this.accounts[0].id);
    else this.changed();
    return unsent;
  }

  // Opens the only workspace, or `last` while the person is still in it.
  takeAccounts(result: SignInResult, last: string | null = null) {
    this.accounts = result.accounts || [];
    const open = this.accounts.length === 1 ? this.accounts[0] : this.accounts.find((a) => a.id === last);
    if (open) this.chooseWorkspace(open.id);
    else this.changed();
  }

  protected get recentKey() { return `recent_workspaces:${this.server}`; }

  // Workspace ids on this server, last opened on this device first.
  recentWorkspaces(): string[] {
    try {
      const ids = JSON.parse(this.read(this.recentKey) || "[]");
      return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
    } catch { return []; }
  }

  // Opens `id` in this tab; other tabs stay where they are. The next tab
  // or start opens it too.
  chooseWorkspace(id: string) {
    this.write(this.recentKey, JSON.stringify([id, ...this.recentWorkspaces().filter((r) => r !== id)].slice(0, RECENT_WORKSPACES)));
    this._account = id;
    this.remember("account", id);
    this.openCards = this.signInPresses = null;
    if (this.sessionCurrent) this.write("account", id);
    this._cursor = 0;
    this._api = null;
    this.nextGeneration();
    this.relabelWindow();
    clearNote();
    const me = this.me;
    const accounts = this.accounts;
    this.clearRecords();
    // The copy on this device shows until the refresh lands, and a save
    // before then keeps it rather than an empty one. Only the same person's:
    // another person's would key this tab's outbox with their id.
    if (me) {
      this.restore();
      if (this.me?.user?.id !== me.user?.id) {
        this.clearRecords();
        this._cursor = 0;
        this.me = me;
        this.accounts = accounts;
      }
    }
    // With no copy here yet, the person stays known, but not the last
    // workspace's settings.
    // A workspace created a moment ago is only in `accounts`, with its name
    // and onboarded false from the create response.
    if (this.me && this.me.account.id !== id) this.me = { ...this.me, account: [...this.me.accounts, ...accounts].find((a) => a.id === id) ?? { id, name: "" } };
    if (this._snapshot) void this.openSaved();
    this.start();
  }

  // `_signingOut` is set before the first change goes out, so the web
  // app's redirect waits for the browser session to end.
  signOut(): Promise<void> {
    if (this._signingOut) return this._signingOut;
    let finish!: () => void;
    this._signingOut = new Promise((resolve) => { finish = resolve; });
    const run = (async () => {
      const api = this.api;
      const { server, person } = this;
      await this.leave("signout");
      const listed = this._outboxDb.keys().then((keys) => Promise.all(keys
        .filter((key) => key.startsWith(`${server}|`) && key.endsWith(`|${TO_RUN}`)).map((key) => this._outboxDb.write(key, null))));
      await within(listed.catch((e) => console.warn("The list of entries the AI still has to read could not be cleared", e)), HOLD_WAIT);
      // Another tab's newer session keeps its own.
      const current = this.sessionCurrent;
      const pushed = current && this.read(PUSH_ACCOUNT) != null;
      this.dropSession("signout");
      this.changed();
      if (current && server && person) await this.dropPersonFiles(server, person);
      if (pushed) await within(import("../push").then((m) => m.unsubscribe(this.store, api)), HOLD_WAIT);
      try {
        await api.signOut();
      } catch {
        // The token is dropped locally either way.
      }
      await this._tokenDropped;
      await this.endBrowserSession(server);
    })();
    const end = () => { this._signingOut = null; finish(); };
    run.then(end, end);
    return run;
  }

  // The web build is opened from the server's own pages, inside a browser
  // session that would sign the app straight back in; that session ends
  // too. The page carries the CSRF token the server wants for it.
  protected async endBrowserSession(server: string | null) {
    const csrf = typeof document === "undefined" ? null : document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content;
    if (!csrf || !server || inTauri()) return;
    await forgetOfflinePages().catch(() => {});
    try {
      await (this.fetchFn ?? fetch)(`${server}/session`, {
        method: "DELETE",
        headers: { "X-CSRF-Token": csrf, Accept: "application/json" },
        credentials: "same-origin",
        redirect: "manual"
      });
    } catch {
      // Unreachable: the session ends when it expires.
    }
    // A page asked for before the session ended can have been kept since.
    await forgetOfflinePages().catch(() => {});
  }

  // Forgets the token and every workspace's copy on this device. The
  // outbox stays, for the same person's next sign-in. Storage that holds
  // another tab's newer session is left to it.
  dropSession(ended: "signout" | "lost" = "lost") {
    if (this.sessionCurrent) {
      this.write("session_ended", ended);
      this.forgetCopies();
      this._tokenDropped = this.setToken(null);
    }
    this._token = null;
    this.keychainLocked = false;
    this._api = null;
    this.clearPerson();
  }

  // Removes what a session keeps on this device, but the outbox and the token.
  private forgetCopies() {
    for (const key of ["account", "needs_profile", "signed_in_user", "session_mark"]) this.write(key, null);
    for (const key of this.storedKeys()) if (COPY.some((p) => key === p || key.startsWith(`${p}:`))) this.write(key, null);
    this.dispatchEvent(new CustomEvent<CopyForgotten>(COPY_FORGOTTEN, { detail: null }));
    forgetKeyAnswers(this);
  }

  // Empties what this window holds of the person and their workspace.
  private clearPerson() {
    this._account = null;
    this.relabelWindow();
    this.remember("account", null);
    this.openCards = this.signInPresses = null;
    this.nextGeneration();
    this.me = null;
    this.accounts = [];
    this.clearRecords();
    forgetKeys(this)?.catch(() => {});
    forgetLinkIndex(this.store);
  }

  async switchWorkspace(id: string) {
    const from = this.accountId;
    if (from && from !== id) this.switchedFrom = { id: from, name: this.workspaceName, preferences: this.preferences };
    await this.leave("switch");
    this.chooseWorkspace(id);
  }

  // Sync -------------------------------------------------------------------

  // Whether the server's live stream is open (StoreSync).
  protected get liveUp() { return false; }

  start() {
    this.stop();
    if (typeof navigator !== "undefined" && navigator.onLine === false) this.offline = true;
    const refreshedAt = Number(this.read(this.copyKey("refreshed_at")) || 0);
    if (this.me && this.cursor > 0 && Date.now() - refreshedAt < REFRESH_EVERY) this.sync({ resume: true });
    else this.refresh();
    let last = Date.now();
    this._timer = setInterval(() => {
      const focused = typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus();
      if ((!focused || this.liveUp) && Date.now() - last < SYNC_EVERY) return;
      last = Date.now();
      this.sync();
    }, FOCUSED_SYNC_EVERY);
    globalThis.addEventListener?.("online", this._onOnline);
    globalThis.addEventListener?.("offline", this._onOffline);
  }

  // A workspace or session change: work started before it is thrown away.
  protected nextGeneration() {
    // The waiting copy is the workspace being left's, with its records.
    this.writeRecords();
    this._generation++;
    // The records are cleared next: until a sync loads them again nothing,
    // such as a workspace folder run, may take them for the workspace's.
    this.syncedAt = null;
    this._tagCursor = null;
    // Whatever waited for the last workspace's notes waits on, unanswered:
    // it would find this one's missing.
    this._notesMissing = false;
    this._notesIn = Promise.resolve();
    this._notesArrived = null;
    this.stopSyncing();
    this._flushHalted = false;
    // Undo would queue writes with the last workspace's ids.
    clearUndo();
    const again = this._refreshAgain;
    this._refreshAgain = null;
    again?.done();
  }

  // The workspace was deleted on this device or `person` lost access to it:
  // what is kept for them has nowhere to go. A save for it still running
  // writes nothing. Another person's changes and files stay: they may still
  // be a member, and dropLeftWorkspaces deletes them if not.
  protected forgetWorkspace(id: string, person: string | null) {
    const { server } = this;
    const prefix = `${server}|${id}|`;
    this._forgotten.add(prefix);
    forgetKeyAnswers(this, (slot) => slot.startsWith(prefix));
    if (!server || !person) return;
    const unknown = this.unknownIsMine(prefix + person);
    if (unknown) this.write(lastPerson(server, id), null);
    const theirs = (key: string) => {
      const [s, account, user] = key.split("|");
      return s === server && account === id && (user === person || (unknown && user === UNKNOWN_PERSON));
    };
    this.phone?.forget(server, id, person);
    for (const key of this.trayDrafts.keys()) if (theirs(key)) this.trayDrafts.delete(key);
    dropFiles((s, account, user) => s === server && account === id && user === person).catch((e) => console.warn("Files not uploaded yet for a removed workspace could not be cleared", e));
    this._outboxWrites = this._outboxWrites.then(() => this.dropOutboxes(theirs)).catch((e) => {
      console.warn("Unsent changes for a removed workspace could not be cleared", e);
    });
  }

  // Changes with every workspace or session change.
  get generation() { return this._generation; }
  // True when the workspace or session changed since `generation` was read.
  stale(generation: number) { return generation !== this._generation; }

  protected abstract moveRecords(): void;

  stop() {
    this.writeRecords();
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    if (this._retryTimer) clearTimeout(this._retryTimer.id);
    this._retryTimer = null;
    if (this._extendTimer) clearTimeout(this._extendTimer);
    this._extendTimer = null;
    this._extendAt = 0;
    // start() calls this too, and its refresh draws them.
    if (this.recordsTimer) this.moveRecords();
    globalThis.removeEventListener?.("online", this._onOnline);
    globalThis.removeEventListener?.("offline", this._onOffline);
  }
}
