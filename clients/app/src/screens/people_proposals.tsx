import { createMemo, createSignal, For, onMount, Show, untrack } from "solid-js";
import { createStore, produce, unwrap } from "solid-js/store";
import { X } from "lucide-solid";
import type { Store } from "../store";
import type { ExtensionHost, PeopleProposal } from "../extensions/host";
import type { StoredRecord } from "../collection_keys";
import { Button } from "../ui/button";
import { IconButton } from "../ui/icon-button";
import { TextField, TextFieldInput } from "../ui/text-field";
import { NARROW, useMedia } from "../ui/responsive";
import { aiHost, notesSealed, type AiEndpoint } from "../suggest_setting";
import { referenceHref } from "../references";
import { viewRoute } from "../ext_routes";
import {
  apply, inPeople, linkShown, parseAnswer, propose, undo, willCreate, willUpdate,
  type Applied, type Found, type PeopleApi, type PersonRecord, type Proposal, type Row
} from "../people_proposals";
import "../styles/people_proposals.css";

// Rows shown on a phone before "N more".
const SHOWN = 4;
const AI_WAIT = 8_000;

// Encrypted notes: the AI hosts the person allowed to read these answers,
// apart from capture's opt-in, which covers more.
const consentKey = (store: Store) => `aquamarine.people-ai.${store.accountId ?? ""}`;
function agreedHosts(store: Store): string[] {
  try {
    const hosts = JSON.parse(localStorage.getItem(consentKey(store)) ?? "null")?.hosts;
    return Array.isArray(hosts) ? hosts.filter((h): h is string => typeof h === "string") : [];
  } catch {
    return [];
  }
}
function agree(store: Store, endpoint: AiEndpoint) {
  try { localStorage.setItem(consentKey(store), JSON.stringify({ hosts: [...new Set([...agreedHosts(store), endpoint.host])] })); } catch { /* storage unavailable */ }
}

function within<T>(work: Promise<T>, ms: number) {
  return Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), ms))]);
}

function personOf(r: StoredRecord): PersonRecord[] {
  const d = (r.data ?? {}) as Record<string, unknown>;
  if (typeof d.name !== "string" || d.archived) return [];
  const kind = (d.close as { kind?: unknown } | undefined)?.kind;
  return [{
    id: r.id, name: d.name, nickname: typeof d.nickname === "string" ? d.nickname : "",
    kind: typeof kind === "string" ? kind.trim() : "",
    relationships: Array.isArray(d.relationships) ? d.relationships as PersonRecord["relationships"] : []
  }];
}

const href = (id: string) => referenceHref("people", id);

type State =
  | { at: "finding" }
  | { at: "consent"; endpoint: AiEndpoint }
  | { at: "list" }
  | { at: "saving" }
  | { at: "done"; applied: Applied; error: Error | null };

// The people found in a tray answer, listed under it for adding to People.
// `keep` holds the row in the tray while its done line shows.
// The answers whose people are listed in Today's tray, by
// `<extension>/<row>`. One whose done line shows stays in `kept` after the
// host has let it go.
export default function PeopleProposals(props: { store: Store; host: ExtensionHost; proposals: PeopleProposal[]; go: (route: string) => void }) {
  const [kept, setKept] = createSignal(new Map<string, PeopleProposal>());
  const all = createMemo(() => {
    const out = new Map(kept());
    for (const p of props.proposals) out.set(`${p.extensionId}/${p.id}`, p);
    return out;
  });
  const keep = (key: string, p: PeopleProposal, on: boolean) => setKept((m) => {
    const next = new Map(m);
    if (on) next.set(key, p); else next.delete(key);
    return next;
  });
  return (
    <For each={[...all().keys()]}>{(key) => {
      const p = untrack(() => all().get(key)!);
      return <ProposalRow store={props.store} host={props.host} proposal={p} go={props.go} keep={(on) => keep(key, p, on)} />;
    }}</For>
  );
}

