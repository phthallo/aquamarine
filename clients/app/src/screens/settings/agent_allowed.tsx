import { createMemo, createSignal, For, Show } from "solid-js";
import { X } from "lucide-solid";
import type { AccessArea, AccessLevel } from "../../access_words";
import { capital, dayWords, placeOf } from "../../access_words";
import { dropped } from "../../keep_focus";
import { attempt, undoNote } from "../../notify";
import { useNow } from "../../solid";
import type { Store } from "../../store";
import type { AgentLevel, Device } from "../../types";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { LevelControl } from "./agent_access";
import { Row } from "./row";

// What the member answered one request, as `GET /settings/devices` has it: what is
// always allowed, what is for an hour and a no, which can stand side by side. `keeps`:
// the titles of events that the agent may not ask to delete again.
export interface Allowed { id: string; area: AccessArea; project: { id: string; name: string } | null; level: AccessLevel | null; since: string | null; hour_level: AccessLevel | null; until: string | null; refused_at: string | null; keeps: string[] | null }
type Part = "always" | "hour" | "no";
interface Line { key: string; part: Part; of: Allowed }

const LEVELS: AccessLevel[] = ["read", "suggest", "change"];
const WORDS = { read: "Read", suggest: "Suggest", change: "Change" };

// Those of an hour that is over are gone.
export const allowedLines = (device: Device, now: number): Line[] => (device.allowed ?? []).flatMap((of) => [
  ...(of.level ? [{ key: `${of.id}/always`, part: "always" as const, of }] : []),
  ...(of.until && Date.parse(of.until) > now ? [{ key: `${of.id}/hour`, part: "hour" as const, of }] : []),
  ...(of.refused_at ? [{ key: `${of.id}/no`, part: "no" as const, of }] : [])
]);

// The rows under an agent's connection, each with the way to end or change it.
// `own`: the level that the connection has in an area for all projects.
export function AllowedRows(props: { store: Store; device: Device; own: (area: AccessArea) => AgentLevel; reload: () => Promise<unknown> }) {
  const now = useNow();
  const lines = createMemo(() => allowedLines(props.device, now()));
  const [busy, setBusy] = createSignal(false);
  const buttons = new Map<string, HTMLElement>();
  const name = ({ of }: Line) => (of.keeps ? `Delete ${of.keeps.length === 1 ? `“${of.keeps[0]}”` : `${of.keeps.length} events`}` : of.project ? capital(placeOf(of)) : "Calendar");
  const hint = ({ part, of }: Line) => (part === "always" ? `Always allowed since ${dayWords(props.store, of.since!)}` : part === "hour" ? `${WORDS[of.hour_level!]}, until ${props.store.clock(of.until!)}` : `You said no on ${dayWords(props.store, of.refused_at!)}`);
  const agent = () => props.device.name ?? "Device";
  const save = async (send: (key: string) => Promise<unknown>, text?: string) => {
    if (busy()) return;
    setBusy(true);
    const key = crypto.randomUUID();
    const ok = await attempt(() => send(key));
    await props.reload();
    setBusy(false);
    if (ok && text) undoNote(text, () => attempt(async () => { await props.store.api.post("/agent_access/undo", { key }); await props.reload(); }));
  };
  const end = async (line: Line) => {
    const all = lines(), at = all.indexOf(line);
    const beside = all[at + 1] ?? all[at - 1];
    await save((key) => props.store.api.delete(`/agent_access/${line.of.id}?part=${line.part}&key=${key}`), line.part === "no" ? `${agent()} can ask for ${line.of.keeps ? "this" : name(line)} again` : `Ended access to ${name(line)}`);
    if (dropped() && beside) buttons.get(beside.key)?.focus();
  };
  // Below or at the connection's own level a choice would promise what isn't so.
  const levels = ({ of }: Line) => { const own = props.own(of.area); return own === "full" ? [] : LEVELS.filter((level) => level === of.level || LEVELS.indexOf(level) > LEVELS.indexOf(own as AccessLevel)); };
  return (
    <For each={lines().map((l) => l.key)}>{(key) => {
      const line = createMemo((was: Line) => lines().find((l) => l.key === key) ?? was, lines().find((l) => l.key === key)!);
      const ref = (el: HTMLElement) => buttons.set(key, el);
      return (
        <Row label={name(line())} hint={hint(line())}>
          <Show when={line().part === "always"} fallback={
            <Button ref={ref} size="sm" variant="outline" aria-label={line().part === "no" ? `Let it ask again: ${name(line())}` : `End now: ${name(line())}`} onClick={() => void end(line())}>{line().part === "no" ? "Let it ask again" : "End now"}</Button>
          }>
            <div class="row agent-level">
              <Show when={levels(line()).length > 1} fallback={<span class="hint">{WORDS[line().of.level!]}</span>}>
                <LevelControl label={name(line())} levels={levels(line())} value={line().of.level!} onChange={(level) => void save((k) => props.store.api.patch(`/agent_access/${line().of.id}`, { level, key: k }))} />
              </Show>
              <IconButton ref={ref} size="sm" label={`Remove access to ${name(line())}`} onClick={() => void end(line())}><X size={16} aria-hidden="true" /></IconButton>
            </div>
          </Show>
        </Row>
      );
    }}</For>
  );
}
