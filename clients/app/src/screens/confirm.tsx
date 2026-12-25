import { createSignal, For, Show } from "solid-js";
import { Dialog, DialogContent, DialogTitle, DialogDescription, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { ApiError } from "../api";
import { notAdded } from "../box_entries";
import { windowNames } from "../silent_windows";
import type { Store } from "../store";
import type { Unsendable } from "../store/saved";

export interface ConfirmOptions {
  body?: string | undefined;
  action?: string | undefined;
  // The label of the button that dismisses it, "Cancel" by default.
  cancel?: string;
  danger?: boolean;
  // A checkbox under the body; `checked` holds its state when the dialog closes.
  check?: { label: string; checked: boolean };
  // The action stays off until this text is typed.
  typed?: string | undefined;
  // The action as plain text after Cancel, for going ahead against advice.
  quiet?: boolean;
  // Focus Cancel, as for danger, without a red action.
  focusCancel?: boolean;
}

// The server's 409 when the person leaving gave another member a key that
// member's devices have not opened yet (`members::unopened_refusal`), as
// what going ahead does.
export function unopenedKeys(e: unknown): string | null {
  if (!(e instanceof ApiError && e.status === 409 && e.data?.code === "unopened_keys")) return null;
  const n = Number(e.data.count) || 0;
  return n === 1
    ? "1 encrypted collection has a key you shared that other members haven't opened yet. If you go now, they lose access to that collection until someone shares the key again."
    : `${n || "Some"} encrypted collections have a key you shared that other members haven't opened yet. If you go now, they lose access to those collections until someone shares the key again.`;
}

// Runs `act`, and when the server answers that the person leaving would
// strand keys, asks whether to go ahead; then `act` runs again with
// `confirmUnopened` set. Resolves false when the person backs out.
export async function withUnopenedKeys(title: string, anyway: string, act: (confirmUnopened: boolean) => Promise<unknown>): Promise<boolean> {
  try {
    await act(false);
    return true;
  } catch (e) {
    const message = unopenedKeys(e);
    if (!message) throw e;
    if (!(await confirm(title, { body: message, action: anyway, quiet: true }))) return false;
    await act(true);
    return true;
  }
}

// What leaving does with what can't be sent (Store.unsendable). "" for nothing.
export function alsoDeleted({ files, entries, changes, unchecked, windows }: Unsendable): string {
  const count = ({ length: n }: string[], one: string, many: string) => (n ? [n === 1 ? one : `${n} ${many}`] : []);
  return [
    ...count(files, "1 file that hasn't uploaded yet is damaged, so it's deleted too.", "files that haven't uploaded yet are damaged, so they're deleted too."),
    ...notAdded(entries).map(({ n, text }) => `${text}, so ${n === 1 ? "it's" : "they're"} deleted too.`),
    ...(changes.length ? ["This device can't open some changes that haven't synced yet, so they're deleted too."] : []),
    ...(unchecked.includes("files") ? ["Any files that haven't uploaded yet are deleted too, as this device couldn't check for them."] : []),
    ...(unchecked.includes("changes") ? ["Any changes that haven't synced yet are deleted too, as this device couldn't check for them."] : []),
    ...windowNames(windows).map(({ n, text, where }) => `Anything ${text} ${n === 1 ? "hasn't" : "haven't"} synced or uploaded yet${where} is deleted too, as ${n === 1 ? "it" : "they"} didn't answer.`)
  ].join(" ");
}

// Files that this device couldn't keep are lost with the workspace, and every
// file not uploaded yet is lost at sign-out, so both ask first.
// Writes not yet sent stay on this device, unless it couldn't keep them, and go
// once this person opens the workspace again. Only signing out puts that off
// until the next sign-in, so only it asks about them. With nothing to ask about
// it asks `otherwise`, or resolves true without one.
export async function confirmLeave(store: { pending: number; heldFiles(signOut: boolean): number; lostBySignOut(): Promise<Lost | null> }, action: string, otherwise?: string): Promise<boolean> {
  const signOut = action === "Sign out";
  if (!signOut) return askLeave(store.heldFiles(false), 0, 0, action, otherwise);
  let lost = await store.lostBySignOut();
  if (lost && !lost.files.length && !lost.changes.length && !lost.later && !otherwise) return true;
  // Asked again only if there is more to lose than while the question was open.
  for (;;) {
    if (!(await askLeave(lost && lost.files.length, lost?.changes.length ?? 0, lost?.later ?? store.pending, action, otherwise))) return false;
    if (!lost) return true;
    const told = new Set([...lost.files, ...lost.changes]);
    lost = await store.lostBySignOut();
    if (lost && [...lost.files, ...lost.changes].every((id) => told.has(id))) return true;
  }
}

interface Lost { files: string[]; changes: string[]; later: number }

// `files` and `changes` are lost, and `n` changes are not.
async function askLeave(files: number | null, changes: number, n: number, action: string, otherwise?: string): Promise<boolean> {
  const signOut = action === "Sign out";
  const unsynced = `${n === 1 ? "1 change hasn't" : `${n} changes haven't`} synced yet`;
  const syncs = `${n === 1 ? "It syncs" : "They sync"} when you sign in again on this device.`;
  if (files !== 0 || changes) {
    const title = files === null ? "Waiting files couldn't be checked"
      : files ? `${files === 1 ? "1 file hasn't" : `${files} files haven't`} uploaded yet` : `${changes === 1 ? "1 change hasn't" : `${changes} changes haven't`} synced yet`;
    const lost = files === null ? "any files that haven't uploaded yet, and any changes that this device couldn't keep"
      : `${(files || changes) === 1 ? "it" : "them"}${files && changes ? ` and ${changes === 1 ? "1 change that hasn't" : `${changes} changes that haven't`} synced yet` : ""}`;
    return confirm(title, { body: `If you ${signOut ? "sign out" : "leave this workspace"} now, you lose ${lost}.${n ? ` ${unsynced}. ${syncs}` : ""}`, action, danger: true });
  }
  if (n) return confirm(unsynced, { body: syncs, action });
  return !otherwise || confirm(otherwise, { action, danger: true });
}

const signingOut = new WeakMap<Store, Promise<void>>();

// Signs out once confirmLeave agrees. Asked again before that is done, it
// answers with the sign-out already under way, without a second question.
export function askSignOut(store: Store, otherwise?: string): Promise<void> {
  const running = signingOut.get(store);
  if (running) return running;
  const run = (async () => {
    if (await confirmLeave(store, "Sign out", otherwise)) await store.signOut();
  })().finally(() => signingOut.delete(store));
  signingOut.set(store, run);
  return run;
}

export function SignOutButton(props: { variant: "ghost" | "outline"; signOut: () => Promise<void> }) {
  const [busy, setBusy] = createSignal(false);
  const press = async () => {
    setBusy(true);
    try { await props.signOut(); } finally { setBusy(false); }
  };
  // Not `disabled`, which would take the focus that the dialog gives back.
  return <Button size="sm" variant={props.variant} aria-disabled={busy() || undefined} onClick={press}>Sign out</Button>;
}

// For an editor dialog: `touched` goes on its input and change events, and
// `dismiss` runs when Escape, the backdrop or the close button asks to close
// it. Once something was typed or picked, dismissing asks first; an editor
// that knows what is still unsaved passes `unsaved` instead.
export function unsavedGuard(close: () => void, unsaved?: () => boolean) {
  let dirty = false;
  let asking = false;
  return {
    touched: () => { dirty = true; },
    async dismiss() {
      if (asking) return;
      if (!(unsaved ? unsaved() : dirty)) return close();
      asking = true;
      const discard = await confirm("Discard changes?", { action: "Discard", danger: true });
      asking = false;
      if (discard) close();
    }
  };
}

// Asks which of a few options an action applies to, the first one picked.
// Resolves the option chosen, or null when the dialog was dismissed.
export function choose<T extends string>(title: string, options: readonly (readonly [T, string])[], config: { action?: string; danger?: boolean } = {}): Promise<T | null> {
  return openDialog<T | null>((close) => {
    let picked = options[0][0];
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(null); }}>
        <DialogContent class="confirm" closeButton={false}>
          <DialogTitle>{title}</DialogTitle>
          <form class="stack" onSubmit={(e) => { e.preventDefault(); close(picked); }}>
            <For each={options}>{([value, label], i) => (
              <label class="row">
                <input type="radio" name="choice" value={value} checked={i() === 0} autofocus={i() === 0} onChange={() => { picked = value; }} /> {label}
              </label>
            )}</For>
            <div class="form-actions">
              <Button type="submit" variant={config.danger ? "destructive" : "default"}>{config.action || "OK"}</Button>
              <Button variant="outline" onClick={() => close(null)}>Cancel</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    );
  });
}

