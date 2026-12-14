import { createSignal, For, Show } from "solid-js";
import type { Store } from "../../store";
import type { Webhook } from "../../types";
import { Button } from "~/ui/button";
import { Switch, SwitchControl, SwitchThumb } from "~/ui/switch";
import { attempt } from "../../notify";
import { fmtRelative } from "../../format";
import { AddForm, MoreMenu, removeItem, Row, Secret, SettingsList, useLoad } from "./row";

// The server's Webhook::EVENTS.
export const WEBHOOK_EVENTS = [
  "task.created", "task.updated", "task.completed", "task.deleted",
  "page.created", "page.updated", "page.deleted",
  "calendar_event.created", "calendar_event.updated", "calendar_event.deleted",
  "routine_run.finished", "focus_session.finished"
];
// The events under the record they are about, each named by what happened.
const EVENT_GROUPS: [string, string[]][] = [
  ["Tasks", WEBHOOK_EVENTS.filter((e) => e.startsWith("task."))],
  ["Notes", WEBHOOK_EVENTS.filter((e) => e.startsWith("page."))],
  ["Calendar events", WEBHOOK_EVENTS.filter((e) => e.startsWith("calendar_event."))],
  ["Routines and focus", ["routine_run.finished", "focus_session.finished"]]
];
const eventLabel = (event: string) => {
  const [record, action] = event.split(".");
  return record === "routine_run" ? "Routine finished" : record === "focus_session" ? "Focus session finished" : action[0].toUpperCase() + action.slice(1);
};

// The server stores a status only when the receiving server answered.
const hint = (w: Webhook) =>
  w.last_status == null ? w.events.join(", ") : `${w.events.join(", ")}. Last answer ${w.last_status}, ${fmtRelative(w.last_delivered_at)}`;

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

  const [adding, setAdding] = createSignal(false);
  async function add(e: SubmitEvent) {
    e.preventDefault();
    const ok = await attempt(async () => {
      const webhook = await api().createWebhook(url().trim(), events());
      setSecret(webhook.secret || null);
      setWebhooks([...webhooks(), webhook]);
    });
    if (ok) { setUrl(""); setAdding(false); }
  }

  const remove = (w: Webhook) =>
    removeItem(w, setWebhooks, { title: "Remove this webhook?", body: w.url, action: "Remove" }, () => api().deleteWebhook(w.id));

  return (
    <div class="group">
      <h2>Webhooks</h2>
      <Show when={secret()}>
        <Row label="New secret" hint="It is shown once." block>
          <Secret value={secret()!} />
        </Row>
      </Show>
      <SettingsList items={loaded()} error={error()} retry={load} empty="No webhooks" label="Webhooks">{(w) => {
        // Moves at once; a failed save puts it back.
        const [enabled, setEnabled] = createSignal(w.enabled);
        const toggle = async (on: boolean) => {
          setEnabled(on);
          if (!(await attempt(async () => replace(await api().updateWebhook(w.id, { enabled: on }))))) setEnabled(w.enabled);
        };
        return (
          <Row label={w.url} hint={hint(w)}>
            <div class="row">
              <Switch checked={enabled()} onChange={toggle}><SwitchControl size="sm" label={`Send to ${w.url}`}><SwitchThumb /></SwitchControl></Switch>
              <MoreMenu label={`${w.url} actions`} actions={[{ label: "Remove", run: () => remove(w) }]} />
            </div>
          </Row>
        );
      }}</SettingsList>
      <AddForm label="Add webhook" open={adding()} onOpen={() => setAdding(true)}>
        <form class="row block" onSubmit={add}>
          <div>
            <label for="webhook-url">New webhook</label>
          </div>
          <input type="url" id="webhook-url" required value={url()} placeholder="https://hooks.yourserver.com/aquamarine" onInput={(e) => setUrl(e.currentTarget.value)} />
          <div class="webhook-events" role="group" aria-label="Events">
            <For each={EVENT_GROUPS}>{([name, group]) => (
              <div role="group" aria-label={name}>
                <span class="label">{name}</span>
                <div class="check-list">
                  <For each={group}>{(event) => (
                    <label title={event}>
                      <input
                        type="checkbox"
                        checked={events().includes(event)}
                        onChange={(e) => setEvents(e.currentTarget.checked ? [...events(), event] : events().filter((x) => x !== event))}
                      />
                      {eventLabel(event)}
                    </label>
                  )}</For>
                </div>
              </div>
            )}</For>
          </div>
          <div class="form-actions">
            <Button size="sm" type="submit">Add webhook</Button>
            <Button size="sm" variant="outline" type="button" onClick={() => setAdding(false)}>Cancel</Button>
          </div>
        </form>
      </AddForm>
    </div>
  );
}
