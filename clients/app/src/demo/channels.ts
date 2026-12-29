// The demo's channels: General and one for each project, with what a member and
// three agents would have written and the tasks the agents have. Answers as
// routes/channels.rs does.
import type { Author, Message } from "../channels";
import type { Claim } from "../claims";
import { isClosed } from "../task_status";
import type { Project, Task } from "../types";

type Kept = Omit<Message, "replies" | "last_reply_at" | "task"> & { request_id?: string };
export interface DemoChannel { on: boolean; read_to: number; messages: Kept[] }
type Taken = Omit<Claim, "report">;
interface State { tasks: Task[]; projects: Project[]; channels: Record<string, DemoChannel>; claims: Taken[] }

const YOU = "demo-user";
const MARA: Author = { kind: "member", name: "Mara", user_id: "demo-mara" };
const agent = (name: string): Author => ({ kind: "agent", name, member: "You", user_id: YOU });
const [CLAUDE, CODEX, GEMINI] = ["Claude Code", "Codex", "Gemini CLI"].map(agent) as [Author, Author, Author];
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
  add("Try the form with a screen reader", 1, { blocked_by: [form] });
  add("Add a map of the venue", 0);

  const before = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const said = (minutes: number, author: Author, text: string, thread: string | null = null, mentions: string[] = []) =>
    ({ id: id(), number: 0, author, text, thread, task_id: thread, mentions, at: before(minutes) });
  const channel = (on: boolean, messages: Kept[], read_to = messages.length): DemoChannel => ({ on, read_to, messages: messages.map((m, n) => ({ ...m, number: n + 1 })) });
  state.channels = {
    general: channel(true, [said(130, AQUAMARINE, "Try the form with a screen reader is in Next and has no due date.")], 0),
    [project]: channel(true, [
      said(95, MARA, "The sign-up page has to be live by Thursday, with a confirmation email and a page for sponsors."),
      said(56, CLAUDE, "The form works on a phone and on a laptop. Dietary needs is a text box right now. Should it be a list, so the bakery gets exact counts?", form),
      said(54, CODEX, "The email prints whatever the form saves, so either works for me.", form),
      said(53, MARA, "A list, please. @Claude Code, the options are in the bakery’s offer.", form, ["Claude Code"]),
      said(38, GEMINI, "The sponsor page has the logos we have so far. One is still missing.", sponsors),
      said(25, CODEX, "I sent test emails to three mail apps. Outlook shows the date on two lines, and I’m fixing that next.\n\n| Mail app | Result |\n|---|---|\n| Gmail | Fine |\n| Apple Mail | Fine |\n| Outlook | Date wraps |", mail)
    ])
  };
  const took = (task_id: string, who: Author, minutes: number): Taken => ({
    task_id, agent: who.name, member: who.member!, user_id: YOU, reported_at: before(minutes), until: new Date(Date.now() - minutes * 60_000 + CLAIM_MS).toISOString()
  });
  state.claims = [took(form, CLAUDE, 56), took(mail, CODEX, 25), took(sponsors, GEMINI, 38)];
}

export function answerChannels(s: State, method: string, path: string, q: URLSearchParams, body: any): { status: number; body: unknown } {
  const ok = (answer: unknown, status = 200) => ({ status, body: answer });
  const refuse = (status: number, error: string) => ({ status, body: { error } });
  const held = (key: string) => s.channels[key] ?? { on: key === "general", read_to: 0, messages: [] };
  const listed = (key: string, project?: Project) => {
    const { on, messages, read_to } = held(key);
    return {
      id: key, project_id: project?.id ?? null, name: project?.name ?? "General", on, read_only: !!project?.archived_at, last_number: messages.length,
      unread: on ? messages.filter((m) => m.number > read_to && byOther(m)).length : 0
    };
  };
  const [, , key, part] = path.split("/");
  if (!key) return ok([listed("general"), ...s.projects.map((p) => listed(p.id, p))]);
  if (key === "claims") {
    // As the server's triggers do, a task that left Doing ends its claim.
    s.claims = s.claims.filter((c) => s.tasks.some((t) => t.id === c.task_id && !isClosed(t) && t.board_column === 2 && !t.assignee_id));
    const all = Object.values(s.channels).flatMap((c) => c.messages);
    return ok(s.claims.map((c): Claim => ({ ...c, report: all.filter((m) => m.thread === c.task_id && m.author.name === c.agent).at(-1)?.text ?? null })));
  }
  const project = s.projects.find((p) => p.id === key);
  if (key !== "general" && !project) return refuse(404, "Not found");
  if (method === "PUT") {
    s.channels[key] = { ...held(key), on: !!body.on };
    return ok(listed(key, project));
  }
  const channel = held(key);
  if (!channel.on) return refuse(422, "This project's channel is off. A member can turn it on in Aquamarine.");
  const { messages } = channel;
  if (part === "people") {
    const recent = [...messages].reverse().map((m) => m.author).filter((a, n, all) => all.findIndex((b) => b.name === a.name) === n);
    return ok({ mention: [MARA, CLAUDE, CODEX, GEMINI].map((a) => ({ name: a.name, user_id: a.user_id, member: a.member ?? null })), recent });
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
    const said: Kept = {
      id: id(), number: messages.length + 1, author: { kind: "member", name: "You", user_id: YOU }, text, thread: body.thread ?? null, task_id: s.tasks.some((t) => t.id === body.thread) ? body.thread : null,
      mentions: [MARA, CLAUDE, CODEX, GEMINI].map((a) => a.name).filter((n) => text.includes(`@${n}`)), at: new Date().toISOString(), request_id: body.request_id
    };
    s.channels[key] = { ...channel, messages: [...messages, said] };
    return ok(said, 201);
  }
  const task = (of: string | null) => {
    const found = s.tasks.find((t) => t.id === of);
    return of && { id: of, title: found?.title ?? null, ...(found && { status: found.status, board_column: found.board_column ?? 0 }) };
  };
  const thread = q.get("thread");
  const after = q.get("after");
  // As much of the chat as `after` and `before` leave.
  const shown = messages.filter((m) => (thread ? m.id === thread || m.thread === thread : !m.thread || (!messages.some((r) => r.id === m.thread) && messages.find((f) => f.thread === m.thread) === m)));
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
  return ok({
    messages: thread ? page : page.map((m) => ({ ...m, ...beneath(m) })), more: side.length > page.length, last: messages.length,
    ...(thread ? { task: s.tasks.some((t) => t.id === thread) ? task(thread) : null } : { answered: after ? shown.filter((m) => !page.includes(m)).map(beneath) : [], unread: { threads: shown.flatMap(waiting), to: messages.length } })
  });
}
