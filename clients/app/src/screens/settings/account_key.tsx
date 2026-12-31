import { createResource, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js";
import type { Store } from "../../store";
import { CORE, keysFor, LOST_DEVICE_KEY } from "../../collection_keys";
import type { KeyDevice, Member } from "../../account_keys";
import { UNREACHABLE } from "../../api";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { confirm } from "../confirm";
import { LoadState, Row } from "./row";
import { collectionHint, FALLBACK_NOTICE, ServerKeyCopies } from "./workflow_keys";
import type { WorkflowKeyEntry } from "../../types";

type CoreCollection = "pages" | "calendar_events";
const CORE_COLLECTIONS: { collection: CoreCollection; label: string; body: string }[] = [
  { collection: "pages", label: "Notes",
    body: "Titles and bodies are encrypted on this device. So are attachments' names, types and contents; ones added before are uploaded again encrypted and their plain copies deleted. The server still sees each note's tags, category, date, icon, folder and when it changed, and each attachment's size. The server can no longer search inside notes or export them as a zip, and publishing a note sends its text from this device. Tasks made from note text stay readable to the server." },
  { collection: "calendar_events", label: "Calendar event text",
    body: "Titles, locations, meeting links, descriptions and linked records of events made in Aquamarine are encrypted on this device. Times, time zones and repeat rules stay readable. Events from connected calendars stay as they are." }
];

// The account key the end-to-end encrypted collections are wrapped to:
// setting it up, approving devices, replacing it, and checking other
// members' keys. Only the desktop app holds the whole key; a browser reads
// and writes with what an approved desktop gave it.
export function AccountKey(props: { store: Store; copies: WorkflowKeyEntry[]; onCopiesChange: () => void }) {
  const keys = () => keysFor(props.store);
  const [numbers, setNumbers] = createSignal<Record<string, string>>({});
  // The device key is made only once the person starts, since reading the
  // keychain can prompt.
  const [loaded, { refetch }] = createResource(async () => {
    try { await keys().ready(true); return true; } catch (e) { return e instanceof Error ? e.message : UNREACHABLE; }
  });
  const run = async (action: () => Promise<unknown>) => { if (await attempt(action)) refetch(); };
  // Reading the keychain waits, with no time limit, for the system to unlock it.
  const [waiting, setWaiting] = createSignal(false);
  async function start() {
    const slow = setTimeout(() => setWaiting(true), 1500);
    try { await run(() => keys().ready(true, true)); } finally { clearTimeout(slow); setWaiting(false); }
  }

  const status = () => (loaded() === true ? keys().status : null);
  const full = () => keys().desktop && status()?.state === "approved" && status()!.full;
  const others = () => (keys().identity?.devices || []).filter((d) => !d.current);
  const label = (d: KeyDevice) => d.kind === "browser" ? (d.user_agent || "Browser").slice(0, 60) : d.name || (d.kind === "runner" ? "Runner" : "Device");
  const keyHint = (d: KeyDevice) => {
    if (d.kind === "runner") return d.approved ? "Runner, holds only the decrypting half" : "Runner, not approved";
    return d.approved ? (d.signing ? "Holds the whole key" : "Reads and writes") : "Not approved";
  };
  const verified = (m: Member) => !!status()?.members.find((s) => s.identity_id === m.identity_id)?.verified;
  const memberKey = (m: Member) => m.keys.find((k) => !k.retired_at)?.id ?? null;

  async function startOver() {
    const ok = await confirm("Replace the account key?", {
      body: "Use this only if no device can open your account key and the recovery code is lost. Everything encrypted end to end becomes unreadable, and every device must be approved again.",
      action: "Replace", danger: true
    });
    if (ok) run(() => keys().setUpAccountKey());
  }

  async function revoke(d: KeyDevice) {
    const check = { label: "Also make a new recovery code", checked: false };
    const ok = await confirm(`Revoke ${label(d)}?`, {
      body: `Signs it out, replaces the account key and moves every encrypted collection to a new key. The keys it kept can't open anything written after this. ${await keys().versionsReplaced()}`,
      action: "Revoke", danger: true, check
    });
    if (ok) run(() => keys().revokeDevice(d.id, check.checked));
  }

  async function newRecoveryCode() {
    const ok = await confirm("Make a new recovery code?", {
      body: `The current code stops working. The account key is replaced and every encrypted collection moves to a new key. ${await keys().versionsReplaced()}`,
      action: "Make a new code"
    });
    if (ok) run(() => keys().newRecoveryCode());
  }

  async function showNumber(m: Member) {
    const n = await keys().safetyNumber(m.identity_id).catch(() => null);
    if (n) setNumbers({ ...numbers(), [m.identity_id]: n });
  }

  const coreHint = (collection: CoreCollection) => collectionHint(keys(), props.copies, CORE, collection, "Not end-to-end encrypted. Readable by members and by whoever runs this server");

  // Turning it on for notes turns channels off and leaves what they hold.
  const channelsStay = async () => {
    const channels = await props.store.api.get<{ last_number: number }[]>("/channels").catch(() => []);
    return channels.some((c) => c.last_number) ? " Messages in channels stay readable by the server." : "";
  };

  async function encryptCore(collection: CoreCollection, name: string, body: string) {
    const ok = await confirm(`Encrypt ${name.toLowerCase()} end to end?`, {
      body: `${collection === "pages" ? await keys().versionsMoved() : ""}${body}${collection === "pages" ? await channelsStay() : ""} Every member's account key gets the key, and MCP clients and the AI assistant need a token that carries it. ${FALLBACK_NOTICE}`,
      action: "Encrypt"
    });
    if (!ok) return;
    // Queued edits go first: the server refuses plain text once it is on.
    await props.store.flush();
    if (await attempt(() => keys().moveToNewKey(CORE, collection))) {
      refetch();
      props.store.refresh();
      if (collection === "pages") {
        await props.store.attachments.sealPlain((done, total) => setFilesSealed(done < total ? `Encrypting attachments, ${done} of ${total}` : null)).catch(() => {});
        setFilesSealed(null);
      }
    }
  }

  // The plain attachments still to be uploaded again sealed.
  const [filesSealed, setFilesSealed] = createSignal<string | null>(null);
  const files = () => ({ left: props.store.attachments.plainLeft, taken: props.store.attachments.nameTaken, unopened: props.store.attachments.notOpened });
  const [plainLeft, setPlainLeft] = createSignal(files(), { equals: (a, b) => a.left === b.left && a.taken === b.taken && a.unopened === b.unopened });
  onCleanup(props.store.attachments.watch(() => setPlainLeft(files())));
  const attachments = (n: number) => (n === 1 ? "1 attachment" : `${n} attachments`);
  const filesHint = () => {
    if (filesSealed()) return filesSealed();
    const { left, taken, unopened } = plainLeft();
    const failed = [
      taken ? `${taken === 1 ? "1 attachment wasn't" : `${taken} attachments weren't`} encrypted: another file has the same name. Rename one.` : "",
      unopened ? `${attachments(unopened)} could not be encrypted on this device.` : ""
    ].filter(Boolean);
    if (failed.length) return failed.join(" ");
    return left ? `${left === 1 ? "1 attachment is" : `${left} attachments are`} still being encrypted` : null;
  };

  async function rekeyCore(collection: CoreCollection, name: string) {
    const ok = await confirm(`Move ${name.toLowerCase()} to a new key?`, {
      body: `${collection === "pages" ? await keys().versionsMoved() : ""}Everything is re-encrypted on this device. Everyone who holds the current key gets the new one. A device or token signed out since then does not.`,
      action: "Move to a new key"
    });
    if (ok && await attempt(() => keys().moveToNewKey(CORE, collection))) refetch();
  }

  async function share(m: Member) {
    const id = memberKey(m);
    if (id) run(() => keys().shareWith(id));
  }

  return (
    <div class="group">
      <h2>Account key</h2>
      <Show when={status()?.no_keychain}>
        <p class="muted">This computer has no system keychain, so this device keeps its keys in a file in the app's data folder. Anyone with a copy of the disk can read them. Install a keychain such as GNOME Keyring or KWallet and reopen Aquamarine to move them there.</p>
      </Show>
      <Switch>
        <Match when={loaded.loading || loaded() !== true}>
          <LoadState error={loaded.loading ? null : String(loaded() || UNREACHABLE)} retry={refetch} />
        </Match>
        <Match when={keys().lostDeviceKey}>
          <p class="muted">{LOST_DEVICE_KEY}</p>
        </Match>
        <Match when={!status() || status()!.state === "no_device_key"}>
          <Row label="End-to-end encryption on this device">
            <Button size="sm" variant="outline" disabled={waiting()} onClick={start}>Start</Button>
          </Row>
          <Show when={waiting()}>
            <p class="muted">Waiting for the system keychain. Unlock it if it asks for your password. If no window appears, unlock the keychain yourself (on Linux, the "Login" keyring in your passwords app), then press Start again.</p>
          </Show>
        </Match>
        <Match when={status()?.state === "none"}>
          <Show when={keys().desktop} fallback={<p class="muted">Set up the account key in the desktop app first.</p>}>
            <Row label="Set up the account key" hint="You get a recovery code once.">
              <Button size="sm" onClick={() => run(() => keys().setUpAccountKey())}>Set up</Button>
            </Row>
          </Show>
        </Match>
        <Match when={status()?.state === "unapproved"}>
          <Row label="Approve this device" hint="A desktop holding the key approves it.">
            <div class="row">
              <div class="token">{status()?.pairing_code}</div>
              <Button size="sm" variant="outline" onClick={() => refetch()}>Check again</Button>
            </div>
          </Row>
          <Show when={keys().desktop}>
            <Row label="Use the recovery code" hint="When no other device holds the key.">
              <Button size="sm" variant="outline" onClick={() => run(() => keys().recover())}>Enter recovery code</Button>
            </Row>
            <Row label="Replace the account key" hint="Only if key and code are lost.">
              <Button size="sm" variant="danger-quiet" onClick={startOver}>Replace</Button>
            </Row>
          </Show>
        </Match>
        <Match when={status()?.state === "confirm" || status()?.state === "reset"}>
          <Show when={status()?.state === "reset"}>
            <p class="muted">Your account key was replaced since this device last trusted it. Continue only if you or your own device did this.</p>
          </Show>
          <Row label="Trust the approval" hint="Continue only if both devices show it.">
            <div class="row">
              <div class="token">{status()?.pairing_code}</div>
              <Button size="sm" onClick={() => run(() => keys().trustApproval())}>Codes match</Button>
            </div>
          </Row>
        </Match>
        <Match when={status()?.state === "approved"}>
          <p class="muted">
            {full() ? "This device holds the whole key and can approve others." : keys().desktop
              ? "This device can read and write encrypted collections. Approving devices needs one that holds the whole key."
              : "This browser can read and write encrypted collections. Approving devices and sharing keys needs the desktop app."}
          </p>
          <Show when={full()}>
            <Row label="Recovery code" hint="Replace it if it may have leaked.">
              <Button size="sm" variant="outline" onClick={newRecoveryCode}>Make a new recovery code</Button>
            </Row>
          </Show>
          <Show when={(status()?.skipped || 0) > 0}>
            <p class="muted">{status()!.skipped} keys the server sent were not signed by a key this device trusts and were ignored.</p>
          </Show>
          <For each={others()}>{(d) => (
            <Row label={label(d)} hint={keyHint(d)}>
              <Show when={full()}>
                <div class="row">
                  <Show when={!d.approved}>
                    {/* A runner gets only the decrypting half; the server refuses the signing half for it. */}
                    <Show when={d.kind === "runner"} fallback={
                      <>
                        <Show when={d.kind === "device"}>
                          <Button size="sm" variant="outline" onClick={() => run(() => keys().approveDevice(d.id, true))}>Approve</Button>
                        </Show>
                        <Button size="sm" variant="outline" onClick={() => run(() => keys().approveDevice(d.id, false))}>Approve to read and write</Button>
                      </>
                    }>
                      <Button size="sm" variant="outline" onClick={() => run(() => keys().approveDevice(d.id, false))}>Approve</Button>
                    </Show>
                  </Show>
                  <Show when={d.approved}>
                    <Button size="sm" variant="danger-quiet" onClick={() => revoke(d)}>Revoke</Button>
                  </Show>
                </div>
              </Show>
            </Row>
          )}</For>
        </Match>
      </Switch>
      {/* Shown on every device, so each member sees a key the server holds for a workflow. */}
      <Show when={loaded() === true && !keys().lostDeviceKey}>
        <h2 class="spaced">Notes and calendar</h2>
        <For each={CORE_COLLECTIONS}>{({ collection, label: name, body }) => (
          <>
            <Row label={name} hint={coreHint(collection)}>
              <Show when={full()}>
                <Show when={keys().encrypted(CORE, collection)} fallback={
                  <Button size="sm" variant="outline" onClick={() => encryptCore(collection, name, body)}>Encrypt end to end</Button>
                }>
                  <Show when={keys().holds(CORE, collection)}>
                    <Button size="sm" variant="outline" onClick={() => rekeyCore(collection, name)}>Move to a new key</Button>
                  </Show>
                </Show>
              </Show>
            </Row>
            <Show when={collection === "pages" && filesHint()}>
              <Row label="Attachments" hint={filesHint()} />
            </Show>
            <ServerKeyCopies store={props.store} extensionId={CORE} collection={collection} copies={props.copies} onChange={props.onCopiesChange} />
          </>
        )}</For>
      </Show>
      <Show when={loaded() === true && status()?.state === "approved" && keys().identity?.members.length}>
        <h2 class="spaced">Members' keys</h2>
        <p class="muted">Compare safety numbers in person or on a call before you verify. Only verified members get keys from you.</p>
        <For each={keys().identity!.members}>{(m) => (
          <Row label={m.name || m.email_address || "Member"} hint={!memberKey(m) ? "No account key yet" : verified(m) ? `Verified${numbers()[m.identity_id] ? `, ${numbers()[m.identity_id]}` : ""}` : numbers()[m.identity_id] ?? "Not verified"}>
            <Show when={full() && memberKey(m)}>
              <div class="row">
                <Show when={!numbers()[m.identity_id]}>
                  <Button size="sm" variant="outline" onClick={() => showNumber(m)}>Safety number</Button>
                </Show>
                <Show when={!verified(m)} fallback={<Button size="sm" variant="outline" onClick={() => share(m)}>Share keys</Button>}>
                  <Button size="sm" variant="outline" onClick={() => run(() => keys().verifyMember(m.identity_id))}>Verify</Button>
                </Show>
              </div>
            </Show>
          </Row>
        )}</For>
      </Show>
    </div>
  );
}
