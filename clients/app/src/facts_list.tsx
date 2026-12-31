// The facts that notes state about a record or the member (docs/behaviour/ai/facts.md),
// as a tree of elements: an extension's page draws it in its frame
// (app_parts.ts), and the app's own screens through `FactsPart`.
import { For } from "solid-js";
import { render } from "solid-js/web";
import { fmtDayLabel, fmtDayMonth, fmtSpan, localDay, titleDay } from "./format";
import { openNoteLine } from "./journal_link";
import { attempt, undoNote } from "./notify";
import type { Node } from "./extensions/app_parts";
import type { Store } from "./store";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import "./styles/later/extension.css";

interface Fact {
  key: string; relation: string; value: string; quote: string; said_on: string;
  from?: string; to?: string; earlier?: true; coming?: true;
  source: { id: string; title: string };
  // The notes of the facts that were merged into this one.
  also?: { id: string; title: string; said_on: string; quote: string }[];
}

// Where a menu opens: its ⋯ button's right and lower edge in the window, the
// dialog that the button is in, and what gives the button the focus back.
export interface PressedAt { x: number; y: number; within?: HTMLElement | null; back: () => void }

// Each relation of `aquamarine_core::facts`, and how it reads once it ended.
const LABELS: Record<string, [string, string?]> = {
  lives_in: ["Lives in", "Lived in"],
  works_at: ["Works at", "Worked at"],
  job: ["Works as", "Worked as"],
  studies_at: ["Studies at", "Studied at"],
  goes_to: ["Goes to", "Went to"],
  commutes_by: ["Gets to work", "Got to work"],
  habit_on: ["Habit"],
  away: ["Away", "Was away"],
  birthday: ["Birthday"],
  led_by: ["Led by", "Was led by"],
  due_on: ["Due", "Was due"],
  status: ["Status"]
};
const FEW = 8;
const MORE = 20;
const DOTS = `<svg class="lucide" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>`;

const el = (tag: string, cls: string, content: string | Node[], more: Partial<Node> = {}): Node => ({ tag, cls, ...(typeof content === "string" ? { text: content } : { kids: content }), ...more });
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// The label and the value of a row. The server's value is the note's words, a
// day, or a few words that `facts/read.rs` puts together.
function words(fact: Fact, day: (ymd: string) => string, today: string): [string, string] {
  const { relation, value, from, to } = fact;
  const [now, before = now] = LABELS[relation] ?? [upper(relation.replaceAll("_", " "))];
  const label = fact.earlier ? before : now;
  const read = (): [string, string] => {
    if (relation === "away") return [label, from && to ? fmtSpan(localDay(from), localDay(to), today) : to ? `Until ${day(to)}` : "Now"];
    if (relation === "due_on") return [label, day(value)];
    if (relation === "birthday") return [label, value.startsWith("--") ? fmtDayMonth(localDay(`2000${value.slice(1)}`)) : fmtDayLabel(localDay(value), "")];
    if (relation === "commutes_by") return [label, value === "foot" ? "On foot" : `By ${value}`];
    if (relation === "goes_to") return [label, value.replace(/^([^:]+): the one in /, (_, kind: string) => `${upper(kind)} in `).replace(/^[a-z ]+: /, "")];
    const habit = relation === "habit_on" && /^(?:(?:go to|do|play|have) )?(.+) on (.+)$/.exec(value);
    if (habit) return [`On ${habit[2].replace(/^on /, "")}`, upper(habit[1])];
    return [label, relation === "job" || relation === "status" ? upper(value) : value];
  };
  const [name, text] = read();
  return [name, fact.coming && from && relation !== "away" ? `${text}, from ${day(from)}` : text];
}

// What the server last said of a record, for as long as the app is open.
// `gone` are the facts taken out since, and whether the server has the answer.
interface Kept { facts: Fact[]; gone: Map<string, boolean>; turn: number }
const kept = new WeakMap<Store, { generation: number; of: Map<string, Kept>; lists: Set<{ of: string; draw: (focus?: string[]) => void }> }>();

function keptOf(store: Store) {
  let here = kept.get(store);
  if (here?.generation !== store.generation) kept.set(store, here = { generation: store.generation, of: new Map(), lists: here?.lists ?? new Set() });
  return here;
}

function stateOf(store: Store, of: string) {
  const { of: all } = keptOf(store);
  let state = all.get(of);
  if (!state) all.set(of, state = { facts: [], gone: new Map(), turn: 0 });
  return state;
}

function redraw(store: Store, of: string, focus?: string[]) {
  for (const list of keptOf(store).lists) if (list.of === of) list.draw(focus);
}

// A failure leaves what is shown, and is told nowhere.
async function read(store: Store, of: string) {
  if (store.offline) return;
  const state = stateOf(store, of);
  const turn = ++state.turn;
  const answered = [...state.gone].flatMap(([key, saved]) => (saved ? [key] : []));
  const found = await store.api.get<{ facts: Fact[] }>("/facts", { ref: of }).catch(() => null);
  if (!found || state.turn !== turn) return;
  state.facts = found.facts;
  for (const key of answered) state.gone.delete(key);
  redraw(store, of);
}

async function hide(store: Store, of: string, key: string, focus?: string[]) {
  const state = stateOf(store, of);
  const path = `/facts/answers/${key}`;
  const put = async (focus?: string[]) => {
    state.gone.set(key, false);
    // An answer that is on its way still has it.
    state.turn++;
    redraw(store, of, focus);
    try { await store.api.put(path, { ref: of }); } catch (e) {
      state.gone.delete(key);
      redraw(store, of);
      throw e;
    }
    state.gone.set(key, true);
    void read(store, of);
  };
  if (!await attempt(() => put(focus))) return;
  undoNote("Fact removed", async () => { await store.api.delete(path); state.gone.delete(key); await read(store, of); }, () => put());
}

