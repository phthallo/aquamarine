import { createSignal, Show } from "solid-js";
import type { Store } from "../../store";
import type { Unsendable } from "../../store/saved";
import { ApiError } from "../../api";
import { Button } from "~/ui/button";
import { FormActions } from "~/ui/form-actions";
import { Dialog, DialogContent, DialogDescription, DialogTitle, openDialog } from "~/ui/dialog";
import { errorText } from "../../notify";
import { shortList } from "../takedown";
import { alsoDeleted, unopenedKeys } from "../confirm";
import { originOf, signInLink } from "../gate";
import { DangerRow } from "./row";

// The last row of Sign-in and devices.
export function DeleteAccount(props: { store: Store }) {
  return <DangerRow label="Delete my account" onClick={() => deleteAccount(props.store)} />;
}

// Asks for a code emailed to the person's address, then deletes the
// account with it. The server checks the code before anything else, and a
// refusal after that (a workspace with other members, published pages)
// leaves the code unused, so the same code is sent again.
function deleteAccount(store: Store) {
  return openDialog<void>((close) => {
    const [email, setEmail] = createSignal<string | null>(null);
    const [pending, setPending] = createSignal<string | null>(null);
    const [code, setCode] = createSignal("");
    const [error, setError] = createSignal("");
    // Set once the server said which published pages go offline.
    const [takedown, setTakedown] = createSignal<string | null>(null);
    // Set once the server said other members' devices haven't opened a key yet.
    const [unopened, setUnopened] = createSignal<string | null>(null);
    // Read again after a refusal, as opening a workspace can find more.
    const [unsendable, setUnsendable] = createSignal<Unsendable>();
    const findUnsendable = () => store.unsendable(true).then(setUnsendable);
    void findUnsendable();
    const [busy, setBusy] = createSignal(false);
    let cancel: HTMLButtonElement | undefined;
    // The last code request was refused (429).
    const [refused, setRefused] = createSignal(false);
    const label = () => !pending() ? "Link from the email" : refused() ? "Code or link from the email" : `Code sent to ${email()}`;

    async function run(action: () => Promise<void>) {
      if (busy()) return;
      setBusy(true);
      setError("");
      try {
        await action();
      } catch (e) {
        setError(errorText(e));
      } finally {
        setBusy(false);
      }
    }

    const sendCode = () => run(async () => {
      const address = email() ?? (await store.api.members()).members.find((m) => m.you)?.email_address;
      if (!address) throw new Error("Your email address could not be read. Try again.");
      setEmail(address);
      // A refused request keeps the token of the code sent before. With no
      // token, the link in an email sent earlier still proves the address.
      try {
        setPending((await store.requestCode(address)).pending);
        setRefused(false);
      } catch (e) {
        if (e instanceof ApiError && e.status === 429) setRefused(true);
        throw e;
      }
    });

    const confirmDelete = () => run(async () => {
      const typed = code().trim();
      if (!typed) throw new Error(pending() ? "Enter the code from the email." : "Paste the link from the email.");
      const link = signInLink(typed);
      if (!link && !pending()) throw new Error("Paste the link from the email, not the code.");
      if (link && link.origin !== originOf(store.server)) throw new Error("That link is for another server.");
      try {
        await store.deleteAccount(link?.code ?? typed, link?.proof ?? pending()!, { takedown: takedown() != null, unopenedKeys: unopened() != null }, unsendable());
        close();
      } catch (e) {
        await findUnsendable();
        const keys = unopenedKeys(e);
        if (keys) {
          setUnopened(keys);
          cancel?.focus();
          return;
        }
        if (!(e instanceof ApiError && e.status === 409 && Array.isArray(e.data?.publications))) throw e;
        const urls: string[] = e.data.publications.map((p: { url: string }) => p.url);
        setTakedown(`${urls.length === 1 ? "1 published page goes" : `${urls.length} published pages go`} offline permanently: ${shortList(urls)}.`);
      }
    });

    return (
      <Dialog open onOpenChange={(next) => { if (!next && !busy()) close(); }}>
        <DialogContent class="confirm" closeButton={false}>
          <DialogTitle>Delete your account?</DialogTitle>
          <DialogDescription>
            Your profile, sign-ins, passkeys and AI settings are deleted, with every workspace you own alone and everything in it. You leave your other workspaces; what you added there stays. <span role="status"><Show when={unsendable()}>{(u) => alsoDeleted(u())}</Show></span>
          </DialogDescription>
          <Show when={pending() || refused()} fallback={
            <>
              <Show when={error()}><p class="error" role="alert">{error()}</p></Show>
              <FormActions submit={busy() ? "Sending" : "Email me a code"} disabled={busy()} onSubmit={() => void sendCode()} onCancel={() => close()} />
            </>
          }>
            {/* Once the server warned of keys left unopened, Enter no longer deletes. */}
            <form class="stack" onSubmit={(e) => { e.preventDefault(); if (!unopened()) void confirmDelete(); }}>
              <label class="stack tight">
                <span>{label()}</span>
                <input type="text" autocomplete="one-time-code" spellcheck={false} value={code()} onInput={(e) => setCode(e.currentTarget.value)} />
              </label>
              <Show when={takedown()}><p>{takedown()}</p></Show>
              <Show when={unopened()}><p role="alert">{unopened()}</p></Show>
              <Show when={error()}><p class="error" role="alert">{error()}</p></Show>
              {/* After that warning, going ahead is the quiet choice, as in confirm's quiet dialogs. */}
              <FormActions submit={busy() ? "Deleting" : unopened() ? "Delete anyway" : "Delete account"} variant={unopened() ? "danger-quiet" : "destructive"} disabled={busy() || !code().trim()}
                onSubmit={unopened() ? () => void confirmDelete() : undefined} cancelRef={(el) => { cancel = el; }} onCancel={() => close()}
                start={<Button variant="ghost" size="sm" onClick={sendCode} disabled={busy()}>Send a new code</Button>} />
            </form>
          </Show>
        </DialogContent>
      </Dialog>
    );
  });
}
