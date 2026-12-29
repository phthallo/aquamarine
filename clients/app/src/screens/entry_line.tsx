import { createSignal, For, type JSX, Show } from "solid-js";
import { ChevronDown } from "lucide-solid";
import { blocksOf, isSentNotification, sentText, summaryText } from "../ai_session";
import { changeDetail } from "../change_detail";
import { changeText, doneWords } from "../done_words";
import { changes } from "../run_result";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { AiAction, AiBlock, AiRun } from "../types";
import type { Nav } from "./shell";
import { Button } from "../ui/button";
import { decideWithUndo } from "../ui/proposal-row";
import { ActionArgs, hasDetails } from "./ai_args";
import { stateOf } from "./ai_bar";
import { showChange } from "./ai_inline";
import { type Fold, shows } from "./today_tray";
import "../styles/entry_line.css";

// Words that say nothing new beside the changes themselves.
const PLAIN = new Set("a an the and to in on under of for your my it this i i've ive have also new note notes list section page task tasks event events entry entries item items".split(" "));
const ADDED = ["added", "saved", "created", "put", "noted"];
const wordsOf = (text: string) => text.toLowerCase().replace(/’/g, "'").match(/[\p{L}\p{N}]+(?:'\p{L}+)*/gu) ?? [];

// Whether the AI's sentence only repeats the changes of its run: each sentence
// starts with what a change did ("Added"), and every other word is in the line,
// in PLAIN, or in both what the person wrote and what a change saved. Any other
// word, number or sign, a question and a "not" keep the sentence.
export function onlyRepeats(text: string, actions: AiAction[], said: string) {
  const plain = text.replace(/\*\*|`/g, "").trim();
  if (!actions.length || !/^[\p{L}\p{N}\s.,;:!'’"“”()–—-]+$/u.test(plain)) return false;
  const told = actions.map((a) => changeText(a, true));
  const verbs = new Set(told.map((t) => wordsOf(t)[0] ?? ""));
  if (verbs.has("added") || verbs.has("new")) for (const verb of ADDED) verbs.add(verb);
  verbs.delete("new");
  const saved = new Set(actions.flatMap((a) => Object.values(a.arguments).flat()).flatMap((value) => (typeof value === "string" ? wordsOf(value) : [])));
  // The line doesn't show an amount, which the AI can get wrong.
  const kept = wordsOf(said).filter((word) => saved.has(word) && !/\p{N}/u.test(word));
  const known = new Set([...PLAIN, ...verbs, ...kept, ...[...told, ...actions.map(summaryText)].flatMap(wordsOf)]);
  for (const word of known) if (/^(not?|never|only|already|except|without|instead|but|cannot)$|n't$/.test(word)) known.delete(word);
  return plain.split(/[.!]+(?=\s|$)/).map(wordsOf).filter((words) => words.length).every((words) => verbs.has(words[0]!) && words.every((word) => known.has(word)));
}

// What an entry's changes did, once all of them are done: one line under its
// words, with the one change, or a count that opens a row for each. Under it
// stands only what the line doesn't say. `at`: the entry's time, which tells
// its controls apart by name.
export function EntryLine(props: {
  store: Store; nav: Pick<Nav, "go" | "page" | "task">; at: string; fold: Fold; actions: AiAction[];
  // The person's words.
  said: string;
  // What else the line starts with, says and has a button for.
  before: JSX.Element; also: string[]; move: JSX.Element;
  // Takes back all that the line names.
  undo: (() => Promise<void>) | undefined;
  focusBox: () => void;
}) {
  const store = useStore(props.store);
  let line!: HTMLDivElement;
  const entry = () => `entry at ${props.at}`;
  const several = () => props.actions.length > 1;
  const also = () => props.also.map((text) => `, ${text.charAt(0).toLowerCase()}${text.slice(1)}`).join("");
  const undoLabel = () => (several() && (props.fold.undo()?.n ?? 0) > 1 ? "Undo all" : "Undo");
  const count = () => {
    const made = props.actions.filter((a) => a.status === "applied");
    const sent = made.filter(isSentNotification).length, n = made.length - sent;
    return [n ? changes(n) : "Undone", sent && sentText(sent).toLowerCase()].filter(Boolean).join(", ");
  };
  // The pressed Undo goes: the next one takes the focus, else the line's last button.
  const takeBack = async (e: MouseEvent, run: () => Promise<unknown>) => {
    const button = e.currentTarget as HTMLElement;
    const undos = () => [...line.querySelectorAll<HTMLElement>("[data-undo]")];
    const at = undos().indexOf(button);
    await run();
    if (button.isConnected || document.activeElement?.matches("input, textarea")) return;
    const next = undos()[at] ?? undos().at(-1) ?? [...line.querySelectorAll<HTMLElement>(".tray-ai > button")].at(-1);
    if (next) next.focus({ preventScroll: true });
    else props.focusBox();
  };
  const Undo = (undo: { label: string; name: string; run: () => Promise<unknown> }) => <Button variant="link" size="sm" class="tray-act" data-undo aria-label={undo.name} onClick={(e: MouseEvent) => void takeBack(e, undo.run)}>{undo.label}</Button>;
  const Did = (did: { action: AiAction }) => {
    const [details, setDetails] = createSignal(false);
    const words = () => (did.action.status === "applied" ? doneWords(did.action) : null);
    const name = () => words()?.name ?? summaryText(did.action);
    // An update's summary names only its fields: "due date".
    const rest = () => {
      const sets = /_(update|schedule)$/.test(did.action.tool) ? changeDetail(store(), did.action) : [];
      return sets.length ? `: ${sets.join(", ")}` : words()?.rest;
    };
    const show = () => { if (!showChange(props.store, props.nav, did.action)) setDetails(!details() && hasDetails(did.action, props.store)); };
    return (
      <>
        {words() && `${words()!.lead} `}
        <Button variant="link" tone="quiet" size="sm" class="tray-did" aria-label={`${name()}, ${entry()}`} title={summaryText(did.action)} onClick={show}>{name()}</Button>
        {words() && rest()}{stateOf(did.action) && ` ${stateOf(did.action)}`}
        <Show when={details()}><div class="ai-args"><ActionArgs action={did.action} store={props.store} /></div></Show>
      </>
    );
  };
  // What the last Undo of everything left in place.
  const kept = () => props.fold.runs().flatMap((run) => [...store().ai.bulks].flatMap(([key, b]) => (key.startsWith(`${run.id}:`) && b.verb === "undo" && !b.running ? b.failed : [])))
    .filter((f) => store().ai.latest(f.action).status === "applied");
  const skip = (run: AiRun, block: AiBlock) => block.type === "covered" || block.type === "proposals"
    || (block.type === "text" && onlyRepeats(block.text, run.actions, props.said));
  const talks = () => props.fold.replied() || props.fold.runs().some((run) => blocksOf(run).some((b) => shows(b) && !skip(run, b)));
  return (
    <div class="tray-done" ref={line}>
      <div class="tray-ai">
        {props.before}
        <Show when={several()} fallback={<span><Did action={props.actions[0]} />{also()}</span>}>
          <span>
            <button type="button" class="tray-ai-toggle" aria-expanded={props.fold.open()} aria-label={`${count()}, ${entry()}`} onClick={() => props.fold.toggle()}>{count()}<ChevronDown size={12} aria-hidden="true" /></button>{also()}
          </span>
        </Show>
        {props.move}
        <Show when={props.undo}>{(run) => <Undo label={undoLabel()} name={`${undoLabel()}, ${entry()}`} run={() => run()()} />}</Show>
        <Show when={props.fold.reply()}>{(reply) => <Button variant="link" size="sm" class="tray-act" aria-label={`Reply, ${entry()}`} onClick={() => reply()()}>Reply</Button>}</Show>
      </div>
      <Show when={several() && props.fold.open()}>
        <ul class="tray-changes">
          <For each={props.actions.map((a) => a.id)}>{(id) => {
            const action = () => props.actions.find((a) => a.id === id)!;
            return (
              <li>
                <span><Did action={action()} /></span>
                <Show when={action().status === "applied" && action().undoable}><Undo label="Undo" name={`Undo ${changeText(action())}, ${entry()}`} run={() => decideWithUndo(props.store, action(), "undo")} /></Show>
              </li>
            );
          }}</For>
        </ul>
      </Show>
      <Show when={kept().length}><p class="tray-kept" role="status">Couldn't undo {kept().map((f) => `“${changeText(store().ai.latest(f.action))}”`).join(", ")}: {kept()[0].error}</p></Show>
      <Show when={talks()}><div class="tray-reply tray-talk">{props.fold.talk(skip)}</div></Show>
    </div>
  );
}
