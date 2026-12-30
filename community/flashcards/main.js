// Flashcards: cards read from notes, added over MCP or pasted from Anki,
// reviewed on the FSRS-6 schedule.
// It is a part of Study: its decks are Study's Cards tab, and it keeps its
// own records, tools and token, the one that reads notes.
// Paths: "" (decks), "review" (every deck), "review/<deck>",
// "deck/<note or card>" (the deck it is in, from Study), "course/<course>"
// (the decks of a course), "import".
//
// A note line "question :: answer" is a card, and a line with cloze
// deletions ({{c1::answer}}, {{c2::answer::hint}}) is one card for each
// number. `sync` keeps one record per card a note holds, keyed by the note
// and a hash of the question, so editing the answer keeps the card's
// schedule and editing the question starts a new card.
const CARDS = "cards";
const PAGE = 500;
const NEW_PER_DAY = 20;
const IMPORT_LINES = 2000;
const DEFAULT_DECK = "Cards";
const COURSES = "study/courses";
// Study's pages, as routes of the app.
const STUDY = "ext/study";
const CARDS_TAB = "ext/flashcards";

const { html } = aquamarine.ui;

// FSRS-6, with the default parameters, steps and retention of py-fsrs
// (open-spaced-repetition/py-fsrs, fsrs/scheduler.py). No fuzz, so the
// same review always gives the same due time.
const W = [0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542];
const DECAY = -W[20];
const FACTOR = 0.9 ** (1 / DECAY) - 1;
const RETENTION = 0.9;
const MAX_DAYS = 36500;
const MINUTE = 60_000;
const DAY_MS = 86_400_000;
const LEARNING_STEPS = [1, 10];
const RELEARNING_STEPS = [10];
const RATINGS = [[1, "Again"], [2, "Hard"], [3, "Good"], [4, "Easy"]];

const clampD = (d) => Math.min(10, Math.max(1, d));
const clampS = (s) => Math.max(0.001, s);
const initialStability = (r) => clampS(W[r - 1]);
const initialDifficulty = (r, clamp = true) => {
  const d = W[4] - Math.exp(W[5] * (r - 1)) + 1;
  return clamp ? clampD(d) : d;
};
const retrievability = (s, days) => (1 + (FACTOR * days) / s) ** DECAY;

function nextDifficulty(d, r) {
  const delta = -(W[6] * (r - 3));
  const damped = d + ((10 - d) * delta) / 9;
  return clampD(W[7] * initialDifficulty(4, false) + (1 - W[7]) * damped);
}

function nextStability(d, s, rr, r) {
  if (r === 1) {
    const long = W[11] * d ** -W[12] * ((s + 1) ** W[13] - 1) * Math.exp((1 - rr) * W[14]);
    return clampS(Math.min(long, s / Math.exp(W[17] * W[18])));
  }
  const hard = r === 2 ? W[15] : 1;
  const easy = r === 4 ? W[16] : 1;
  return clampS(s * (1 + Math.exp(W[8]) * (11 - d) * s ** -W[9] * (Math.exp((1 - rr) * W[10]) - 1) * hard * easy));
}

function shortTermStability(s, r) {
  let increase = Math.exp(W[17] * (r - 3 + W[18])) * s ** -W[19];
  if (r > 1) increase = Math.max(increase, 1);
  return clampS(s * increase);
}

function intervalDays(s) {
  const days = (s / FACTOR) * (RETENTION ** (1 / DECAY) - 1);
  return Math.min(MAX_DAYS, Math.max(1, Math.round(days)));
}

// The card's schedule after rating `r` (1 Again to 4 Easy) at `now`.
function review(card, r, now) {
  const c = card;
  const state = c.state || "learning";
  const step = Number.isInteger(c.step) ? c.step : 0;
  let s;
  let d;
  if (typeof c.stability !== "number" || typeof c.difficulty !== "number") {
    s = initialStability(r);
    d = initialDifficulty(r);
  } else {
    const days = c.last_review ? Math.max(0, Math.floor((now - Date.parse(c.last_review)) / DAY_MS)) : 0;
    s = days < 1 ? shortTermStability(c.stability, r) : nextStability(c.difficulty, c.stability, retrievability(c.stability, days), r);
    d = nextDifficulty(c.difficulty, r);
  }
  const out = { stability: s, difficulty: d, last_review: new Date(now).toISOString(), reps: (c.reps || 0) + 1, lapses: c.lapses || 0 };
  const inMinutes = (m) => ({ due: new Date(now + m * MINUTE).toISOString() });
  const graduate = () => ({ ...out, state: "review", step: null, due: new Date(now + intervalDays(s) * DAY_MS).toISOString() });
  if (state === "review") {
    if (r === 1) return { ...out, lapses: out.lapses + 1, state: "relearning", step: 0, ...inMinutes(RELEARNING_STEPS[0]) };
    return graduate();
  }
  const steps = state === "relearning" ? RELEARNING_STEPS : LEARNING_STEPS;
  if (r === 1) return { ...out, state, step: 0, ...inMinutes(steps[0]) };
  if (r === 4) return graduate();
  if (r === 2) {
    const m = step === 0 ? (steps.length >= 2 ? (steps[0] + steps[1]) / 2 : steps[0] * 1.5) : steps[Math.min(step, steps.length - 1)];
    return { ...out, state, step, ...inMinutes(m) };
  }
  if (step + 1 >= steps.length) return graduate();
  return { ...out, state, step: step + 1, ...inMinutes(steps[step + 1]) };
}

