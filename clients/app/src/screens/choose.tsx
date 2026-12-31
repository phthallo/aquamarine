import { For } from "solid-js";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";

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
