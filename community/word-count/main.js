// Word count: a widget that counts the open note against its goal and the
// day's words against a daily goal, and a command that counts every note.
//
// A note's goal is `word_goal` in its frontmatter. The day's words are the
// words added since the start of the day to the notes this widget showed
// on this device: the first count of a note each day is its starting point.
const WORDS_PER_MINUTE = 200;
const DAILY_GOALS = [0, 250, 500, 1000, 2000];

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

// The app's count, as in the note's footer. An app without `notes.words`
// gets every run of characters between spaces, Markdown signs included.
const COUNT = aquamarine.notes.words ? "app" : "text";

async function count(note) {
  if (COUNT === "app") return aquamarine.notes.words(note.id);
  const body = note.body ?? (await aquamarine.notes.get(note.id)).body ?? "";
  return body.replace(FRONTMATTER, "").split(/\s+/).filter(Boolean).length;
}

function noteGoal(body) {
  const front = FRONTMATTER.exec(body);
  const m = front && /^word_goal:\s*(\d{1,7})\s*$/m.exec(front[1]);
  return m ? Number(m[1]) : 0;
}

function dayOf(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const today = () => dayOf(new Date());

const added = (start, latest) => Object.keys(latest).reduce((sum, key) => sum + Math.max(0, latest[key] - (start[key] ?? latest[key])), 0);

// The day's words after counting `words` in note `id`, saving the note's
// starting point and latest count when they change. Counts made the other
// way (COUNT; 1.2.0 saved none) can't be compared with these: the words they
// added stay in `carried`, and each note gets a new starting point.
async function dayWords(settings, id, words) {
  const fresh = settings.day !== today();
  let start = fresh ? {} : { ...settings.start };
  let latest = fresh ? {} : { ...settings.latest };
  let carried = fresh ? 0 : settings.carried ?? 0;
  if ((settings.count ?? "text") !== COUNT) {
    carried += added(start, latest);
    start = {};
    latest = {};
  }
  if (!(id in start) || latest[id] !== words) {
    if (!(id in start)) start[id] = words;
    latest[id] = words;
    await aquamarine.settings.set({ ...settings, day: today(), start, latest, carried, count: COUNT });
  }
  return carried + added(start, latest);
}

const { html } = aquamarine.ui;
const n = (value) => value.toLocaleString();

// A narrow tile leaves out the reading time. One that is short too shows
// today's goal alone when both goals are set. The auto margins centre a
// one-line title on the menu button, which stays at the top beside two lines.
aquamarine.ui.style(`
.word-count-head:is(header) { flex-wrap: nowrap; align-items: flex-start; gap: 8px; margin-bottom: 2px; }
.word-count-head .word-count-title { flex: 1; min-width: 0; margin: auto 0; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; font-size: var(--text-base); font-weight: 600; overflow-wrap: anywhere; }
.word-count-head > p:first-child { flex: 1; min-width: 0; margin: auto 0; }
.word-count-figures { margin-bottom: 8px; }
@media (width < 300px) {
  .word-count-minutes { display: none; }
  .widget-body .word-count-goals .ext-progress { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px; }
  .word-count-goals .ext-progress > span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .word-count-goals progress { grid-area: 2 / 1 / auto / -1; width: 100%; }
}
@media (width < 300px) and (height < 260px) {
  .word-count-goals .ext-progress:not(:last-child) { display: none; }
}
@media (width >= 300px) {
  .word-count-goals { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 8px 10px; margin-bottom: 8px; }
  .word-count-goals .ext-progress { display: contents; }
  .word-count-goals progress { width: 100%; }
}
`);

aquamarine.widgets.register({
  kind: "count",
  name: "Word count",
  async render({ note }) {
    // Counted before the settings are read, so a command's change to them in
    // the meantime isn't written over.
    const words = note?.body == null ? 0 : await count(note);
    const settings = await aquamarine.settings.get();
    const { lastTotal, countedAt } = settings;
    const daily = DAILY_GOALS.includes(settings.dailyGoal) ? settings.dailyGoal : 0;
    const total = typeof lastTotal === "number" ? html`<p class="muted">Every note: <strong>${n(lastTotal)}</strong> words on ${aquamarine.ui.date(dayOf(new Date(countedAt)))}</p>` : "";
    const menu = aquamarine.ui.overflowMenu([
      { label: "Count every note", icon: "file", command: "total", collapse: "always" },
      { label: `Daily goal: ${daily ? n(daily) : "off"}`, icon: "star", command: "goal", collapse: "always" }
    ], { label: "Word count options" });
    const head = (title) => html`<header class="word-count-head">${title}<div class="actions">${menu}</div></header>`;
    if (!note) return html`${head(html`<p class="muted">Open a note to count it</p>`)}${total}`;
    if (note.body == null) return head(html`<p class="muted">Loading</p>`);
    const minutes = Math.max(1, Math.round(words / WORDS_PER_MINUTE));
    const done = await dayWords(settings, note.id, words);
    const goal = noteGoal(note.body);
    const noteBar = goal ? aquamarine.ui.progress(words, goal, { label: "Note goal", text: `${n(words)} / ${n(goal)}` }) : "";
    const dayBar = daily ? aquamarine.ui.progress(done, daily, { label: "Today", text: `${n(done)} / ${n(daily)}` }) : "";
    return html`${head(html`<h2 class="word-count-title" title="${note.title}">${note.title}</h2>`)}
      <p class="word-count-figures"><strong class="ext-figure">${n(words)}</strong> <span class="muted">words<span class="word-count-minutes">, ${minutes} min read</span></span></p>
      <div class="word-count-goals">${noteBar}${dayBar}</div>${total}`;
  }
});

aquamarine.commands.register({
  id: "total",
  name: "Count every note",
  async run() {
    const notes = await aquamarine.notes.list();
    let words = 0;
    for (const note of notes) words += await count(note);
    await aquamarine.settings.set({ ...(await aquamarine.settings.get()), lastTotal: words, countedAt: new Date().toISOString() });
  }
});

// Each run moves to the next daily goal: off, 250, 500, 1,000, 2,000, off.
aquamarine.commands.register({
  id: "goal",
  name: "Change daily word goal",
  async run() {
    const settings = await aquamarine.settings.get();
    const at = Math.max(0, DAILY_GOALS.indexOf(settings.dailyGoal));
    await aquamarine.settings.set({ ...settings, dailyGoal: DAILY_GOALS[(at + 1) % DAILY_GOALS.length] });
  }
});
