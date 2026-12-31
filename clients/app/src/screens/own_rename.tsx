// Renames a collection made without an extension (extensions/own.ts), and
// changes what one of its records is called and its icon.
import { createSignal, For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { Store } from "../store";
import { hostFor } from "../extensions/hosts";
import { EditedSince, errorText, undoNote } from "../notify";
import { humanize } from "../views/generic/sources";
import { Button } from "~/ui/button";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { VIEW_ICONS } from "./nav";
import { quoted } from "./own_words";
import { Field } from "./shared_fields";
import "../styles/own_collection.css";

// The server's MAX_NAME.
const NAME_MAX = 40;
type Names = { name: string; singular: string; icon: string };
const PARTS = ["name", "singular", "icon"] as const;

export function renameCollection(store: Store, id: string) {
  const host = hostFor(store);
  const at = host?.ownCollection(id);
  if (!host || !at) return;
  const before: Names = { name: at.name, singular: at.singular, icon: at.icon };
  // Puts `to` in place of `from` in each part that changed, unless somebody
  // changed one of them since.
  const turn = (from: Partial<Names>, to: Partial<Names>, verb: "undo" | "redo") => async () => {
    await host.readOwn();
    const now = host.ownCollection(id);
    if (now && PARTS.some((part) => part in from && now[part] !== from[part])) throw new EditedSince(verb);
    await host.changeOwn(id, { ...to });
  };
  return openDialog<void>((close) => {
    const [next, setNext] = createSignal(before);
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal("");
    const set = (change: Partial<Names>) => { setNext((now) => ({ ...now, ...change })); setError(""); };
    const save = async (e: SubmitEvent) => {
      e.preventDefault();
      if (busy()) return;
      const changed = PARTS.filter((part) => next()[part].trim() !== before[part]);
      if (!changed.length) return close();
      const only = (of: Names) => Object.fromEntries(changed.map((part) => [part, of[part]])) as Partial<Names>;
      setBusy(true);
      try {
        // What another device made of it since is what Undo puts back.
        await host.readOwn();
        const was = only(host.ownCollection(id) ?? before);
        await host.changeOwn(id, only(next()));
        const now = host.ownCollection(id);
        if (now) {
          const to = only(now);
          undoNote(to.name === undefined ? `Changed ${quoted(now.name)}` : `Renamed ${quoted(was.name!)} to ${quoted(to.name)}`, turn(to, was, "undo"), turn(was, to, "redo"));
        }
        close();
      } catch (e) {
        setError(errorText(e));
      } finally {
        setBusy(false);
      }
    };
    return (
      <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
        <DialogContent class="gview-dialog">
          <DialogTitle>Rename collection</DialogTitle>
          <form class="stack tight" onSubmit={save} aria-busy={busy()}>
            <Field id="own-rename" label="Name">
              <input type="text" id="own-rename" dir="auto" autocomplete="off" maxlength={NAME_MAX} value={next().name} onInput={(e) => set({ name: e.currentTarget.value })} ref={(el) => queueMicrotask(() => el.select())} />
            </Field>
            <Field id="own-singular" label="Name of one">
              <input type="text" id="own-singular" dir="auto" autocomplete="off" maxlength={NAME_MAX} value={next().singular} onInput={(e) => set({ singular: e.currentTarget.value })} />
            </Field>
            <div class="field">
              <span class="label" id="own-icon">Icon</span>
              <div class="icon-grid own-icons" role="group" aria-labelledby="own-icon">
                <For each={Object.entries(VIEW_ICONS)}>{([name, icon]) => (
                  <button type="button" aria-label={humanize(name)} title={humanize(name)} aria-pressed={next().icon === name} onClick={() => set({ icon: name })}><Dynamic component={icon} size={16} aria-hidden="true" /></button>
                )}</For>
              </div>
            </div>
            <Show when={error()}><p class="error" role="alert">{error()}</p></Show>
            <div class="form-actions"><Button type="submit" class="end" disabled={!next().name.trim() || !next().singular.trim()}>Save</Button></div>
          </form>
        </DialogContent>
      </Dialog>
    );
  });
}