function ProposalRow(props: { store: Store; host: ExtensionHost; proposal: PeopleProposal; go: (route: string) => void; keep: (on: boolean) => void }) {
  const p = props.proposal;
  const [state, setState] = createSignal<State>({ at: "finding" });
  const [list, setList] = createStore<Proposal>({ rows: [], links: [], skipped: [] });
  const records = (method: Parameters<ExtensionHost["peopleRecords"]>[1], args: unknown[]) => props.host.peopleRecords(p.extensionId, method, args);
  const api: PeopleApi = {
    get: (id) => records("records.get", [id]) as ReturnType<PeopleApi["get"]>,
    create: (data) => records("records.create", [data, undefined]) as ReturnType<PeopleApi["create"]>,
    update: (id, data) => records("records.update", [id, data, undefined]),
    remove: (id) => records("records.delete", [id])
  };
  const end = () => props.host.endPeopleProposal(p.extensionId, p.id);

  // `allowed`: true after Allow, false after Without AI.
  async function find(allowed: boolean | null) {
    setState({ at: "finding" });
    let found: Found | null = null;
    if (props.store.aiEnabled && allowed !== false) {
      const sealed = await notesSealed(props.store);
      let ask = !sealed || allowed === true;
      if (sealed && !ask) {
        const { endpoint } = await aiHost(props.store);
        if (endpoint && !agreedHosts(props.store).includes(endpoint.host)) return setState({ at: "consent", endpoint });
        ask = !!endpoint;
      }
      if (ask) found = await within(props.store.api.aiPeople(p.text, sealed), AI_WAIT).catch(() => null);
    }
    const people = ((await records("records.list", [{ limit: 500 }]).catch(() => [])) as StoredRecord[]).flatMap(personOf);
    const proposal = propose(found ?? parseAnswer(p.text), p.text, people, { self: props.store.userName, places: p.places });
    if (!proposal.rows.some((r) => !inPeople(r)) && !proposal.links.length) return end();
    setList(proposal);
    setState({ at: "list" });
  }
  onMount(() => void find(null));

  const creates = () => list.rows.filter(willCreate).length;
  const updates = () => list.rows.filter(willUpdate).length;
  const links = () => list.links.filter((l) => !l.dropped && linkShown(list, l)).length;
  const addLabel = () => (creates() ? `Add ${creates()}` : updates() ? `Update ${updates()}` : "Add");

  async function add() {
    setState({ at: "saving" });
    props.keep(true);
    const { applied, error } = await apply(structuredClone(unwrap(list)), api);
    end();
    const written = [...applied.created, ...applied.updated, ...applied.kept];
    if (written.length) props.host.peopleEvent(p.extensionId, { id: p.id, added: written.map((w) => ({ text: w.row.typed, href: href(w.id) })) });
    setState({ at: "done", applied, error });
  }

  async function takeBack(applied: Applied) {
    setState({ at: "saving" });
    await undo(applied, api).catch(() => {});
    const hrefs = [...applied.created, ...applied.updated, ...applied.kept].map((w) => href(w.id));
    if (hrefs.length) props.host.peopleEvent(p.extensionId, { id: p.id, undone: hrefs });
    props.keep(false);
  }

  return (
    <Show when={state().at !== "done"} fallback={<Done state={state() as Extract<State, { at: "done" }>} go={props.go} undo={(applied) => void takeBack(applied)} />}>
      <div class="tray-question pp" aria-live="polite" aria-busy={state().at === "finding" || state().at === "saving"}>
        <Show when={p.question}><p class="pp-q">{p.question}</p></Show>
        <Show when={state().at === "finding"}><p class="pp-q">Finding names…</p></Show>
        <Show when={state().at === "consent" && (state() as Extract<State, { at: "consent" }>).endpoint}>{(endpoint) => (
          <>
            <p class="pp-consent">Your notes are encrypted. To find the people in this answer, it is sent without encryption to {endpoint().name} ({endpoint().host}).</p>
            <div class="tray-question-actions">
              <Button variant="outline" size="sm" onClick={() => { agree(props.store, endpoint()); void find(true); }}>Allow</Button>
              <Button variant="ghost" size="sm" onClick={() => void find(false)}>Without AI</Button>
            </div>
          </>
        )}</Show>
        <Show when={state().at === "list" || state().at === "saving"}>
          <h3 class="pp-title">Add to People</h3>
          <List list={list} change={(fn) => setList(produce(fn))} />
          <div class="tray-question-actions">
            <Button variant="outline" size="sm" disabled={state().at === "saving" || !(creates() || updates() || links())} onClick={() => void add()}>{addLabel()}</Button>
            <Button variant="ghost" size="sm" disabled={state().at === "saving"} onClick={end}>Not now</Button>
          </div>
        </Show>
      </div>
    </Show>
  );
}

