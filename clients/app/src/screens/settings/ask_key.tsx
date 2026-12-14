import { createSignal, onMount, Show } from "solid-js";
import type { Store } from "../../store";
import type { AskSettings } from "../../types";
import { Button } from "~/ui/button";
import { attempt, note } from "../../notify";
import { confirm } from "../confirm";
import { Row } from "./row";

// The Anthropic key behind Ask. The on/off switch and the model are ordinary
// preferences; only the key goes through /settings/ask, which never returns it.
export function AskKey(props: { store: Store }) {
  const [state, setState] = createSignal<AskSettings | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [draft, setDraft] = createSignal("");
  onMount(async () => {
    try {
      setState(await props.store.api.askSettings());
    } catch (e) {
      setError((e as Error).message);
    }
  });
  async function save() {
    const key = draft().trim();
    if (!key) return;
    if (await attempt(async () => setState(await props.store.api.updateAskSettings({ ai_api_key: key })))) {
      setDraft("");
      note("Key saved");
    }
  }
  async function clear() {
    if (!(await confirm("Remove the Anthropic API key?", { body: "Search stops answering questions until a key is saved again.", action: "Remove", danger: true }))) return;
    await attempt(async () => setState(await props.store.api.updateAskSettings({ clear_key: true })));
  }
  const hint = () => {
    if (error()) return error();
    const s = state();
    if (!s) return null;
    return s.key_set ? `Saved key ending ${s.key_hint}. Only used for questions typed on the Search page.` : "Only used for questions typed on the Search page.";
  };
  return (
    <Row label="Anthropic API key" for="ask-key" hint={hint()}>
      <div class="row">
        <input type="password" id="ask-key" autocomplete="off" placeholder={state()?.key_set ? "Replace key" : "sk-ant-…"} value={draft()} onInput={(e) => setDraft(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
        <Button size="sm" variant="outline" disabled={!draft().trim()} onClick={save}>Save</Button>
        <Show when={state()?.key_set}><Button size="sm" variant="danger-quiet" onClick={clear}>Remove</Button></Show>
      </div>
    </Row>
  );
}
