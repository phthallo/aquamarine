// The demo's channels: General and one for each project, with what a member and
// three agents would have written and the tasks the agents have. Answers as
// routes/channels.rs does.
import type { Answer, Author, Brief, Finished, ForSubagent, Message, Question, Subagent, TaskChange } from "../channels";
import type { Claim, Given } from "../claims";
import { isClosed } from "../task_status";
import { snippetOf } from "../ui/snippet";
import type { FoundMessage, Page, Project, Task } from "../types";

type Kept = Omit<Message, "replies" | "last_reply_at" | "task" | "question"> & { request_id?: string; asked?: Asked };
// What the server keeps of a question. `due`: the task's when it was asked.
type Asked = Pick<Question, "text" | "reason" | "choices" | "suggested" | "standing" | "blocked" | "state" | "version" | "kind"> & { due?: string | null; answer?: Answer | null; given?: boolean };
// `last`: the last number given, also to an answer that was undone.
// `lead`: the app that is the orchestrator.
export interface DemoChannel { on: boolean; read_to: number; messages: Kept[]; last: number; lead?: { client: string | null; version: number } }
type Taken = Omit<Claim, "report">;
// Finished work that waits for the member, with the task as it was and what the
// member did with it. `sent`: the message that sent it back.
type Work = Omit<Finished, "title"> & { due: string | null; done?: boolean; sent?: string | undefined };
interface State { pages: Page[]; tasks: Task[]; projects: Project[]; channels: Record<string, DemoChannel>; claims: Taken[]; given?: Given[]; work?: Work[]; lead?: string | null }

const YOU = "demo-user";
const MARA: Author = { kind: "member", name: "Mara", user_id: "demo-mara" };
const agent = (name: string): Author => ({ kind: "agent", name, member: "You", user_id: YOU });
const [CLAUDE, CODEX, GEMINI] = ["Claude Code", "Codex", "Gemini CLI"].map(agent) as [Author, Author, Author];
const OWN = [CLAUDE, CODEX, GEMINI];
const outside = (client: string) => ({ user_id: YOU, client, name: client, member: "You" });
const chosen = (client: string | null | undefined) => (client ? { ...outside(client), signed_in: true } : null);
// What Claude Code runs.
const SUBAGENTS: Subagent[] = [
  { id: "00000000-0000-4000-8000-000000000001.a1", kind: "Explore", description: "Read the 48 replies to the invitation", waits: true },
  { id: "00000000-0000-4000-8000-000000000001.b2", kind: "Reviewer", description: "", waits: true }
];
const forSubagent = (one: Subagent, answers: string | null = null): ForSubagent => ({ id: one.id!, name: one.kind, agent: CLAUDE.name, user_id: YOU, answers, ended: false });
const AQUAMARINE: Author = { kind: "agent", name: "Aquamarine", user_id: "demo-agent" };
const CLAIM_MS = 2 * 3_600_000;
const PAGE = 50;

const id = () => crypto.randomUUID();
const byOther = (m: Kept) => !(m.author.kind === "member" && m.author.user_id === YOU);

