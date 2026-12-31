import { createMemo, createSignal, Show } from "solid-js";
import type { AiAction } from "../types";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { useStore } from "../solid";
import { summaryText } from "../ai_session";
import { todayOf } from "../needs";
import { decideWithUndo } from "~/ui/proposal-row";
import { ChangeSet } from "~/ui/change-set";
import { Facts } from "~/ui/facts";
import { tileSizeOf, useBox } from "~/ui/responsive";
import { filterCount } from "../views/task_filters";
import { daysOfEvents, KIND_OPTIONS, RecordView } from "../views/generic/record_view";
import { savedView } from "../views/generic/saved";
import { followed, pictures, sourceName, useSource } from "../views/generic/sources";
import type { SavedView, ViewSource } from "../views/generic/types";
import "../styles/saved_views.css";
import "../styles/view_proposal.css";

type Settings = Record<string, unknown>;

function sourceOf(key: unknown): ViewSource {
  const [kind, collection] = String(key).split("/");
  if (collection) return { kind: "records", extension: kind, collection };
  return { kind: kind === "notes" || kind === "events" ? kind : "tasks" };
}

// The view as it would be once the change is accepted, as saved_views.rs
// makes it. Null for a change of a view that this device doesn't have.
export function proposedView(store: Store, action: AiAction): SavedView | null {
  const { id, clear, source, ...set } = action.arguments as Settings & { clear?: string[]; filter?: Record<string, string> };
  const before = action.tool === "views_update" ? savedView(store, String(id)) : null;
  if (action.tool === "views_update" && !before) return null;
  const from = before?.source ?? sourceOf(source);
  const now = { ...before } as Settings;
  for (const [key, value] of Object.entries(set)) now[key] = key === "layout" || key === "filter" ? { ...(now[key] as object), ...(value as object) } : value;
  for (const key of clear ?? []) delete now[key];
  if (from.kind === "events") now.tag = set.filter?.tag ?? (clear?.includes("filter") ? undefined : before?.tag);
  return followed(store, { name: "", kind: "table", created_at: "", ...now, id: `ai-${action.id}`, source: from } as SavedView);
}

// The proposed view over the person's own records. It is only to look at.
export function ViewPreview(props: { store: Store; nav: Pick<Nav, "go" | "task" | "page">; action: AiAction }) {
  const s = useStore(props.store);
  const view = createMemo(() => (s(), proposedView(props.store, props.action)));
  return <Show when={view()} fallback={<p class="muted">This view was deleted</p>}>{(v) => <Drawn store={props.store} nav={props.nav} view={v()} />}</Show>;
}

function Drawn(props: { store: Store; nav: Pick<Nav, "go" | "task" | "page">; view: SavedView }) {
  const s = useStore(props.store);
  const [el, setEl] = createSignal<HTMLElement>();
  // The card is narrower than the tile it is in.
  const box = useBox(el);
  const today = () => todayOf(s());
  const view = () => props.view;
  const from = () => (view().source.kind !== "events" ? null : view().kind === "calendar" ? `${today().slice(0, 7)}-01` : view().kind === "timeline" || daysOfEvents(view()) ? today() : null);
  const source = useSource(props.store, props.nav as Nav, view, from);
  const filtered = () => (view().source.kind === "tasks" ? filterCount(view().filter) > 0 : !!view().tag || Object.values(view().filter ?? {}).some(Boolean));
  return (
    <div class="ai-view" ref={setEl} inert>
      <RecordView view={view()} source={source()} size={tileSizeOf(box().width || 1)} filtered={filtered()} widget anchor={today()} today={today()} weekStart={s().pref("week_start") === "sunday" ? "sunday" : "monday"}
        tagColors={s().tagColors} onAnchor={() => {}} image={pictures(props.store, () => view().source)} />
    </div>
  );
}

// What the view shows, and as which kind.
function What(props: { store: Store; action: AiAction }) {
  const s = useStore(props.store);
  const view = createMemo(() => (s(), proposedView(props.store, props.action)));
  return <Show when={view()}>{(v) => <p class="ai-view-what"><Facts of={[sourceName(s(), v().source), KIND_OPTIONS.find((k) => k.id === v().kind)?.name]} /></p>}</Show>;
}

// A saved view that waits for the person: what it is, the two buttons, and
// the view, which can be taller than the card it is in.
export default function ViewProposal(props: { store: Store; nav: Pick<Nav, "go" | "task" | "page">; action: AiAction }) {
  const [busy, setBusy] = createSignal(false);
  const decide = async (verb: "apply" | "reject" | "undo") => {
    setBusy(true);
    await decideWithUndo(props.store, props.action, verb);
    setBusy(false);
  };
  return (
    <ChangeSet label={summaryText(props.action)} actions={[props.action]} busy={busy()} decide={(_, verb) => void decide(verb)} layout="foot" buttonsFirst primary
      verbs={{ accept: props.action.tool === "views_create" ? "Add view" : "Change view", dismiss: "Dismiss" }}
      under={<What store={props.store} action={props.action} />}
      item={() => <li><ViewPreview store={props.store} nav={props.nav} action={props.action} /></li>} />
  );
}
