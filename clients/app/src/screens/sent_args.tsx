import { createSignal, For, Show } from "solid-js";
import type { AiAction } from "../types";
import { Button } from "~/ui/button";
import "../styles/sent-args.css";

// "issue_number" and "issueNumber" as "Issue number".
function named(key: string) {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
}

const isPlain = (value: unknown) => typeof value !== "object" || value === null;

export function asText(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "string") return value || "Empty";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value !== "object") return String(value);
  const under = (inner: unknown) => `\n${asText(inner).replace(/^/gm, "  ")}`;
  if (Array.isArray(value)) {
    if (!value.length) return "None";
    const items = value.map(asText);
    // An item with lines of its own would read as several.
    if (!value.every(isPlain) || items.some((item) => item.includes("\n"))) return items.map((item) => `- ${item.replace(/\n/g, "\n  ")}`).join("\n");
    return items.join(items.some((item) => item.includes(",")) ? "\n" : ", ");
  }
  const entries = Object.entries(value);
  if (!entries.length) return "None";
  return entries.map(([key, inner]) => {
    const text = asText(inner);
    return `${named(key)}:${isPlain(inner) && !text.includes("\n") || text === "None" ? ` ${text}` : under(inner)}`;
  }).join("\n");
}

// The arguments that place the change, when its title already gives them:
// "Comment on mona/notes#12".
function inTitle(action: AiAction): string[] {
  const { owner, repo, issue_number, pullNumber } = action.arguments || {};
  const words = action.summary.split(/\s+/).map((word) => word.replace(/:$/, ""));
  const place = `${asText(owner)}/${asText(repo)}`;
  if (words.includes(`${place}#${asText(issue_number ?? pullNumber)}`)) return ["owner", "repo", issue_number === undefined ? "pullNumber" : "issue_number"];
  return words.includes(place) ? ["owner", "repo"] : [];
}

// GitHub replaces these lists with the ones an edit sends.
const REPLACED = ["labels", "assignees"];

function rows(action: AiAction): [name: string, text: string][] {
  const left = inTitle(action);
  return Object.entries(action.arguments || {}).filter(([key]) => !left.includes(key)).map(([key, value]) => {
    if (action.tool.endsWith("__github_edit_issue") && REPLACED.includes(key) && Array.isArray(value)) {
      return value.length ? [`Replace ${key} with`, asText(value)] : [named(key), `Remove all ${key}`];
    }
    return [named(key), asText(value)];
  });
}

// Signs that turn or hide the text around them, so that it reads as something
// else than what is sent, by their codes.
const shown = (text: string) => text.replace(/[\u200b\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu, (sign) => `[U+${sign.codePointAt(0)!.toString(16).toUpperCase()}]`);

// What a change sends to another service, all of it, for the member to read
// before accepting.
export function SentArgs(props: { action: AiAction; class?: string | undefined }) {
  return (
    <Show when={rows(props.action).length}>
      <dl class={`sent-args ${props.class ?? ""}`}>
        <For each={rows(props.action)}>{([name, text]) => <div><dt>{name}</dt><Sent text={text} /></div>}</For>
      </dl>
    </Show>
  );
}

const LINES = 12;
const CHARS = 1200;

// Cut by its length, not its height, which is 0 while a closed fold holds it.
function Sent(props: { text: string }) {
  const [all, setAll] = createSignal(false);
  const long = () => props.text.length > CHARS || props.text.split("\n").length > LINES;
  return (
    <dd>
      <span class="sent-text" classList={{ cut: long() && !all() }}>{shown(props.text)}</span>
      <Show when={long()}>
        <Button variant="link" size="sm" tone="quiet" class="h-auto p-0" aria-expanded={all()} onClick={() => setAll(!all())}>{all() ? "Less" : "More"}</Button>
      </Show>
    </dd>
  );
}