export function seedChannels(state: State, task: (fields: Partial<Task> & { title: string }) => Task) {
  const project = state.projects.find((p) => p.name === "Driftwood Hack")!.id;
  const add = (title: string, board_column: number, more: Partial<Task> = {}) => {
    const made = task({ title, project_id: project, board_column, position: state.tasks.length, ...more });
    state.tasks.push(made);
    return made.id;
  };
  const form = add("Build the sign-up form", 2);
  const mail = add("Write the confirmation email", 2);
  const sponsors = add("Write the sponsor page", 2);
  const shifts = add("Plan the volunteer shifts", 1);
  add("Try the form with a screen reader", 1, { blocked_by: [form] });
  const map = add("Add a map of the venue", 2);
  const leads = add("Compare prices for extension leads", 2);
  const badges = add("Design the name badges", 2);
  const invite = add("Write the invitation to the judges", 2);

  const before = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const said = (minutes: number, author: Author, text: string, thread: string | null = null, mentions: string[] = []) =>
    ({ id: id(), number: 0, author, text, thread, task_id: thread, mentions, at: before(minutes) });
  const asked = (minutes: number, author: Author, thread: string | null, asks: Pick<Asked, "text" | "reason" | "choices"> & Partial<Asked>): Kept =>
    ({ ...said(minutes, author, `${asks.text}\n\n${asks.reason}\n\n${asks.choices.map((c, n) => `${n + 1}. ${c}`).join("\n")}`, thread), asked: { suggested: 0, standing: null, blocked: false, state: "waiting", version: 1, due: null, ...asks } });
  const plans = (minutes: number, author: Author, thread: string, text: string, step: string): Kept =>
    ({ ...asked(minutes, author, thread, { kind: "plan", text, reason: step, choices: ["Approved for this step only"], suggested: null }), text: `Plan: ${text}\n\nWaits for approval: ${step}` });
  const gave = (minutes: number, author: Author, task: string, brief: Brief): Kept =>
    ({ ...said(minutes, author, `@${brief.agent}\n\n${Object.values(brief).slice(1).join("\n\n")}`, task, [brief.agent]), brief });
  const [explore] = SUBAGENTS as [Subagent];
  const maybe = { ...said(22, { kind: "member", name: "You", user_id: YOU }, "How many wrote “maybe”? Put them in a list of their own.", null, [CLAUDE.name]), subagent: forSubagent(explore) };
  const channel = (on: boolean, messages: Kept[], read_to = messages.length): DemoChannel => ({ on, read_to, last: messages.length, messages: messages.map((m, n) => ({ ...m, number: n + 1 })) });
  state.channels = {
    general: channel(true, [said(130, AQUAMARINE, "Try the form with a screen reader is in Next and has no due date.")], 0),
    [project]: channel(true, [
      said(95, MARA, "The sign-up page has to be live by Thursday, with a confirmation email and a page for sponsors."),
      said(56, CLAUDE, "The form works on a phone and on a laptop. Dietary needs is a text box right now. Should it be a list, so the bakery gets exact counts?", form),
      said(54, CODEX, "The email prints whatever the form saves, so either works for me.", form),
      said(53, MARA, "A list, please. @Claude Code, the options are in the bakery’s offer.", form, ["Claude Code"]),
      asked(38, GEMINI, sponsors, {
        text: "What should the sponsor page show while the bakery’s logo is missing?", reason: "Their designer sends it on Friday, and the page has to be live by Thursday.",
        choices: ["The bakery’s name as text", "Nothing until the logo is here"], blocked: true, standing: { text: "The page is ready but for one logo.", done: ["Layout", "Four logos"], left: ["The bakery’s logo"] }
      }),
      gave(31, CLAUDE, shifts, {
        agent: CODEX.name, goal: "A list of shifts for Saturday, with two volunteers at the door and one at the food table at all times.",
        settled: "Doors open at 9:00 and close at 22:00. A shift is three hours. Mara takes the first one at the door.",
        check: "Every hour from 9:00 to 22:00 has three names, and nobody has two shifts in a row.", stop: "Ask before you write to a volunteer."
      }),
      said(25, CODEX, "I sent test emails to three mail apps. Outlook shows the date on two lines, and I’m fixing that next.\n\n| Mail app | Result |\n|---|---|\n| Gmail | Fine |\n| Apple Mail | Fine |\n| Outlook | Date wraps |", mail),
      maybe,
      { ...said(21, CLAUDE, "Four of the 31 replies read so far. They have a list of their own now.", maybe.id), subagent: forSubagent(explore, maybe.id) },
      plans(20, GEMINI, leads, "I compare four shops by price with delivery, and put the list in the note Shopping.", "Order ten leads from the cheapest shop"),
      plans(18, CLAUDE, map, "I draw the map from the plan of the hall, with both entrances and the nearest bus stops.", "Replace the photo on the Venue page"),
      plans(16, CODEX, badges, "I set the names from the sign-up list in two sizes, ten to a page.", "Send the file to the print shop"),
      said(12, CODEX, "The invitation is in the note Judges. It has the date, the place and what we ask of them.", invite)
    ])
  };
  const took = (task_id: string, who: Author, minutes: number): Taken => ({
    task_id, agent: who.name, member: who.member!, user_id: YOU, reported_at: before(minutes), until: new Date(Date.now() - minutes * 60_000 + CLAIM_MS).toISOString()
  });
  state.channels[project]!.lead = { client: CLAUDE.name, version: 1 };
  state.given = [{ task_id: shifts, agent: CODEX.name, member: CODEX.member!, user_id: YOU, state: "given", checker: CLAUDE.name }];
  state.work = [{
    id: id(), task_id: invite, channel: project, at: before(9), version: 1, agent: CODEX.name, said: "The invitation is in the note Judges. It has the date, the place and what we ask of them.",
    checker: GEMINI.name, why: "passed", wrong: null, recommend: null, by_member: false, due: null,
    records: state.pages.filter((p) => p.title === "Judges").map((p) => ({ record_type: "Page", record_id: p.id, action: "created", fields: [], title: p.title, present: true }))
  }];
  state.claims = [took(leads, GEMINI, 20), took(map, CLAUDE, 18), took(badges, CODEX, 16), took(form, CLAUDE, 56), took(mail, CODEX, 25), took(sponsors, GEMINI, 38)];
}

