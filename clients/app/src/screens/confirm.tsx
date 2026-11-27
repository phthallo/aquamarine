import { Show } from "solid-js";
import { render } from "solid-js/web";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "~/ui/dialog";
import { Button } from "~/ui/button";

export interface ConfirmOptions {
  body?: string;
  action?: string;
  danger?: boolean;
}

// Leaving a workspace forgets the writes it has not sent yet, so with any
// waiting this asks first. Resolves true when there are none.
export async function confirmLeave(store: { pending: number }, action: string): Promise<boolean> {
  const n = store.pending;
  if (!n) return true;
  return confirm(`${n === 1 ? "1 change hasn't" : `${n} changes haven't`} synced yet`, {
    body: `Leaving this workspace now discards ${n === 1 ? "it" : "them"}.`, action, danger: true
  });
}

// For an editor dialog: `touched` goes on its input and change events, and
// `dismiss` runs when Escape, the backdrop or the close button asks to close
// it. Once something was typed or picked, dismissing asks first.
export function unsavedGuard(close: () => void) {
  let dirty = false;
  let asking = false;
  return {
    touched: () => { dirty = true; },
    async dismiss() {
      if (asking) return;
      if (!dirty) return close();
      asking = true;
      const discard = await confirm("Discard changes?", { action: "Discard", danger: true });
      asking = false;
      if (discard) close();
    }
  };
}

// Asks before something that cannot be undone. Resolves true when the
// action was chosen, false when the dialog was dismissed.
export function confirm(title: string, options: ConfirmOptions = {}): Promise<boolean> {
  return new Promise((resolve) => {
    const dispose = render(() => {
      const close = (answer: boolean) => {
        queueMicrotask(dispose);
        resolve(answer);
      };
      let action: HTMLButtonElement | undefined;
      let cancel: HTMLButtonElement | undefined;
      // Enter must not confirm something that cannot be undone.
      const focus = (e: Event) => {
        e.preventDefault();
        (options.danger ? cancel : action)?.focus();
      };
      return (
        <Dialog open onOpenChange={(next) => { if (!next) close(false); }}>
          <DialogContent class="confirm" closeButton={false} onOpenAutoFocus={focus}>
            <DialogTitle>{title}</DialogTitle>
            <Show when={options.body}><DialogDescription>{options.body}</DialogDescription></Show>
            <div class="form-actions">
              <Button ref={action} variant={options.danger ? "destructive" : "default"} onClick={() => close(true)}>{options.action || "OK"}</Button>
              <Button ref={cancel} variant="outline" onClick={() => close(false)}>Cancel</Button>
            </div>
          </DialogContent>
        </Dialog>
      );
    }, document.createElement("div"));
  });
}