function spanText(ms) {
  const m = Math.round(ms / MINUTE);
  if (m < 60) return `${Math.max(1, m)}m`;
  if (m < 1440) return `${Math.round(m / 60)}h`;
  const days = Math.round(m / 1440);
  if (days < 60) return `${days}d`;
  if (days < 365) return `${Math.round(days / 30)}mo`;
  return `${Math.round(days / 36.5) / 10}y`;
}

// Reading notes ----------------------------------------------------------------

function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

const normal = (text) => text.replace(/\s+/g, " ").trim().toLowerCase();
const CLOZE = /\{\{c(\d{1,2})::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;
const LIST_MARK = /^\s*(?:>\s*)*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)?/;

// The cards a note's Markdown holds, outside code.
function parseCards(body) {
  const cards = [];
  let fence = null;
  for (const raw of String(body || "").split("\n")) {
    const open = raw.match(/^\s*(`{3,}|~{3,})/);
    if (open) {
      if (!fence) fence = open[1][0];
      else if (open[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const line = raw.replace(LIST_MARK, "").trim();
    if (!line) continue;
    const plain = line.replace(/`[^`]*`/g, "");
    const numbers = [...new Set([...plain.matchAll(CLOZE)].map((m) => Number(m[1])))].filter((n) => n >= 1).sort((a, b) => a - b);
    if (numbers.length) {
      for (const n of numbers) cards.push({ front: line, cloze: n, key: `c${n}-${hash(normal(line.replace(CLOZE, "{{}}")))}` });
      continue;
    }
    const at = plain.indexOf(" :: ");
    if (at < 0) continue;
    const real = line.indexOf(" :: ");
    const front = line.slice(0, real).trim();
    const back = line.slice(real + 4).trim();
    if (front && back) cards.push({ front, back, key: `q-${hash(normal(front))}` });
  }
  // A question written twice in one note is one card.
  const seen = new Set();
  return cards.filter((c) => !seen.has(c.key) && seen.add(c.key));
}

async function listAll(collection = CARDS) {
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await aquamarine.records.list(collection, { limit: PAGE, offset });
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}

// What each note held when it was last read, so a sync only reads notes
// that changed.
const readAt = new Map();
let syncing = null;

function sync() {
  syncing ||= syncNotes().finally(() => {
    syncing = null;
  });
  return syncing;
}

async function syncNotes() {
  // notes.search only sees bodies this device has synced, so every note is
  // read once and then again only when it changes.
  const [listed, records] = await Promise.all([aquamarine.notes.list(), listAll()]);
  const notes = listed.filter((n) => !n.archived_at && (n.kind ?? "page") === "page");
  const byNote = new Map();
  for (const r of records) {
    if (!r.data.note_id) continue;
    if (!byNote.has(r.data.note_id)) byNote.set(r.data.note_id, []);
    byNote.get(r.data.note_id).push(r);
  }
  const found = new Set();
  for (const meta of notes) {
    found.add(meta.id);
    const stamp = `${meta.updated_at}|${meta.title}`;
    if (readAt.get(meta.id) === stamp) continue;
    const note = await aquamarine.notes.get(meta.id).catch(() => null);
    if (!note || typeof note.body !== "string") continue;
    await syncNote(note, byNote.get(note.id) || []);
    readAt.set(meta.id, stamp);
  }
  // The cards of a deleted or archived note go with it. An empty list is
  // more likely notes not loaded yet than every note gone.
  if (!notes.length) return;
  for (const [noteId, mine] of byNote) {
    if (found.has(noteId)) continue;
    for (const r of mine) await aquamarine.records.delete(CARDS, r.id).catch(() => {});
    readAt.delete(noteId);
  }
}

async function syncNote(note, existing) {
  const wanted = parseCards(note.body);
  const byKey = new Map(existing.map((r) => [r.data.key, r]));
  const deck = (note.title || "").trim().slice(0, 200) || DEFAULT_DECK;
  for (const c of wanted) {
    const have = byKey.get(c.key);
    byKey.delete(c.key);
    const fields = { front: c.front.slice(0, 4000), back: c.back ? c.back.slice(0, 4000) : null, cloze: c.cloze ?? null, deck };
    if (!have) {
      await aquamarine.records.create(CARDS, Object.fromEntries(Object.entries({ ...fields, note_id: note.id, key: c.key }).filter(([, v]) => v != null)));
    } else if (have.data.front !== fields.front || (have.data.back ?? null) !== fields.back || have.data.deck !== deck) {
      await aquamarine.records.update(CARDS, have.id, fields);
    }
  }
  for (const gone of byKey.values()) await aquamarine.records.delete(CARDS, gone.id).catch(() => {});
}

// Decks and the queue ------------------------------------------------------------

const deckOf = (r) => r.data.deck || DEFAULT_DECK;
const deckId = (r) => r.data.note_id || `d${hash(deckOf(r))}`;
// Study's courses, or null where this isn't a part of Study: an app from
// before it was, or while Study is off.
const readCourses = () => listAll(COURSES).catch((e) => (/declares no collection/.test(e.message) ? null : []));
// A course lists its decks by note, or by one of their cards for a deck
// without a note.
const deckKey = (r) => r.data.note_id || r.id;
const inCourse = (course, cards) => cards.some((r) => (course.data.decks || []).includes(deckKey(r)));
const isNew = (r) => !r.data.state;
const today = () => new Date().toLocaleDateString("en-CA");

// Learning cards that are due, then reviews that are due, then new cards up
// to the day's limit, counting the new cards already started today.
function queue(records, now = Date.now()) {
  const dueAt = (r) => Date.parse(r.data.due || "") || 0;
  const learning = records.filter((r) => !isNew(r) && r.data.state !== "review" && dueAt(r) <= now).sort((a, b) => dueAt(a) - dueAt(b));
  const reviews = records.filter((r) => r.data.state === "review" && dueAt(r) <= now).sort((a, b) => dueAt(a) - dueAt(b));
  const started = records.filter((r) => r.data.introduced === today()).length;
  const fresh = records.filter(isNew).sort((a, b) => (a.created_at || "").localeCompare(b.created_at || "")).slice(0, Math.max(0, NEW_PER_DAY - started));
  return [...learning, ...reviews, ...fresh];
}

// Drawing a card -----------------------------------------------------------------

function clozeSides(text, n) {
  const front = text.replace(CLOZE, (_, k, answer, hint) => (Number(k) === n ? `[${hint || "…"}]` : answer));
  const back = text.replace(CLOZE, (_, _k, answer) => answer);
  return { front, back };
}

function sides(data) {
  if (data.cloze) return clozeSides(data.front, data.cloze);
  return { front: data.front, back: data.back || "" };
}

aquamarine.ui.style(`
.flashcard-face { padding: 24px 16px; text-align: center; margin: 12px 0; font-size: var(--note-text, var(--text-md)); }
.flashcard-face > p { margin: 0; }
.flashcard-answer { border-top: 1px solid var(--line); margin-top: 6px; padding-top: 16px; }
.flashcard-grades { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
.flashcard-grades :is(.btn, .btn-primary) { display: flex; flex-direction: column; align-items: center; min-height: 44px; justify-content: center; }
.flashcard-grades small { color: inherit; font-size: var(--text-2xs); }
`);

function decksOf(records) {
  const decks = new Map();
  for (const r of records) {
    const id = deckId(r);
    if (!decks.has(id)) decks.set(id, { id, name: deckOf(r), note: r.data.note_id, cards: [] });
    decks.get(id).cards.push(r);
  }
  return [...decks.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// `base` is the path of what is reviewed: "review", "review/<deck>",
// "deck/<note or card>" or "course/<course>".
async function reviewPage(base, revealed) {
  await sync().catch(() => {});
  const [all, courses] = await Promise.all([listAll(), readCourses()]);
  const [kind, id = ""] = base.split("/");
  const course = kind === "course" ? (courses || []).find((c) => c.id === id) : null;
  const named = kind === "deck" && all.find((r) => deckKey(r) === id);
  const deck = named ? deckId(named) : id;
  const shownCards = kind === "course" ? decksOf(all).filter((d) => course && inCourse(course, d.cards)).flatMap((d) => d.cards)
    : deck ? all.filter((r) => deckId(r) === deck) : all;
  const q = queue(shownCards);
  const home = course ? { label: course.data.name, go: `${STUDY}/${id}` } : { label: courses ? "Study" : "Flashcards", go: "" };
  const back = aquamarine.ui.back(home);
  if (!q.length) return html`${back}<header><h1>Review</h1></header>${aquamarine.ui.empty("Nothing due", course ? { label: `Back to ${course.data.name}`, go: home.go } : { label: "Back to decks", go: "" })}`;
  const card = q.find((r) => r.id === revealed) || q[0];
  const { front, back: answer } = sides(card.data);
  const shown = revealed === card.id;
  const now = Date.now();
  const grades = RATINGS.map(([r, label]) => {
    const next = review(card.data, r, now);
    return html`<button type="button" class="${r === 3 ? "btn-primary" : "btn"}" data-action="grade" data-value="${card.id}:${r}" data-key="${r}">${label}<small>${spanText(Date.parse(next.due) - now)}</small></button>`;
  });
  const title = course ? course.data.name : deck ? deckOf(card) : "Review";
  return html`${back}<header><h1>${title} <span class="count">${q.length}</span></h1></header>` +
    html`<div class="ext-card flashcard-face" data-record="${CARDS}/${card.id}"><p>${front}</p>${shown && html`<p class="flashcard-answer">${answer}</p>`}</div>` +
    (shown
      ? html`<div class="flashcard-grades" role="group" aria-label="How well did you know it?">${grades}</div>`
      : html`<div class="form-actions"><button type="button" class="btn-primary" data-go="${base}/${card.id}" data-key="Space">Show answer</button></div>`) +
    (deck || !card.data.deck ? "" : html`<p class="muted">${deckOf(card)}</p>`);
}

async function decksPage() {
  await sync().catch(() => {});
  const [all, courses] = await Promise.all([listAll(), readCourses()]);
  const count = queue(all).length;
  const header = html`<header><h1>${courses ? "Study" : "Flashcards"}</h1><div class="actions">${aquamarine.ui.overflowMenu([
    ...(count ? [{ label: `Review ${count}`, go: "review", key: "r", primary: true }] : []),
    { label: "Import from Anki", icon: "upload", go: "import" }
  ])}</div></header>`;
  const page = decksList(all, courses);
  if (!courses) return header + page;
  return header + aquamarine.ui.tabs([{ label: "Courses", go: STUDY }, { label: "Cards", go: "", count }], "", { label: "Study", panel: "flashcards-decks" }) +
    html`<div id="flashcards-decks">${page}</div>`;
}

function decksList(all, courses) {
  if (!all.length) return aquamarine.ui.empty("Write question :: answer in a note to make a card");
  const row = (d) => {
    const due = queue(d.cards).length;
    const counts = `${due ? `${due} due, ` : ""}${d.cards.length} ${d.cards.length === 1 ? "card" : "cards"}`;
    const menu = aquamarine.ui.rowMenu([
      d.note && { label: "Open note", action: "open_note", value: d.note },
      courses && { label: "Move to a course", icon: "graduation-cap", go: `${STUDY}/deck/${deckKey(d.cards[0])}` }
    ]);
    return html`<li><button type="button" class="ext-item" data-go="review/${d.id}"><span class="ext-item-text"><strong>${d.name}</strong></span><span class="ext-aside">${counts}</span></button>${menu}</li>`;
  };
  const list = (decks) => html`<ul class="ext-rows">${decks.map(row)}</ul>`;
  let rest = decksOf(all);
  const groups = [...(courses || [])].sort((a, b) => a.data.name.localeCompare(b.data.name)).map((course) => {
    const decks = rest.filter((d) => inCourse(course, d.cards));
    rest = rest.filter((d) => !decks.includes(d));
    return [course.data.name, decks];
  }).filter(([, decks]) => decks.length);
  if (!groups.length) return courses ? list(rest) : aquamarine.ui.section("Decks", list(rest), { count: rest.length });
  if (rest.length) groups.push(["Other decks", rest]);
  return html`${groups.map(([name, decks]) => aquamarine.ui.section(name, list(decks), { count: decks.length }))}`;
}

let importProblem = null;

async function importPage() {
  const problem = importProblem;
  importProblem = null;
  return aquamarine.ui.formPage({
    back: { label: (await readCourses()) ? "Study" : "Flashcards", go: "" },
    title: "Import from Anki",
    action: "import",
    submit: "Import",
    fields: [
      { html: aquamarine.ui.field("Deck", html`<input name="deck" maxlength="200" required>`) },
      { html: aquamarine.ui.field("Notes in plain text", html`<textarea name="text" rows="12" required></textarea>`, { error: problem, hint: "From Anki: File, Export, Notes in Plain Text" }) }
    ]
  });
}

// Anki's "Notes in Plain Text" export: one note a line, fields split by a
// tab (or the separator its header names), lines starting with # skipped.
function ankiLines(text) {
  let sep = "\t";
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const header = line.match(/^#separator:(.+)$/i);
    if (header) {
      const named = { tab: "\t", comma: ",", semicolon: ";", pipe: "|", space: " " }[header[1].trim().toLowerCase()];
      sep = named ?? header[1].trim();
      continue;
    }
    if (!line.trim() || line.startsWith("#")) continue;
    const fields = line.split(sep).map((f) => f.replace(/^"|"$/g, "").replace(/""/g, '"').replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim());
    const [front, back] = fields;
    if (!front) continue;
    if (CLOZE.test(front)) {
      CLOZE.lastIndex = 0;
      out.push(`- ${front}`);
    } else if (back) {
      out.push(`- ${front.replace(/ :: /g, " : ")} :: ${back}`);
    }
  }
  return out;
}

aquamarine.views.register({
  id: "flashcards",
  name: "Flashcards",
  icon: "box",
  async render({ path }) {
    const [first, second = "", third = ""] = path.split("/");
    if (first === "course" || first === "deck") return reviewPage(`${first}/${second}`, third);
    if (first === "review") {
      // "review/<card>" and "review/<deck>/<card>" show the card's answer.
      const all = second ? await listAll() : [];
      if (second && !third && all.some((r) => r.id === second)) return reviewPage("review", second);
      return reviewPage(second ? `review/${second}` : "review", third);
    }
    if (first === "import") return importPage();
    return decksPage();
  },
  async action(name, data, { path }) {
    if (name === "grade") {
      const [id, r] = String(data.value).split(":");
      const rating = Number(r);
      if (!(rating >= 1 && rating <= 4)) return;
      const card = await aquamarine.records.get(CARDS, id);
      const next = review(card.data, rating, Date.now());
      if (!card.data.introduced) next.introduced = today();
      const before = Object.fromEntries(Object.keys(next).map((k) => [k, card.data[k] ?? null]));
      await aquamarine.records.update(CARDS, id, next);
      const [first, second] = path.split("/");
      // Only "review/<card>" has the card there; a deck without a note is
      // "deck/<card>", which can be this one.
      const base = second && (first !== "review" || second !== id) ? `${first}/${second}` : "review";
      const undo = aquamarine.ui.undo(async () => {
        await aquamarine.records.update(CARDS, id, before);
        return { go: `${base}/${id}` };
      });
      const label = RATINGS[rating - 1][1];
      return { go: base, toast: { text: `${label}, due in ${spanText(Date.parse(next.due) - Date.now())}`, undo } };
    }
    if (name === "open_note") {
      await aquamarine.workspace.open(`page/${String(data.value)}`);
      return;
    }
    if (name === "import") {
      const deck = String(data.deck ?? "").trim().slice(0, 200);
      const lines = ankiLines(data.text ?? "");
      if (!deck || !lines.length) {
        importProblem = "No cards found. Paste Anki's Notes in Plain Text export.";
        return;
      }
      if (lines.length > IMPORT_LINES) {
        importProblem = `At most ${IMPORT_LINES} cards at a time. Split the export.`;
        return;
      }
      await aquamarine.notes.create({ title: deck, body: `# ${deck}\n\n${lines.join("\n")}\n` });
      await sync().catch(() => {});
      return { go: "", toast: { text: `Imported ${lines.length} ${lines.length === 1 ? "card" : "cards"} into ${deck}` } };
    }
  }
});

aquamarine.commands.register({
  id: "review",
  name: "Review flashcards",
  async run() {
    await aquamarine.workspace.open(`${CARDS_TAB}/review`);
  }
});

aquamarine.widgets.register({
  kind: "due",
  name: "Flashcards due",
  async render() {
    const due = queue(await listAll()).length;
    if (!due) return aquamarine.ui.empty("Nothing due");
    return html`<p><strong class="ext-figure">${due}</strong> <span class="muted">due</span></p><button type="button" class="btn" data-command="review">Review</button>`;
  }
});