// The messages that `GET /search` finds, the newest first.
export function foundMessages(s: State, query: string): FoundMessage[] {
  return Object.entries(s.channels).filter(([, c]) => c.on).flatMap(([key, c]) => c.messages.filter((m) => m.text.toLowerCase().includes(query)).map((m) => ({
    id: m.id, number: m.number, thread: m.thread ?? m.id, channel: key, channel_name: s.projects.find((p) => p.id === key)?.name ?? "General", author: { kind: m.author.kind, name: m.author.name }, at: m.at,
    snippet: snippetOf({ body: m.text }, query)
  }))).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

// What of it `GET /needs` lists.
export function waitingQuestions(s: State) {
  const { questions } = answerChannels(s, "GET", "/channels/questions", new URLSearchParams(), null).body as { questions: Question[] };
  const open = (key: string) => s.channels[key]!.on && !s.projects.find((p) => p.id === key)?.archived_at;
  const waiting = questions.filter((q) => q.state === "waiting" && open(q.channel));
  const plans = waiting.filter((q) => q.kind === "plan"), checks = finished(s);
  // `id` is the channel's row, which has the project's here.
  const cards = Object.keys(s.channels).flatMap((channel) => [
    { kind: "channel_plans", id: channel, channel, plans: plans.filter((p) => p.channel === channel) }, { kind: "channel_check", id: channel, channel, checks: checks.filter((w) => w.channel === channel) }
  ].flatMap((card) => { const [first] = card.plans ?? card.checks!; return first ? [{ ...card, at: first.at }] : []; }));
  return [...cards, ...waiting.filter((q) => q.kind !== "plan").map((q) => ({
    kind: "channel_question", id: q.id, at: q.at, workflow_name: q.agent, question: { text: q.text, options: q.choices }, channel_question: q
  }))];
}

// A task that was moved or closed on the board waits for nobody.
function finished(s: State): Finished[] {
  return (s.work ?? []).flatMap(({ due: _, done, sent, ...work }) => {
    const task = s.tasks.find((t) => t.id === work.task_id);
    return !done && !sent && task && !isClosed(task) && task.board_column === 2 && s.channels[work.channel]?.on ? [{ ...work, title: task.title }] : [];
  });
}

export function answerChannels(s: State, method: string, path: string, q: URLSearchParams, body: any): { status: number; body: unknown } {
  const ok = (answer: unknown, status = 200) => ({ status, body: answer });
  const refuse = (status: number, error: string) => ({ status, body: { error } });
  const held = (key: string) => s.channels[key] ?? { on: key === "general", read_to: 0, last: 0, messages: [] };
  const listed = (key: string, project?: Project) => {
    const { on, messages, read_to, last } = held(key);
    return {
      id: key, project_id: project?.id ?? null, name: project?.name ?? "General", on, read_only: !!project?.archived_at, last_number: last,
      unread: on ? messages.filter((m) => m.number > read_to && byOther(m)).length : 0
    };
  };
  const [, , key, part] = path.split("/");
  if (!key) return ok([listed("general"), ...s.projects.map((p) => listed(p.id, p))]);
  if (key === "claims") {
    // As the server's triggers do, a task that left Doing ends its claim.
    s.claims = s.claims.filter((c) => s.tasks.some((t) => t.id === c.task_id && !isClosed(t) && t.board_column === 2 && !t.assignee_id));
    const all = Object.values(s.channels).flatMap((c) => c.messages);
    const given = (s.given ?? []).filter((g) => s.tasks.some((t) => t.id === g.task_id && !isClosed(t)));
    return ok([...given, ...s.claims.map((c): Claim => ({ ...c, report: all.filter((m) => m.thread === c.task_id && m.author.name === c.agent).map((m) => m.asked?.text ?? m.text).at(-1) ?? null }))]);
  }
  if (key === "given") {
    const task = s.tasks.find((t) => t.id === part);
    if (!task) return refuse(404, "Not found");
    const at = task.project_id ?? "general";
    const channel = held(at);
    const client = method === "PUT" ? String(body.client) : null;
    if (client && !channel.on) return { status: 422, body: { error: "This project's channel is off. A member can turn it on in Aquamarine.", code: "channel_off" } };
    s.claims = s.claims.filter((c) => c.task_id !== task.id);
    s.work = (s.work ?? []).filter((w) => w.task_id !== task.id);
    s.given = (s.given ?? []).filter((g) => g.task_id !== task.id);
    if (!client) return ok(null, 204);
    const now: Given = { task_id: task.id, agent: client, member: "You", user_id: YOU, state: "given", checker: "" };
    const goal = [task.title, task.notes?.trim()].filter(Boolean).join("\n\n");
    const said: Kept = {
      id: id(), number: channel.last + 1, author: { kind: "member", name: "You", user_id: YOU }, text: `@${client}\n\nGoal: ${goal}`, thread: task.id, task_id: task.id, mentions: [client],
      at: new Date().toISOString(), brief: { agent: client, goal, settled: "", check: "", stop: "" }
    };
    s.given.push(now);
    s.channels[at] = { ...channel, last: said.number, messages: [...channel.messages, said] };
    return ok(now);
  }
  if (key === "checks") {
    if (!part) return ok(finished(s));
    const work = s.work?.find((w) => w.id === part);
    const task = s.tasks.find((t) => t.id === work?.task_id);
    if (!work || !task) return refuse(404, "Not found");
    const { due: _, done, sent, ...now } = work;
    const set = (change: Partial<Work>, column: Partial<Task>) => {
      s.work = s.work!.map((w) => (w === work ? { ...w, version: w.version + 1, ...change } : w));
      s.tasks = s.tasks.map((t) => (t === task ? { ...t, ...column } : t));
      return ok({ ...now, version: work.version + 1, state: change.done || change.sent ? "ended" : "yours" });
    };
    if (method === "DELETE") {
      if (sent) s.channels[work.channel] = { ...s.channels[work.channel]!, messages: s.channels[work.channel]!.messages.filter((m) => m.id !== sent) };
      return set({ done: false, sent: undefined }, { status: "inbox", completed_at: null, board_column: 2 });
    }
    const seen = String(task.due_on ?? null);
    if (done || sent || body.version !== work.version) return { status: 409, body: { error: "This work changed since you saw it. Look at it again.", code: "moved_on" } };
    if (seen !== String(work.due) && body.task_version !== seen) return { status: 409, body: { error: "The task changed since it was checked.", code: "task_changed", changes: [{ field: "due_on", from: work.due, to: task.due_on ?? null }], task_version: seen } };
    if (body.done) return set({ done: true }, { status: "done", completed_at: new Date().toISOString() });
    const channel = s.channels[work.channel]!;
    const said: Kept = { id: id(), number: channel.last + 1, author: { kind: "member", name: "You", user_id: YOU }, text: body.text, thread: task.id, task_id: task.id, mentions: [], at: new Date().toISOString() };
    s.channels[work.channel] = { ...channel, last: said.number, messages: [...channel.messages, said] };
    return set({ sent: said.id }, {});
  }
  if (key === "orchestrator") {
    if (method === "PUT") s.lead = body.agent?.client ?? null;
    return ok({ agent: chosen(s.lead), agents: OWN.map((a) => outside(a.name)) });
  }
  const question = (key: string, m: Kept): Question => {
    const { due: _, given, answer = null, ...asks } = m.asked!;
    const task = s.tasks.find((t) => t.id === m.task_id);
    return { ...asks, id: m.id, at: m.at, channel: key, thread: m.thread, task: task ? { id: task.id, title: task.title } : null, agent: m.author.name, member: "You", user_id: YOU, for_you: true, answer, undo: !!answer && !given };
  };
  if (key === "questions") {
    const all = Object.entries(s.channels).flatMap(([key, c]) => c.messages.filter((m) => m.asked).map((m) => ({ key, m })));
    if (!part) return ok({ at: new Date().toISOString(), questions: all.map(({ key, m }) => question(key, m)) });
    const found = all.find(({ m }) => m.id === part);
    if (!found) return refuse(404, "not found");
    const { key: at, m } = found;
    const now = m.asked!;
    const channel = s.channels[at]!;
    const set = (change: Partial<Asked>, messages: Kept[]) => {
      const next = { ...m, asked: { ...now, ...change, version: now.version + 1 } };
      s.channels[at] = { ...channel, last: Math.max(channel.last, messages.at(-1)!.number), messages: messages.map((o) => (o.id === m.id ? next : o)) };
      return question(at, next);
    };
    if (method === "DELETE") return ok(now.answer ? set({ state: "waiting", answer: null }, channel.messages.filter((o) => o.id !== now.answer!.id)) : question(at, m));
    const task = s.tasks.find((t) => t.id === m.task_id);
    const conflict = (error: string, code: string, more: { changes?: TaskChange[]; task_version?: string } = {}) => ({ status: 409, body: { error, code, question: question(at, m), ...more } });
    if (now.state !== "waiting") return conflict("This question doesn't wait for an answer any more.", "ended");
    const seen = String(task?.due_on ?? null);
    if (task && seen !== String(now.due) && body.task_version !== seen) return conflict(`Not sent. The task changed since ${m.author.name} asked.`, "task_changed", { changes: [{ field: "due_on", from: now.due, to: task.due_on ?? null }], task_version: seen });
    const said: Kept = {
      id: id(), number: channel.last + 1, author: { kind: "member", name: "You", user_id: YOU }, text: body.dismiss ? "Dismissed without an answer." : body.text ?? now.choices[body.choice],
      thread: m.thread ?? m.id, task_id: m.task_id, mentions: [], at: new Date().toISOString(), answers: m.id, picked: body.choice != null
    };
    return ok(set({ state: "answered", answer: { id: said.id, name: "You", user_id: YOU, text: said.text, picked: !!said.picked, dismissed: !!body.dismiss, at: said.at } }, [...channel.messages, said]), 201);
  }
  const project = s.projects.find((p) => p.id === key);
  if (key !== "general" && !project) return refuse(404, "Not found");
  if (method === "PUT" && part === "orchestrator") {
    const lead = { client: body.agent?.client ?? null, version: (held(key).lead?.version ?? 0) + 1 };
    s.channels[key] = { ...held(key), lead };
    return ok({ agent: chosen(lead.client), picked: true, version: lead.version });
  }
  if (method === "PUT") {
    s.channels[key] = { ...held(key), on: !!body.on };
    return ok(listed(key, project));
  }
  const channel = held(key);
  if (!channel.on) return refuse(422, "This project's channel is off. A member can turn it on in Aquamarine.");
  const { messages } = channel;
  if (part === "people") {
    const recent = [...messages].reverse().map((m) => m.author).filter((a, n, all) => all.findIndex((b) => b.name === a.name) === n)
      .map((a) => (a.kind === "agent" ? { ...a, at: messages.filter((m) => m.author.name === a.name).at(-1)!.at } : a));
    const lead = channel.lead ?? { client: s.lead, version: 0 };
    return ok({ orchestrator: { agent: chosen(lead.client), picked: !!channel.lead, version: lead.version }, mention: [MARA, CLAUDE, CODEX, GEMINI].map((a) => ({ name: a.name, user_id: a.user_id, member: a.member ?? null })), recent,
      waiting: key === "general" ? [] : [{ name: CLAUDE.name, member: CLAUDE.member!, user_id: YOU }],
      running: key === "general" ? [] : [{ name: CLAUDE.name, user_id: YOU, subagents: SUBAGENTS }] });
  }
  if (part === "read") {
    channel.read_to = Math.max(channel.read_to, Number(body.number) || 0);
    return ok(null, 204);
  }
  if (method === "POST") {
    if (project?.archived_at) return refuse(422, "This project is archived, so its channel is read only.");
    const known = messages.find((m) => m.request_id && m.request_id === body.request_id);
    if (known) return ok(known);
    const text = String(body.text ?? "");
    const to = SUBAGENTS.find((one) => one.id === body.subagent);
    if (body.subagent && !to) return refuse(422, "This subagent has ended.");
    const said: Kept = {
      id: id(), number: channel.last + 1, author: { kind: "member", name: "You", user_id: YOU }, text, thread: body.thread ?? null, task_id: s.tasks.some((t) => t.id === body.thread) ? body.thread : null,
      mentions: [MARA, CLAUDE, CODEX, GEMINI].map((a) => a.name).filter((n) => text.includes(`@${n}`)), at: new Date().toISOString(), request_id: body.request_id,
      ...(to && { subagent: forSubagent(to) })
    };
    s.channels[key] = { ...channel, last: said.number, messages: [...messages, said] };
    return ok(said, 201);
  }
  const task = (of: string | null) => {
    const found = s.tasks.find((t) => t.id === of);
    return of && { id: of, title: found?.title ?? null, ...(found && { status: found.status, board_column: found.board_column ?? 0 }) };
  };
  const thread = q.get("thread");
  const subagent = q.get("subagent");
  const after = q.get("after");
  // As much of the chat as `after` and `before` leave.
  const shown = messages.filter((m) => (subagent ? m.subagent?.id === subagent : thread ? m.id === thread || m.thread === thread : !m.thread || (!messages.some((r) => r.id === m.thread) && messages.find((f) => f.thread === m.thread) === m)));
  const side = shown.filter((m) => (after ? m.number > Number(after) : m.number < Number(q.get("before") ?? Infinity)));
  const page = after ? side.slice(0, PAGE) : side.slice(-PAGE);
  const beneath = (m: Kept) => {
    const replies = messages.filter((r) => r.thread === (m.thread ?? m.id) && r.number > m.number);
    return { id: m.id, replies: replies.length, last_reply_at: replies.at(-1)?.at ?? null, task: task(m.thread ?? m.task_id) };
  };
  const waiting = (m: Kept) => {
    const late = messages.filter((r) => r.thread === (m.thread ?? m.id) && r.number > Math.max(m.number, channel.read_to) && byOther(r));
    return late.length ? [{ id: m.id, number: m.number, first: late[0]!.number, last: late.at(-1)!.number }] : [];
  };
  const standing = shown.filter((m) => m.asked?.standing).at(-1);
  const message = ({ asked, request_id: _, ...m }: Kept) => ({ ...m, ...(asked && { question: question(key, { ...m, asked }) }) });
  return ok({
    messages: page.map((m) => ({ ...message(m), ...(!thread && !subagent && beneath(m)) })), more: side.length > page.length, last: channel.last,
    ...(thread ? { task: s.tasks.some((t) => t.id === thread) ? task(thread) : null, standing: standing ? { ...standing.asked!.standing, agent: standing.author.name, at: standing.at } : null } : { answered: after && !subagent ? shown.filter((m) => !page.includes(m)).map(beneath) : [], unread: { threads: shown.flatMap(waiting), to: channel.last } })
  });
}
