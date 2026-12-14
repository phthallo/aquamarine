import { createResource, For, Show } from "solid-js";
import type { Store } from "../../store";
import { useStore } from "../../solid";
import { attempt } from "../../notify";
import { Row } from "./row";

// Which of the member's own models answers on the Search page. Blank means
// the one chosen under Models.
export function AskModel(props: { store: Store }) {
  const store = useStore(props.store);
  const [settings] = createResource(() => props.store.api.aiSettings().catch(() => null));
  const providers = () => settings()?.providers ?? [];
  const chosen = () => providers().find((p) => p.selected) ?? providers()[0];
  const picked = () => String(store().preferences.ask_model ?? "");
  const value = () => (providers().some((p) => p.id === picked()) ? picked() : "");
  return (
    <Show when={settings()}>{(s) => (
      <Show when={s().ai_enabled} fallback={<p class="group-hint">Turn on Use AI under <a href="#/settings/behaviour">Behaviour</a> to get answers.</p>}>
        <Show when={providers().length} fallback={<p class="group-hint">Set up a model under <a href="#/settings/models-and-tools/models">Models</a> to get answers.</p>}>
          <Row label="Model that answers" for="ask-model">
            <select id="ask-model" value={value()} onChange={(e) => attempt(() => props.store.updatePreferences({ ask_model: e.currentTarget.value }))}>
              <option value="">Same as Models ({chosen()?.name})</option>
              <For each={providers()}>{(p) => <option value={p.id}>{p.name} · {p.model}</option>}</For>
            </select>
          </Row>
        </Show>
      </Show>
    )}</Show>
  );
}
