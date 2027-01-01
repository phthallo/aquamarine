import { createEffect, createSignal, For, on, Show } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { AiProvider } from "../types";
import { Button } from "~/ui/button";
import { PersonPicture } from "~/ui/person_picture";
import { attempt } from "../notify";
import { Gate } from "./gate";
import {
  ANSWER_MAX, PICTURED, QUESTIONS, answerNames, mergeFacts, normalise, uniqueFacts,
  type Fact, type FollowUp, type MemberAnswers, type Question
} from "../onboarding_plan";
import "../styles/later/gate.css";
import "../styles/onboarding.css";

const NO_ANSWERS: MemberAnswers = { working_on: null, days: null, dropping: null, people: null };

// Where a provider's requests go, for the line that says so.
function providerHost(p: AiProvider) {
  try {
    return new URL(p.base_url || p.endpoint).host;
  } catch {
    return p.kind === "anthropic" ? "api.anthropic.com" : "";
  }
}

// The questions whose answers only the AI uses, asked once, right after the
// person connects a model (`Store.needsQuestions`). Each answer may get one
// follow-up from the model, in the question's place. Answers are saved as
// they are given, so a reload goes on at the same question, and the last one
// puts them where the assistant reads them.
export function AiQuestions(props: { store: Store }) {
  const store = useStore(props.store);
  const api = () => props.store.api;
  // Those setup left, as positions in QUESTIONS. None until they have loaded.
  const [owed, setOwed] = createSignal<number[]>([]);
  const [at, setAt] = createSignal(0);
  const [asking, setAsking] = createSignal<string | null>(null);
  const [answers, setAnswers] = createSignal(NO_ANSWERS);
  const [followUps, setFollowUps] = createSignal<Partial<Record<Question, FollowUp>>>({});
  const [facts, setFacts] = createSignal<Fact[]>([]);
  const [draft, setDraft] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [model, setModel] = createSignal<AiProvider | null>(null);
  // Set once a request fails; the other questions go on without the model.
  const [modelDown, setModelDown] = createSignal("");
  const withModel = () => props.store.aiEnabled && !!model() && !modelDown();
  const question = () => QUESTIONS[owed()[at()]];
  const last = () => at() === owed().length - 1;
  const seen = new Set<string>();
  // True while a letter typed is drawn, which lands without the outline.
  let quiet = true;

  async function load() {
    try {
      const [{ member }, ai] = await Promise.all([props.store.onboarding(), api().aiSettings().catch(() => null)]);
      const left = QUESTIONS.flatMap((q, i) => (member.owed?.includes(q.id) ? [i] : []));
      if (!left.length) return props.store.endQuestions();
      setModel(ai?.providers.find((p) => p.selected) ?? ai?.providers[0] ?? null);
      setAnswers({ ...NO_ANSWERS, ...member.answers });
      setFollowUps(member.follow_ups);
      setFacts(uniqueFacts(member.facts));
      setOwed(left);
      show(Math.max(0, left.indexOf(member.at)), false);
      quiet = false;
    } catch {
      props.store.endQuestions(true);
    }
  }
  void load();

  function show(i: number, followUp: boolean) {
    setAt(i);
    const { id } = question();
    const asked = followUp ? followUps()[id] : undefined;
    setAsking(asked?.question ?? null);
    setDraft((asked ? asked.answer : answers()[id]) ?? "");
  }

  const member = () => ({
    at: owed()[at()],
    answers: answers(),
    // A follow-up left out keeps the server's saved one, so a dropped one goes as null.
    follow_ups: Object.fromEntries(QUESTIONS.map((q) => [q.id, followUps()[q.id] ?? null])),
    facts: facts()
  });
  const save = () => api().updateOnboarding(null, { member: member() }).catch(() => {});

  // Keeps the answer (none when skipped). With a model, an answer to a
  // question gets one follow-up in its place, and each answer replaces
  // the facts known for that question.
  async function answer(skipped: boolean) {
    if (busy()) return;
    const { id } = question();
    const text = skipped ? null : draft().trim().slice(0, ANSWER_MAX) || null;
    const followUp = asking();
    const changed = !followUp && text !== answers()[id];
    if (followUp) setFollowUps({ ...followUps(), [id]: { question: followUp, answer: text } });
    else setAnswers({ ...answers(), [id]: text });
    // A changed answer gets a new follow-up; the old one may ask about
    // something no longer said. No answer keeps nothing the model made of
    // an earlier one.
    if (changed || (!followUp && !text)) {
      const { [id]: _dropped, ...rest } = followUps();
      setFollowUps(rest);
    }
    if (!followUp && !text) setFacts(facts().filter((f) => f.question !== id));
    let ask: string | null = null;
    setBusy(true);
    if (text && withModel()) {
      try {
        // Only other questions' facts: this answer's own are made again.
        const known = facts().filter((f) => f.question !== id);
        const reply = await api().onboardingFollowUp({ question: id, answers: answers(), follow_ups: followUps(), facts: known });
        setFacts(mergeFacts(facts(), id, reply.facts));
        if (!followUp) ask = reply.follow_up;
      } catch {
        setModelDown(`${model()!.name} could not be reached. Your answers are kept.`);
      }
    }
    if (!ask && last()) await attempt(() => props.store.finishQuestions({ member: member() }));
    setBusy(false);
    if (ask) {
      setAsking(ask);
      setDraft("");
    } else if (!last()) show(at() + 1, false);
    else return;
    void save();
  }

  function back() {
    if (asking()) return show(at(), false);
    show(at() - 1, !!followUps()[QUESTIONS[owed()[at() - 1]].id]);
  }

  function remove(gone: (f: Fact) => boolean) {
    setFacts(facts().filter((f) => !gone(f)));
    void save();
  }

  const factsOf = (kind: Fact["kind"]) => facts().filter((f) => f.kind === kind);
  const people = () => {
    const named = factsOf("person").flatMap((f) => {
      const name = f.value?.name;
      return name ? [{ name, role: f.value?.role, remove: () => remove((x) => x.kind === "person" && normalise(x.value?.name || "") === normalise(name)) }] : [];
    });
    if (named.length || !owed().length) return named;
    return answerNames(question().id === "people" && !asking() ? draft() : answers().people).slice(0, PICTURED).map((name) => ({ name }));
  };
  const prefs = () => store().preferences;
  const picture = (
    <PersonPicture
      name={store().me?.user.name || ""}
      workspace={store().workspaceName}
      hours={{ start: String(prefs().work_start || "09:00"), end: String(prefs().work_end || "17:00"), days: (prefs().work_days as string[]) || [] }}
      projects={[...store().projects.values()].filter((p) => !p.archived_at).slice(0, PICTURED).map((p) => ({ name: p.name }))}
      weekly={factsOf("weekly").flatMap((f) => (f.value?.days?.length ? [{ label: f.value.label || f.text, days: f.value.days, start: f.value.start, end: f.value.end }] : []))}
      people={people()}
      lines={factsOf("note").map((f) => ({ text: f.text, remove: () => remove((x) => x === f) }))}
      seen={seen}
      quiet={() => quiet}
    />
  );

  let answerBox: HTMLTextAreaElement | undefined;
  // Each question opens at the top, in its answer box, which the heading labels.
  createEffect(on([owed, at, asking], () => queueMicrotask(() => {
    for (const el of [answerBox?.closest(".gate-main"), answerBox?.closest(".gate")]) if (el) el.scrollTop = 0;
    answerBox?.focus();
  })));

  return (
    <Gate wide picture={picture}>
      <Show when={owed().length}>
        <div class="onboarding">
          <div class="onb-above">
            <ol class="onb-dots" aria-label="Questions">
              <For each={owed()}>{(q, i) => <li classList={{ on: i() <= at() }} aria-current={i() === at() ? "step" : undefined}><span class="sr-only">{QUESTIONS[q].text}</span></li>}</For>
            </ol>
            <Show when={asking() && answers()[question().id]}><p class="onb-said" id="onb-said">{answers()[question().id]}</p></Show>
          </div>
          <h1 id="onb-title">{asking() ?? question().text}</h1>
          <Show when={modelDown()}><p class="muted" role="status">{modelDown()}</p></Show>
          <div class="stack">
            <textarea
              ref={answerBox}
              class="onb-answer"
              aria-labelledby="onb-title"
              aria-describedby={asking() && answers()[question().id] ? "onb-said" : undefined}
              aria-keyshortcuts="Control+Enter"
              maxlength={ANSWER_MAX}
              rows={asking() ? 2 : 4}
              placeholder={question().id === "people" && !withModel() && !asking() ? "Names, separated by commas" : undefined}
              value={draft()}
              onInput={(e) => { quiet = true; setDraft(e.currentTarget.value); quiet = false; }}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
                e.preventDefault();
                void answer(false);
              }}
            />
            <Show when={withModel() && at() === 0 && !asking() && providerHost(model()!)}>
              <p class="muted">Answers are sent to {providerHost(model()!)} to write follow-ups.</p>
            </Show>
            <div class="row gate-actions">
              <Show when={asking() || at() > 0}><Button size="lg" variant="ghost" class="onb-back" onClick={back} disabled={busy()}>Back</Button></Show>
              <Button size="lg" onClick={() => answer(false)} disabled={busy()}>
                <Show when={busy()}><span class="spinner" aria-hidden="true" /></Show>
                {last() ? "Done" : "Next"}
              </Button>
              <Button size="lg" variant="ghost" onClick={() => answer(true)} disabled={busy()}>Skip</Button>
            </div>
          </div>
        </div>
      </Show>
    </Gate>
  );
}
