import { createResource, createSignal, For, Match, Show, Switch } from "solid-js";
import type { Store } from "../../store";
import { keysFor } from "../../collection_keys";
import type { KeyDevice, Member } from "../../account_keys";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { confirm } from "../confirm";
import { Row } from "./row";

// The account key the end-to-end encrypted collections are wrapped to:
// setting it up, approving devices, replacing it, and checking other
// members' keys. Only the desktop app holds the whole key; a browser reads
// and writes with what an approved desktop gave it.
export function AccountKey(props: { store: Store }) {
  const keys = () => keysFor(props.store);
  const [code, setCode] = createSignal("");
  const [numbers, setNumbers] = createSignal<Record<string, string>>({});
  // The device key is made only once the person starts, since reading the
  // keychain can prompt.
  const [loaded, { refetch }] = createResource(async () => {
    try { await keys().ready(true); return true; } catch (e) { return e instanceof Error ? e.message : "Could not reach the server"; }
  });
  const run = async (action: () => Promise<unknown>) => { if (await attempt(action)) refetch(); };

  const status = () => (loaded() === true ? keys().status : null);
  const full = () => keys().desktop && status()?.state === "approved" && status()!.full;
  const others = () => (keys().identity?.devices || []).filter((d) => !d.current);
  const label = (d: KeyDevice) => d.kind === "device" ? d.name || "Device" : (d.user_agent || "Browser").slice(0, 60);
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
    const ok = await confirm(`Revoke ${label(d)}?`, {
      body: "Signs it out, replaces the account key and moves every encrypted collection to a new key, so what it kept opens nothing written later.",
      action: "Revoke", danger: true
    });
    if (ok) run(() => keys().revokeDevice(d.id));
  }

  async function showNumber(m: Member) {
    const n = await keys().safetyNumber(m.identity_id).catch(() => null);
    if (n) setNumbers({ ...numbers(), [m.identity_id]: n });
  }

  async function share(m: Member) {
    const id = memberKey(m);
    if (id) run(() => keys().shareWith(id));
  }

  return (
    <div class="group">
      <h2>Account key</h2>
      <Switch>
        <Match when={loaded.loading}><p class="muted">Loading</p></Match>
        <Match when={loaded() !== true}><p class="muted">{String(loaded() || "Could not reach the server")}</p></Match>
        <Match when={keys().lostDeviceKey}>
          <p class="muted">This session's registered key is not on this device. Sign in again to use encryption here.</p>
        </Match>
        <Match when={!status() || status()!.state === "no_device_key"}>
          <Row label="End-to-end encryption on this device" hint="Makes this device's key and checks for your account key.">
            <Button size="sm" variant="outline" onClick={() => run(() => keys().ready(true, true))}>Start</Button>
          </Row>
        </Match>
        <Match when={status()?.state === "none"}>
          <Show when={keys().desktop} fallback={<p class="muted">Set up the account key in the desktop app first.</p>}>
            <Row label="Set up the account key" hint="End-to-end encrypted collections are locked with it. You get a recovery code once; keep it somewhere safe.">
              <Button size="sm" onClick={() => run(() => keys().setUpAccountKey())}>Set up</Button>
            </Row>
          </Show>
        </Match>
        <Match when={status()?.state === "unapproved"}>
          <Row label="Approve this device" hint="Open Settings on a desktop that holds your account key and approve this device. Check that it shows the same code.">
            <div class="token">{status()?.pairing_code}</div>
          </Row>
          <Row label="">
            <Button size="sm" variant="outline" onClick={() => refetch()}>Check again</Button>
          </Row>
          <Show when={keys().desktop}>
            <Row label="Use the recovery code" hint="If no other device holds the key.">
              <form class="row" onSubmit={(e) => { e.preventDefault(); run(async () => { await keys().recover(code()); setCode(""); }); }}>
                <input type="text" value={code()} placeholder="XXXX-XXXX-…" autocomplete="off" spellcheck={false} onInput={(e) => setCode(e.currentTarget.value)} />
                <Button size="sm" type="submit">Recover</Button>
              </form>
            </Row>
            <Row label="Replace the account key" hint="Only when the key and its recovery code are both lost.">
              <Button size="sm" variant="destructive" onClick={startOver}>Replace</Button>
            </Row>
          </Show>
        </Match>
        <Match when={status()?.state === "confirm" || status()?.state === "reset"}>
          <Show when={status()?.state === "reset"}>
            <p class="muted">Your account key was replaced since this device last trusted it. Continue only if you or your own device did this.</p>
          </Show>
          <Row label="Trust the approval" hint="The device that approved this one showed this code. Continue only if they match.">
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
          <Show when={keys().keychainUnavailable}>
            <p class="muted">This system has no keychain, so this device keeps its keys in app storage, where a copy of the disk can read them.</p>
          </Show>
          <Show when={(status()?.skipped || 0) > 0}>
            <p class="muted">{status()!.skipped} keys the server sent were not signed by a key this device trusts and were ignored.</p>
          </Show>
          <For each={others()}>{(d) => (
            <Row label={label(d)} hint={d.approved ? (d.signing ? "Holds the whole key" : "Reads and writes") : "Not approved"}>
              <Show when={full()}>
                <div class="row">
                  <Show when={!d.approved}>
                    <Show when={d.kind === "device"}>
                      <Button size="sm" variant="outline" onClick={() => run(() => keys().approveDevice(d.id, true))}>Approve</Button>
                    </Show>
                    <Button size="sm" variant="outline" onClick={() => run(() => keys().approveDevice(d.id, false))}>Approve to read and write</Button>
                  </Show>
                  <Show when={d.approved}>
                    <Button size="sm" variant="destructive" onClick={() => revoke(d)}>Revoke</Button>
                  </Show>
                </div>
              </Show>
            </Row>
          )}</For>
          <Show when={keys().identity?.members.length}>
            <h2 style={{ "margin-top": "16px" }}>Members' keys</h2>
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
        </Match>
      </Switch>
    </div>
  );
}