function Done(props: { state: Extract<State, { at: "done" }>; go: (route: string) => void; undo: (applied: Applied) => void }) {
  const a = () => props.state.applied;
  const person = (w: { id: string; row: Row }) => (
    <button type="button" class="pp-person" onClick={() => props.go(viewRoute("people", "people", w.id))}>{w.row.linked && w.row.candidate ? w.row.candidate.name : w.row.name.trim()}</button>
  );
  const names = (list: { id: string; row: Row }[]) => {
    const shown = list.length <= 2 ? list : list.slice(0, 2);
    return <>{shown.map((w, i) => <>{i ? (list.length <= 2 ? " and " : ", ") : ""}{person(w)}</>)}{list.length > 2 ? ` and ${list.length - 2} others` : ""}</>;
  };
  const wrote = () => a().created.length + a().updated.length + a().entries.length > 0;
  return (
    <p class="tray-undo pp-done" aria-live="polite">
      <span>
        <Show when={a().created.length}>Added {names(a().created)} to People</Show>
        <Show when={a().updated.length}>{a().created.length ? ", and updated " : "Updated "}{names(a().updated)}{a().created.length ? "" : " in People"}</Show>
        <Show when={!a().created.length && !a().updated.length && a().entries.length}>Saved how they are related in People</Show>
        <Show when={props.state.error}>{wrote() ? ". " : ""}Not everything was saved: {props.state.error!.message}</Show>
      </span>
      <Show when={wrote()}>
        <Button variant="link" size="sm" class="h-auto p-0" onClick={() => props.undo(a())}>Undo</Button>
      </Show>
    </p>
  );
}

function Field(props: { value: string; label: string; placeholder: string; class: string; set: (value: string) => void }) {
  const [editing, setEditing] = createSignal(false);
  let cancelled = false;
  return (
    <Show when={editing()} fallback={
      <button type="button" class={`pp-text ${props.class}`} classList={{ empty: !props.value }} aria-label={`${props.label}: ${props.value || "empty"}`} onClick={() => { cancelled = false; setEditing(true); }}>
        {props.value || props.placeholder}
      </button>
    }>
      <TextField class={`pp-field ${props.class}`}>
        <TextFieldInput
          value={props.value} aria-label={props.label} placeholder={props.class === "pp-rel" ? "sister" : ""} maxLength={60}
          ref={(el: HTMLInputElement) => queueMicrotask(() => el.focus())}
          onKeyDown={(e: KeyboardEvent) => {
            if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
            if (e.key === "Escape") { cancelled = true; (e.currentTarget as HTMLInputElement).blur(); }
          }}
          onBlur={(e: FocusEvent) => {
            const value = (e.currentTarget as HTMLInputElement).value.trim();
            if (!cancelled && (value || props.class === "pp-rel")) props.set(value);
            setEditing(false);
          }}
        />
      </TextField>
    </Show>
  );
}

