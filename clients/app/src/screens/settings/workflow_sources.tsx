// "What's new" as a workflow's first step: one card for each connected
// service it reads, in the look of the start cards (workflow_blocks.tsx).
import { createEffect, For, Index, on, Show, type JSX } from "solid-js";
import { X } from "lucide-solid";
import type { AiServer, AiService } from "../../types";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { Field } from "./row";
import { listed } from "./workflow_blocks";

// The step's name as a tool, and the tool no workflow may have beside it.
export const WHATS_NEW = "whats_new";
export const CHECK_WATCHES = "notes_check_watches";

// The server's limits (routes/ai/whats_new.rs).
const MAX_SOURCES = 3;
const MAX_NAMES = 5;

// `names`: the source's key that narrows it. `reads`: the tools the step
// calls, all under the switch `allow` of the service's settings.
interface Service { key: string; name: string; names: "labels" | "repositories"; allow: string; reads: string[]; fresh: Record<string, unknown> }
const SERVICES: Service[] = [
  { key: "gmail", name: "Gmail", names: "labels", allow: "Search mail", reads: ["gmail_search_threads"], fresh: {} },
  {
    key: "github", name: "GitHub", names: "repositories", allow: "Search issues and pull requests", reads: ["github_search_issues", "github_search_pull_requests"],
    fresh: { assigned: true, reviews: true, mentions: true }
  }
];
const GITHUB_READS = [["assigned", "Assigned to me"], ["reviews", "Waiting for my review"], ["mentions", "Mentions me"]] as const;

// A source as the form edits it. `source` is as the server sent it, so what
// this form has no field for is sent back. `names`: the labels or
// repositories as typed; they count only while `narrow` is on. `others`: what
// the card had for the services it was changed from. It isn't saved.
export interface SourceCard { source: Record<string, unknown>; narrow: boolean; names: string; others?: SourceCard[] | undefined }

const serviceOf = (source: Record<string, unknown>) => SERVICES.find((s) => s.key === source.service);
const savedNames = (source: Record<string, unknown>, service: Service) => (Array.isArray(source[service.names]) ? (source[service.names] as unknown[]).map(String) : []);
const typedNames = (text: string) => text.split(",").map((n) => n.trim()).filter(Boolean);

export function cardsOf(args: Record<string, unknown>): SourceCard[] {
  const list = Array.isArray(args.sources) ? (args.sources as Record<string, unknown>[]) : [];
  return list.map((source) => {
    const service = serviceOf(source);
    const names = service ? savedNames(source, service) : [];
    return { source, narrow: names.length > 0, names: names.join(", ") };
  });
}

export function sourcesOf(cards: SourceCard[]): Record<string, unknown>[] {
  return cards.map((card) => {
    const service = serviceOf(card.source);
    if (!service) return card.source;
    const names = card.narrow ? typedNames(card.names) : [];
    if (names.join() === savedNames(card.source, service).join()) return card.source;
    const { [service.names]: _saved, ...rest } = card.source;
    return names.length ? { ...rest, [service.names]: names } : rest;
  });
}

// What keeps the sources from being saved. `source` and `at`: the card and the
// field at fault, or neither when there is no card.
export interface SourcesProblem { text: string; source?: number; at?: "what" | "names" }
export function sourcesProblem(cards: SourceCard[]): SourcesProblem | null {
  if (!cards.length) return { text: "Add a source." };
  for (const [source, card] of cards.entries()) {
    const service = serviceOf(card.source);
    if (!service) continue;
    const names = card.narrow ? typedNames(card.names) : [];
    if (service.key === "github" && !GITHUB_READS.some(([key]) => card.source[key] === true)) return { text: "Choose at least one.", source, at: "what" };
    if (service.key === "gmail" && card.narrow && !names.length) return { text: "Name at least one label.", source, at: "names" };
    if (names.length > MAX_NAMES) return { text: `At most ${MAX_NAMES} ${service.names}.`, source, at: "names" };
    const wrong = service.key === "github" && names.find((n) => !/^[^/\s]+\/[^/\s]+$/.test(n));
    if (wrong) return { text: `Write “${wrong}” like mona/notes.`, source, at: "names" };
  }
  return null;
}

