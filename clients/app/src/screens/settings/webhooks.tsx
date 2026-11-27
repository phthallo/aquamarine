import { createSignal, For, Show } from "solid-js";
import type { Store } from "../../store";
import type { Webhook } from "../../types";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { confirm } from "../confirm";
import { LoadState, Row, Secret, useLoad } from "./row";

// The server's Webhook::EVENTS.
export const WEBHOOK_EVENTS = ["task.created", "task.updated", "task.completed", "page.updated", "routine_run.finished", "focus_session.finished"];

// Outgoing webhooks of the workspace. A new webhook's secret is shown once,
// right after it is made.
export function Webhooks(props: { store: Store }) {
  const { value: loaded, setValue: setWebhooks, error, load } = useLoad(() => props.store.api.webhooks());
  const webhooks = (): Webhook[] => loaded() || [];
  const [url, setUrl] = createSignal("");
  const [events, setEvents] = createSignal<string[]>(WEBHOOK_EVENTS);
  const [secret, setSecret] = createSignal<string | null>(null);
  const api = () => props.store.api;

  const replace = (w: Webhook) => setWebhooks(webhooks().map((x) => (x.id === w.id ? w : x)));
  const hint = (w: Webhook) => [w.enabled ? null : "disabled", ...w.events].filter(Boolean).join(", ");

  async function add(e: SubmitEvent) {
    e.preventDefault();
    const ok = await attempt(async () => {
      const webhook = await api().createWebhook(url().trim(), events());
      setSecret(webhook.secret || null);
      setWebhooks([...webhooks(), webhook]);
    });
    if (ok) setUrl("");
  }

  async function remove(w: Webhook) {
    if (!(await confirm("Remove this webhook?", { body: w.url, action: "Remove", danger: true }))) return;
    if (await attempt(() => api().deleteWebhook(w.id))) setWebhooks(webhooks().filter((x) => x.id !== w.id));
  }

  return (
    <div class="group">
      <h2>Webhooks</h2>
      <Show when={secret()}>
        <Row label="New secret" hint="Sign requests with it. It is shown once." block>
          <Secret value={secret()!} />
        </Row>
      </Show>
      <Show when={!loaded()}><LoadState error={error()} retry={load} /></Show>
      <For each={webhooks()}>{(w) => (
        <Row label={w.url} hint={hint(w)}>
          <div class="row">
            <Button size="sm" variant="outline" onClick={() => attempt(async () => replace(await api().updateWebhook(w.id, { enabled: !w.enabled })))}>
              {w.enabled ? "Disable" : "Enable"}
            </Button>
            <Button size="sm" variant="destructive" onClick={() => remove(w)}>Remove</Button>
          </div>
        </Row>
      )}</For>
      <form class="row block" onSubmit={add}>
        <div>
          <label for="webhook-url">New webhook</label>
          <div class="hint">Each event is sent as a signed JSON POST.</div>
        </div>
        <input type="url" id="webhook-url" required value={url()} placeholder="https://hooks.yourserver.com/aquamarine" onInput={(e) => setUrl(e.currentTarget.value)} />
        <div class="choices" role="group" aria-label="Events">
          <For each={WEBHOOK_EVENTS}>{(event) => (
            <label>
              <input
                type="checkbox"
                checked={events().includes(event)}
                onChange={(e) => setEvents(e.currentTarget.checked ? [...events(), event] : events().filter((x) => x !== event))}
              />
              {event}
            </label>
          )}</For>
        </div>
        <div class="form-actions"><Button size="sm" type="submit">Add webhook</Button></div>
      </form>
    </div>
  );
}