function List(props: { list: Proposal; change: (fn: (p: Proposal) => void) => void }) {
  const narrow = useMedia(NARROW);
  const [more, setMore] = createSignal(false);
  const change = (fn: (p: Proposal) => void) => props.change(fn);
  const shown = () => props.list.rows.flatMap((row, i) => (row.dropped || inPeople(row) ? [] : [i]));
  const rows = () => (narrow() && !more() ? shown().slice(0, SHOWN) : shown());
  const hidden = () => shown().length - rows().length;
  const name = (i: number) => {
    const row = props.list.rows[i];
    return row.linked && row.candidate ? row.candidate.name : row.name;
  };
  const left = () => props.list.rows.flatMap((row, i) => (row.dropped || inPeople(row) ? [i] : []));
  const dropped = () => props.list.links.flatMap((l, i) => (l.dropped && linkShown(props.list, l) ? [i] : []));
  return (
    <>
      <ul class="pp-list" aria-label="People to add">
        <For each={rows()}>{(i) => {
          const row = () => props.list.rows[i];
          return (
            <li class="pp-row">
              <span class="pp-who">
                <Show when={!row().linked} fallback={<span class="pp-fixed">{name(i)}</span>}>
                  <Field value={row().name} label="Name" placeholder="Name" class="pp-name" set={(v) => change((p) => { p.rows[i].name = v; })} />
                </Show>
                <Show when={row().candidate}>{(c) => (
                  <button type="button" class="pp-same" aria-label={row().linked ? `Add a new ${row().name} instead of ${c().name}` : `Use ${c().name} from People`}
                    onClick={() => change((p) => { p.rows[i].linked = !p.rows[i].linked; })}>
                    {row().linked ? "in People" : `or ${c().name}?`}
                  </button>
                )}</Show>
              </span>
              <Field value={row().relation} label={`What ${name(i)} is to you`} placeholder="What they are to you" class="pp-rel" set={(v) => change((p) => { p.rows[i].relation = v; })} />
              <IconButton label={`Don't add ${name(i)}`} size="sm" class="pp-drop" onClick={() => change((p) => { p.rows[i].dropped = true; })}><X size={14} /></IconButton>
            </li>
          );
        }}</For>
      </ul>
      <Show when={hidden() > 0}>
        <Button variant="link" size="sm" class="pp-more h-auto p-0" onClick={() => setMore(true)}>{hidden()} more</Button>
      </Show>
      <Show when={props.list.links.some((l) => !l.dropped && linkShown(props.list, l))}>
        <ul class="pp-links" aria-label="How they are related">
          <For each={props.list.links.flatMap((l, i) => (!l.dropped && linkShown(props.list, l) ? [i] : []))}>{(i) => {
            const text = () => `${name(props.list.links[i].from)} is ${name(props.list.links[i].to)}'s ${props.list.links[i].kind}`;
            return (
              <li><span>{text()}</span><IconButton label={`Don't save: ${text()}`} size="sm" class="pp-drop" onClick={() => change((p) => { p.links[i].dropped = true; })}><X size={12} /></IconButton></li>
            );
          }}</For>
        </ul>
      </Show>
      <Show when={left().length || dropped().length || props.list.skipped.length}>
        <p class="pp-left">Not added:{" "}
          <For each={left()}>{(i, n) => (
            <>{n() ? ", " : ""}<button type="button" class="pp-restore"
              aria-label={inPeople(props.list.rows[i]) ? `Add a new ${props.list.rows[i].name}` : `Add ${props.list.rows[i].name}`}
              onClick={() => change((p) => { if (p.rows[i].dropped) p.rows[i].dropped = false; else p.rows[i].linked = false; })}>
              {props.list.rows[i].name}{inPeople(props.list.rows[i]) ? " (in People)" : ""}
            </button></>
          )}</For>
          <For each={dropped()}>{(i, n) => (
            <>{left().length || n() ? ", " : ""}<button type="button" class="pp-restore" onClick={() => change((p) => { p.links[i].dropped = false; })}>
              {name(props.list.links[i].from)} is {name(props.list.links[i].to)}'s {props.list.links[i].kind}
            </button></>
          )}</For>
          {(left().length || dropped().length) && props.list.skipped.length ? ", " : ""}{props.list.skipped.join(", ")}
        </p>
      </Show>
    </>
  );
}