// A run reads with the member's own connection and only what they allowed
// without asking. `reads`: the tools it needs under each switch of the
// service's settings. Says what is missing, or null.
function unreadable(service: { key: string; name: string }, reads: AiService["reads"], servers: AiServer[]): string | null {
  const server = servers.find((s) => s.preset === service.key);
  // The server lists a service's tools only once someone has signed in.
  if (!server || (server.status === "needs_sign_in" && !server.tools_refreshed_at)) return `${service.name} isn't connected.`;
  if (!server.enabled) return `${service.name} is turned off.`;
  if (server.status === "needs_sign_in") return `${service.name} is signed out.`;
  const off = reads.filter((r) => !r.tools.every((name) => server.tools.some((t) => t.name === name && t.allowed))).map((r) => `“${r.label}”`);
  return off.length ? `${listed(off)} ${off.length > 1 ? "are" : "is"} off.` : null;
}
const sourceUnreadable = (s: Service, servers: AiServer[]) => unreadable(s, [{ label: s.allow, tools: s.reads }], servers);

const Unreadable = (props: { service: { key: string; name: string }; text: string | null; class?: string }) => (
  <Show when={props.text}>
    <div class={`hint ${props.class ?? ""}`}>{props.text} <a href={`#/settings/integrations/${props.service.key}`}>Open {props.service.name} settings</a></div>
  </Show>
);

// The same line under a service that is ticked for the whole workflow.
// `services`: null until they have loaded.
export function ServerUnreadable(props: { server: AiServer; services: AiService[] | null }) {
  const service = () => props.services?.find((s) => s.key === props.server.preset);
  // As the service's settings have them: no switch for a tool that isn't there.
  const reads = () => service()!.reads.map((r) => ({ ...r, tools: r.tools.filter((name) => props.server.tools.some((t) => t.name === name)) })).filter((r) => r.tools.length);
  return <Show when={service()}>{(s) => <Unreadable service={s()} text={unreadable(s(), reads(), [props.server])} class="sub" />}</Show>;
}

const unused = (cards: SourceCard[]) => SERVICES.filter((s) => !cards.some((c) => c.source.service === s.key));

// The next source to add: a service that can be read before one that can't.
export function nextSource(cards: SourceCard[], servers: AiServer[]): SourceCard | undefined {
  const left = unused(cards);
  const service = left.find((s) => !sourceUnreadable(s, servers)) ?? left[0];
  return service && cards.length < MAX_SOURCES ? cardFor(service) : undefined;
}
const cardFor = (service: Service): SourceCard => ({ source: { service: service.key, ...service.fresh }, narrow: false, names: "" });
// The card with another service, as it was when it last had that one. A card
// nobody changed isn't kept, so going there and back is no edit.
function changeService({ others = [], ...now }: SourceCard, service: Service): SourceCard {
  const old = serviceOf(now.source);
  const fresh = !old || JSON.stringify(now) === JSON.stringify(cardFor(old));
  const kept = [...others.filter((c) => serviceOf(c.source) !== service), ...(fresh ? [] : [now])];
  return { ...(others.find((c) => serviceOf(c.source) === service) ?? cardFor(service)), others: kept.length ? kept : undefined };
}

