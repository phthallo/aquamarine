// The card with which an outside agent asks for more access, in Needs you and in the
// project's channel. The facts are the server's; what the agent wrote is only text.
import { createMemo, createSignal, createUniqueId, For, Show, type JSX } from "solid-js";
import { Button } from "~/ui/button";
import { WhoPicture } from "~/ui/who";
import { accessTitle, answerAccess, answeredWords, answerWords, capital, couldDo, dayWords, setOpenedAgent, stillCant, undoAccess, wish, type AccessAnswer, type AccessAnswered, type AccessCard as Card, type AccessEvent, type AccessRequest } from "../access_words";
import { attempt, errorText } from "../notify";
import { createPlace, LAST, CARD } from "../one_place";
import { WorkLead } from "../one_place_links";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import "../styles/later/extension.css";
import "../styles/change-set.css";
import "../styles/channel_cards.css";

// What differs in Needs you, which has its own line for what was decided.
interface InNeeds { nav: Nav; ref: (card: HTMLElement) => void; show: () => void; done: (text: string, undo: () => Promise<unknown>) => void }

const SETTINGS = "settings/sign-in-and-devices";
const placeKey = (id: string) => `access:${id}`;

export function openAccessSettings(nav: Nav, session: string) {
  setOpenedAgent(session);
  nav.go(SETTINGS);
}