// Asks before something that cannot be undone. Resolves true when the
// action was chosen, false when the dialog was dismissed.
export function confirm(title: string, options: ConfirmOptions = {}): Promise<boolean> {
  return openDialog<boolean>((close) => {
    let action: HTMLButtonElement | undefined;
    let cancel: HTMLButtonElement | undefined;
    let field: HTMLInputElement | undefined;
    const [typed, setTyped] = createSignal("");
    const matches = () => options.typed == null || typed().trim() === options.typed.trim();
    // Enter must not confirm something that cannot be undone.
    const focus = (e: Event) => {
      e.preventDefault();
      (field ?? (options.danger || options.quiet || options.focusCancel ? cancel : action))?.focus();
    };
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(false); }}>
        <DialogContent class="confirm" closeButton={false} onOpenAutoFocus={focus}>
          <DialogTitle>{title}</DialogTitle>
          <Show when={options.body}><DialogDescription>{options.body}</DialogDescription></Show>
          <Show when={options.check}>{(check) => (
            <label class="row">
              <input type="checkbox" checked={check().checked} onChange={(e) => { check().checked = e.currentTarget.checked; }} /> {check().label}
            </label>
          )}</Show>
          <Show when={options.typed != null}>
            <label class="stack">
              <span>Type <strong>{options.typed}</strong> to confirm</span>
              <input ref={field} type="text" autocomplete="off" spellcheck={false} value={typed()} onInput={(e) => setTyped(e.currentTarget.value)} />
            </label>
          </Show>
          <Show when={options.quiet} fallback={
            <div class="form-actions">
              <Button ref={action} variant={options.danger ? "destructive" : "default"} disabled={!matches()} onClick={() => close(true)}>{options.action || "OK"}</Button>
              <Button ref={cancel} variant="outline" onClick={() => close(false)}>{options.cancel || "Cancel"}</Button>
            </div>
          }>
            <div class="form-actions">
              <Button ref={cancel} variant="outline" onClick={() => close(false)}>{options.cancel || "Cancel"}</Button>
              <Button ref={action} variant="danger-quiet" disabled={!matches()} onClick={() => close(true)}>{options.action || "OK"}</Button>
            </div>
          </Show>
        </DialogContent>
      </Dialog>
    );
  });
}
