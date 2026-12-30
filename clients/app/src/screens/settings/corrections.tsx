// What the member refused of the assistant's proposals, and the rules they made
// of it (docs/behaviour/ai/corrections.md), below About me.
import { Show } from "solid-js";
import { X } from "lucide-solid";
import { labelOf } from "../../change_detail";
import { fmtDayLabel, fmtRelative } from "../../format";
import type { Store } from "../../store";
import { readAgain } from "../../suggest_decisions";
import type { SuggestionDecision } from "../../types";
import { IconButton } from "~/ui/icon-button";
import { removeItem, SettingsList, useLoad } from "./row";
import "../../styles/facts.css";

const KINDS: Record<string, string> = { task: "Task", event: "Event", note: "Note", person: "Person", link: "Link", check: "Mistake", file: "Filing" };
const DAY = /^\d{4}-\d\d-\d\d(?=$|T)/;

// A value as it is stored: text, a time as YYYY-MM-DDTHH:MM, or the start of a
// long text.
function shown(value: unknown): string {
  if (Array.isArray(value)) return value.map(shown).join(", ");
  const text = typeof value === "object" && value ? String((value as { start?: string }).start ?? "") : String(value ?? "");
  return DAY.test(text) ? [fmtDayLabel(new Date(`${text.slice(0, 10)}T12:00`), ""), text.slice(11)].filter(Boolean).join(", ") : text;
}

// A change says what it was itself. A value that was replaced on a card has
// the title of its record as its text.
function words({ kind, data }: SuggestionDecision): string {
  if (!data) return "Encrypted";
  const [field, value] = Object.entries(data.fields ?? {})[0] ?? [];
  if (kind === "change" && field && !data.rule && data.text === (data.about?.title ?? "")) return `${labelOf(field)} “${shown(value)}”${data.text ? ` for “${data.text}”` : ""}`;
  return data.of || data.rule || kind === "change" ? data.text : `${KINDS[kind] ?? "Suggestion"} “${data.text}”`;
}

// The same without its kind, for the button that removes it.
const named = (d: SuggestionDecision) => (d.data?.text && d.kind !== "change" ? d.data.text : words(d));

export default function Corrections(props: { store: Store }) {
  const api = () => props.store.api;
  const { value, setValue } = useLoad(() => api().get<SuggestionDecision[]>("/corrections").catch((): SuggestionDecision[] => []));
  const remove = (d: SuggestionDecision) =>
    removeItem(d, setValue, { title: `Remove "${named(d)}"?`, body: "It can be suggested again.", action: "Remove" }, () => api().delete(`/corrections/${d.id}`), readAgain);
  return (
    <Show when={value()?.length}>
      <details class="facts">
        <summary>Corrections ({value()!.length})</summary>
        <SettingsList items={value()} error={null} retry={() => {}} empty="" label="Corrections">{(d) => (
          <div class="facts-row">
            <div>
              {words(d)}
              <div class="hint">{d.data?.rule ? "Rule" : fmtRelative(d.created_at)}</div>
            </div>
            <IconButton size="sm" label={`Remove "${named(d)}"`} onClick={() => remove(d)}><X size={16} aria-hidden="true" /></IconButton>
          </div>
        )}</SettingsList>
      </details>
    </Show>
  );
}