export default function AccessCard(props: { store: Store; card: Card; need?: InNeeds }) {
  const store = useStore(props.store);
  const { need } = props;
  const titleId = createUniqueId();
  const requests = () => props.card.requests;
  const deletes = () => !!requests()[0]?.items;
  const many = () => deletes() || requests().length > 1;
  const mine = () => props.card.user_id === store().me?.user.id;
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal<string | null>(null);
  // By the version too, so that a tick is only for what the member saw.
  const [ticks, setTicks] = createSignal<Record<string, boolean>>({});
  const ticked = (key: string) => ticks()[key] ?? deletes();
  const keyOf = (r: AccessRequest) => `${r.id}/${r.version}`;
  const eventKey = (r: AccessRequest, e: AccessEvent) => `${keyOf(r)}/${e.id}`;
  const chosen = createMemo(() => (deletes() ? [] : many() ? requests().filter((r) => ticked(keyOf(r))) : requests()));
  const events = createMemo(() => { const r = requests()[0]; return (r?.items ?? []).filter((e) => ticked(eventKey(r!, e))); });

  let el!: HTMLElement;
  const [drawn, setDrawn] = createSignal<HTMLElement>();
  // On one screen only the card in Needs you has the buttons.
  const place = createPlace(need ? CARD : LAST, drawn, () => requests().map((r) => placeKey(r.id)), need?.show);
  const elsewhere = createMemo(() => {
    if (need) return undefined;
    for (const r of requests()) { const spot = place.elsewhere(placeKey(r.id)); if (spot) return { spot, id: placeKey(r.id) }; }
    return undefined;
  });
  const off = () => ({ disabled: store().offline, ...(store().offline && { title: "Needs a connection" }) });

  // One at a time. The buttons aren't disabled for it, as that takes the focus from
  // the one that was pressed.
  const send = async (answer: AccessAnswer, asked: AccessRequest[], items: AccessEvent[] = []) => {
    if (busy() || !asked.length) return;
    setBusy(true);
    setFailed(null);
    const { agent } = props.card, all = [...asked];
    try {
      const { key, until } = await answerAccess(props.store, all, answer, items.map((e) => e.id));
      need?.done(answeredWords(props.store, agent, all, answer, until, items), () => undoAccess(props.store, key));
    } catch (e) {
      setFailed(errorText(e));
      if (el.isConnected && (!document.activeElement || document.activeElement === document.body)) el.focus({ preventScroll: true });
    } finally { setBusy(false); }
  };
  const row = (key: string, main: string, under: JSX.Element) => {
    const id = createUniqueId();
    return (
      <li class="card-row">
        <label class="card-tick"><input type="checkbox" class="uc-tick" checked={ticked(key)} aria-labelledby={id} onChange={(e) => setTicks({ ...ticks(), [key]: e.currentTarget.checked })} /></label>
        <div class="card-text"><p class="card-main" id={id}>{main}</p><p>{under}</p></div>
      </li>
    );
  };
  const when = (e: AccessEvent) => {
    const at = e.starts_at;
    return [at && dayWords(props.store, at), at && !e.all_day && store().clock(at), e.repeats && "the whole series"].filter(Boolean).join(", ");
  };
  const said = (r: AccessRequest) => (
    <div class="card-row">
      <WhoPicture name={props.card.agent} agent />
      <div class="card-text"><p>{props.card.agent} wrote</p><p class="card-said" data-open="">“{r.reason}”</p></div>
    </div>
  );
  const allowed = (word: string, tail = "") => (many() && chosen().length ? `${word} ${chosen().length}${tail}` : `${word}${tail}`);
  return (
    <section class={need ? "needs-card" : "channel-card"} data-kind="access" data-need={need && ""} aria-busy={busy()} tabindex={-1} role={need ? undefined : "group"} aria-labelledby={titleId}
      ref={(card) => { el = card; setDrawn(card); need?.ref(card); }}>
      <p class="needs-question" id={titleId}>{accessTitle(props.card)}</p>
      <Show when={need}><p class="needs-why">Connected as <Button variant="link" tone="quiet" onClick={() => openAccessSettings(need!.nav, props.card.session_id)}>{props.card.agent}</Button> since {dayWords(props.store, props.card.connected_at)}</p></Show>
      <Show when={requests()[0]}>{(first) => (
        <Show when={many()} fallback={<>
          <dl class="ext-facts-list"><dt>It could</dt><dd>{couldDo(first())}</dd><dt>It still can’t</dt><dd>{stillCant(first())}</dd></dl>
          {said(first())}
        </>}>
          <ul class="card-rows">
            <Show when={first().items} fallback={<For each={requests()}>{(r) => row(keyOf(r), capital(wish(r)), <>“{r.reason}”</>)}</For>}>
              {(items) => <For each={items()}>{(e) => row(eventKey(first(), e), e.title || "Untitled", when(e))}</For>}
            </Show>
          </ul>
          <Show when={deletes()}>{said(first())}</Show>
        </Show>
      )}</Show>
      <Show when={failed()}>{(why) => <p class="card-refused" role="alert">Not sent. {why()}</p>}</Show>
      <Show when={mine()} fallback={<p class="needs-why">Waiting for {props.card.member}</p>}>
        <div class="needs-actions">
          <Show when={!elsewhere()} fallback={<WorkLead spot={elsewhere()!.spot} at={elsewhere()!.id} label="Request" />}>
            <Show when={deletes()} fallback={<>
              <Button variant="outline" size="sm" data-key="d" {...off()} onClick={() => void send("no", requests())}>{many() ? "Don’t allow any" : "Don’t allow"}</Button>
              <Button variant="outline" size="sm" {...off()} disabled={store().offline || !chosen().length} onClick={() => void send("hour", chosen())}>{allowed("Allow", " for 1 hour")}</Button>
              <Button variant="outline" size="sm" {...off()} disabled={store().offline || !chosen().length} onClick={() => void send("always", chosen())}>{allowed("Always allow")}</Button>
            </>}>
              <Button variant="outline" size="sm" data-key="d" {...off()} onClick={() => void send("keep", requests())}>{requests()[0]!.items!.length === 1 ? "Keep it" : requests()[0]!.items!.length === 2 ? "Keep both" : "Keep all"}</Button>
              <Button variant="danger-quiet" size="sm" {...off()} disabled={store().offline || !events().length} onClick={() => void send("delete", requests(), events())}>{events().length ? `Delete ${events().length} ${events().length === 1 ? "event" : "events"}` : "Delete events"}</Button>
            </Show>
          </Show>
        </div>
      </Show>
    </section>
  );
}

// What was answered, where the card was in the channel.
export function AccessDone(props: { store: Store; answered: AccessAnswered; touched: () => void }) {
  const store = useStore(props.store);
  const a = () => props.answered;
  const undo = () => attempt(async () => { await undoAccess(props.store, a().undo!); props.touched(); });
  return (
    <section class="channel-card" data-kind="access">
      <p class="needs-question">{a().agent} wanted to {wish(a())}</p>
      <p class="card-done" role="status">
        <span>{answerWords(props.store, a())}{a().user_id === store().me?.user.id ? "" : ` by ${a().member}`}</span>
        <Show when={a().undo}><Button variant="link" size="sm" disabled={store().offline} title={store().offline ? "Needs a connection" : undefined} onClick={() => void undo()}>Undo</Button></Show>
      </p>
    </section>
  );
}