function openMenu(at: PressedAt, title: string, items: [string, () => void][]) {
  const host = document.createElement("div");
  (at.within ?? document.body).append(host);
  const close = () => queueMicrotask(() => { dispose(); host.remove(); });
  const dispose = render(() => (
    <DropdownMenu open onOpenChange={(open) => { if (!open) close(); }} placement="bottom-end">
      <DropdownMenuTrigger as="span" aria-hidden="true" tabIndex={-1} style={{ position: "fixed", left: `${at.x}px`, top: `${at.y}px`, width: "0px", height: "0px", "pointer-events": "none" }} />
      <DropdownMenuContent mount={at.within ?? undefined} sheet={title} onCloseAutoFocus={(e: Event) => { e.preventDefault(); at.back(); }}>
        <For each={items}>{([label, run]) => <DropdownMenuItem onSelect={run}>{label}</DropdownMenuItem>}</For>
      </DropdownMenuContent>
    </DropdownMenu>
  ), host);
}

// The list about `of`, a reference as notes store it or `me`. `draw` is called
// when `tree` changed, with the buttons to focus, first the one wanted most.
// `heading` is null where the list is under a fold.
export function factList(store: Store, of: string, heading: "h2" | "h3" | null, go: (route: string) => void, draw: (focus?: string[]) => void) {
  const list = { of, draw };
  keptOf(store).lists.add(list);
  const limits = { now: FEW, earlier: FEW };
  const shown = () => { const { facts, gone } = stateOf(store, of); return facts.filter((f) => !gone.has(f.key)); };
  const id = (verb: string, fact: Fact) => `fact-${verb}:${fact.earlier ? "earlier" : "now"}:${fact.key}`;
  const part = (which: keyof typeof limits) => shown().filter((f) => !!f.earlier === (which === "earlier"));
  const day = (ymd: string) => fmtDayLabel(localDay(ymd), today());
  const today = () => store.today?.date ?? "";

  const note = (on: string, title: string, press: string) => el("button", "facts-note", `${day(on)}, `, { press, kids: [el("bdi", "", titleDay(title) ? "Daily note" : title.trim() || "Untitled")] });

  function rows(which: keyof typeof limits): Node[] {
    const facts = part(which);
    if (!facts.length) return [];
    const pairs = facts.slice(0, limits[which]).flatMap((fact) => {
      const [label, value] = words(fact, day, today());
      const { title } = fact.source;
      return [
        el("dt", "", label),
        el("dd", "", [
          el("div", "facts-row", [
            el("div", "", [
              el("div", "", value, { attrs: { dir: "auto" } }),
              note(fact.said_on, title, id("note", fact)),
              ...(fact.also ?? []).map((one, n) => el("div", "facts-also", [note(one.said_on, one.title, `${id("also", fact)}:${n}`)]))
            ]),
            el("button", "icon-btn", "", { press: id("menu", fact), menu: true, svg: DOTS, attrs: { "aria-label": `More for ${label} ${value}`, "aria-haspopup": "menu", "aria-expanded": "false" } })
          ])
        ])
      ];
    });
    return [
      el("dl", "ext-facts-list", pairs),
      ...(facts.length > limits[which] ? [el("button", "facts-more", "Show more", { press: `fact-more:${which}` })] : [])
    ];
  }

  function remove(fact: Fact) {
    const facts = part(fact.earlier ? "earlier" : "now");
    const at = facts.findIndex((f) => f.key === fact.key);
    void hide(store, of, fact.key, [facts[at + 1], facts[at - 1], ...shown()].flatMap((f) => (f && f.key !== fact.key ? [id("menu", f)] : [])));
  }
  const open = (fact: Fact) => openNoteLine(go, fact.source.id, fact.quote);

  return {
    read: () => read(store, of),
    end: () => { keptOf(store).lists.delete(list); },
    tree(): Node[] | null {
      if (!shown().length) return null;
      const earlier = rows("earlier");
      const all = [
        ...(heading ? [el(heading, "", "From your notes")] : []),
        ...rows("now"),
        ...(earlier.length ? [el("details", "", [el("summary", "", "Earlier"), ...earlier])] : [])
      ];
      return [el("section", "facts", heading ? all : [el("details", "", [el("summary", "", "From your notes"), ...all])])];
    },
    // Answers which button gets the focus after a press that isn't a menu's.
    press(name: string, at?: PressedAt): string[] {
      const [verb, which, key, n] = name.split(":");
      if (verb === "fact-more") {
        const from = limits[which as keyof typeof limits];
        limits[which as keyof typeof limits] += MORE;
        const next = part(which as keyof typeof limits)[from];
        return next ? [id("note", next)] : [];
      }
      const fact = shown().find((f) => f.key === key && !!f.earlier === (which === "earlier"));
      if (fact && verb === "fact-note") open(fact);
      const also = verb === "fact-also" && fact?.also?.[Number(n)];
      if (also) openNoteLine(go, also.id, also.quote);
      if (fact && at && verb === "fact-menu") openMenu(at, words(fact, day, today()).join(" "), [["Open note", () => open(fact)], ["Not right", () => remove(fact)]]);
      return [name];
    }
  };
}
