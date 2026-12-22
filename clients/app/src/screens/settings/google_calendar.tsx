import { createSignal, For, Show } from "solid-js";
import type { Store } from "../../store";
import type { EarlierEvents as Counts } from "../../types";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { useConnect } from "./connections";
import { Row, useLoad } from "./row";

// The parts of the Google Calendar page that ask the server about the Google
// account. The server answers admins only.

// The calendar that is synced: one of the account's.
export function CalendarPicker(props: { store: Store; label: string; value: string; onPick: (id: string) => Promise<void>; onSignedIn: () => Promise<void> }) {
  const id = "google_calendar-calendar_id";
  const { value: found, error, load } = useLoad(() => props.store.api.googleCalendars());
  const connect = useConnect(() => Promise.all([props.onSignedIn(), load()]));
  const calendars = () => found()?.calendars ?? [];
  const writable = () => calendars().filter((c) => c.writable);
  const readOnly = () => calendars().filter((c) => !c.writable);
  const chosen = () => calendars().find((c) => c.id === props.value);
  const option = (c: { id: string; name: string }) => <option value={c.id} selected={c.id === props.value}>{c.name}</option>;
  const hint = () => {
    if (error()) return error();
    if (found()?.sign_in_again) return "Sign in again to choose a calendar";
    if (found() && !chosen()) return "Not in this Google account any more";
    return chosen()?.writable === false ? "Read only: nothing can be sent to it" : null;
  };
  async function pick(select: HTMLSelectElement) {
    await props.onPick(select.value);
    // A refused change leaves the saved calendar as it was.
    select.value = props.value;
  }
  const picker = () => (
    <select id={id} disabled={!found()} onChange={(e) => void pick(e.currentTarget)}>
      <Show when={found()} fallback={<option>Loading</option>}>
        <Show when={!chosen()}><option value={props.value} selected>{props.value}</option></Show>
        <For each={writable()}>{option}</For>
        <Show when={readOnly().length}>
          <optgroup label="Read only"><For each={readOnly()}>{option}</For></optgroup>
        </Show>
      </Show>
    </select>
  );
  return (
    <Row label={props.label} for={error() || found()?.sign_in_again ? undefined : id} hint={hint()}>
      <Show when={!error()} fallback={<Button size="sm" variant="outline" onClick={load}>Try again</Button>}>
        <Show when={!found()?.sign_in_again} fallback={<Button size="sm" variant="outline" onClick={() => connect(() => props.store.api.connect("google_calendar"))}>Sign in again</Button>}>
          {picker()}
        </Show>
      </Show>
    </Row>
  );
}

const events = (n: number) => `${n} ${n === 1 ? "event" : "events"}`;

// The events made before "Send calendar events to Google" was turned on.
export function EarlierEvents(props: { store: Store }) {
  const { value: counts, error, load } = useLoad(() => props.store.api.earlierEvents());
  const [sent, setSent] = createSignal<Counts | null>(null);
  const [sending, setSending] = createSignal(false);
  const unsendable = (c: Counts) => {
    const kinds = [c.repeating && `${c.repeating} repeating`, c.encrypted && `${c.encrypted} encrypted`].filter(Boolean);
    return kinds.length ? `${kinds.join(" and ")} can't be sent` : null;
  };
  async function send() {
    setSending(true);
    await attempt(async () => setSent(await props.store.api.sendEarlierEvents()));
    setSending(false);
  }
  return (
    <Show when={!error()} fallback={
      <Row label="Earlier events" hint={error()}><Button size="sm" variant="outline" onClick={load}>Try again</Button></Row>
    }>
      <Show when={counts()?.ready ? sent() ?? counts() : null}>{(c) => (
        <Row label="Earlier events" hint={unsendable(c())}>
          <div class="row">
            <span class="hint" role="status">{sent() ? `Sending ${events(sent()!.ready)}` : ""}</span>
            <Show when={!sent()}><Button size="sm" variant="outline" disabled={sending()} onClick={send}>Send {events(c().ready)}</Button></Show>
          </div>
        </Row>
      )}</Show>
    </Show>
  );
}