export function SourceCards(props: { cards: SourceCard[]; setCards: (cards: SourceCard[]) => void; servers: AiServer[]; problem: SourcesProblem | null }) {
  let root!: HTMLDivElement;
  const set = (i: number, change: Partial<SourceCard>) => props.setCards(props.cards.map((c, j) => (j === i ? { ...c, ...change } : c)));
  const setSource = (i: number, change: Record<string, unknown>) => set(i, { source: { ...props.cards[i]!.source, ...change } });
  const focus = (selector: string) => requestAnimationFrame(() => root.querySelector<HTMLElement>(selector)?.focus());
  const next = () => nextSource(props.cards, props.servers);
  function add() {
    props.setCards([...props.cards, next()!]);
    focus(".wf-list > .wf-card:last-child select");
  }
  // The cards are drawn by place, so the next one moves under the pointer: the
  // second press of a double click must not take that one too.
  function remove(i: number, e: MouseEvent) {
    if (e.detail > 1) return;
    props.setCards(props.cards.filter((_, j) => j !== i));
    focus(props.cards.length ? `[data-source="${Math.min(i, props.cards.length - 1)}"] select` : ".wf-empty button");
  }
  createEffect(on(() => props.problem, (problem) => {
    if (problem) root.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, { defer: true }));
  const addButton = () => <Button size="sm" variant="ghost" type="button" onClick={add}>Add source</Button>;

  const card = (c: () => SourceCard, i: number): JSX.Element => {
    const service = () => serviceOf(c().source);
    const name = () => service()?.name ?? String(c().source.service);
    const error = () => (props.problem?.source === i ? props.problem.text : null);
    const invalid = (at: SourcesProblem["at"]) => (error() && props.problem!.at === at ? { "aria-invalid": "true" as const, "aria-describedby": `workflow-source-${i}-error` } : {});
    const errorAt = (at: SourcesProblem["at"]) => <Show when={error() && props.problem!.at === at}><p class="form-error" id={`workflow-source-${i}-error`}>{error()}</p></Show>;
    const options = () => SERVICES.filter((s) => s === service() || unused(props.cards).includes(s));
    // A choice the server knows and this form doesn't.
    const unknown = () => !service() || Object.keys(c().source).some((key) => key !== "service" && key !== service()!.names && !(key in service()!.fresh));
    const namesField = (placeholder: string) => (
      <Field label={service()!.names === "labels" ? "Labels" : "Repositories"}>
        <input type="text" placeholder={placeholder} autocomplete="off" autocapitalize="off" spellcheck={false} value={c().names} {...invalid("names")} onInput={(e) => set(i, { names: e.currentTarget.value })} />
      </Field>
    );
    return (
      <div class="wf-card" data-source={i} role="group" aria-label={`Source ${i + 1}`}>
        <div class="wf-fields wf-source">
          <Field label="Service">
            <select value={String(c().source.service)} onChange={(e) => set(i, changeService(c(), SERVICES.find((s) => s.key === e.currentTarget.value)!))}>
              <Show when={!service()}><option value={String(c().source.service)} selected>{name()}</option></Show>
              <For each={options()}>{(s) => <option value={s.key} selected={s === service()}>{s.name}</option>}</For>
            </select>
          </Field>
          <Show when={service()?.key === "gmail"}>
            <Field label="What">
              <select value={c().narrow ? "labels" : "inbox"} onChange={(e) => { set(i, { narrow: e.currentTarget.value === "labels" }); }}>
                <option value="inbox">Inbox</option>
                <option value="labels">Labels in the inbox</option>
              </select>
            </Field>
          </Show>
          <Show when={service()?.key === "github"}>
            <div class="field" role="group" aria-labelledby={`workflow-source-${i}-what`}>
              <span class="label" id={`workflow-source-${i}-what`}>What</span>
              <div class="check-list">
                <For each={GITHUB_READS}>{([key, label]) => (
                  <label class="check"><input type="checkbox" checked={c().source[key] === true} {...invalid("what")} onChange={(e) => setSource(i, { [key]: e.currentTarget.checked })} />{label}</label>
                )}</For>
              </div>
            </div>
          </Show>
        </div>
        {errorAt("what")}
        <Show when={service()?.key === "gmail" && c().narrow}>{namesField("Separate with commas")}</Show>
        <Show when={service()?.key === "github"}>
          <Show when={c().narrow} fallback={
            <div class="wf-adds"><Button size="sm" variant="ghost" type="button" onClick={() => { set(i, { narrow: true }); focus(`[data-source="${i}"] input[type=text]`); }}>Choose repositories</Button></div>
          }>{namesField("mona/notes, mona/site")}</Show>
        </Show>
        <Show when={service()}>{(s) => <Unreadable service={s()} text={sourceUnreadable(s(), props.servers)} />}</Show>
        <Show when={unknown()}><div class="hint">Has a choice this app can't show.</div></Show>
        {errorAt("names")}
        <IconButton size="sm" label={`Remove source: ${name()}`} class="wf-remove" onClick={(e: MouseEvent) => remove(i, e)}><X size={16} aria-hidden="true" /></IconButton>
      </div>
    );
  };

  return (
    <div class="wf-section" role="group" aria-label="Sources" ref={root}>
      <Show when={props.cards.length} fallback={<div class="wf-empty"><span class="quiet">No sources</span>{addButton()}</div>}>
        <div class="wf-list">
          <Index each={props.cards}>{(c, i) => (
            <>
              <Show when={i > 0}><div class="wf-join">and</div></Show>
              {card(c, i)}
            </>
          )}</Index>
        </div>
        <Show when={next()}><div class="wf-adds">{addButton()}</div></Show>
      </Show>
    </div>
  );
}
