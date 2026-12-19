// Word count: a widget that counts the open note against its goal and the
// day's words against a daily goal, and a command that counts every note.
//
// A note's goal is `word_goal` in its frontmatter. The day's words are the
// words added since the start of the day to the notes this widget showed
// on this device: the first count of a note each day is its starting point.
const WORDS_PER_MINUTE = 200;
const DAILY_GOALS = [0, 250, 500, 1000, 2000];

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

function count(body) {
  const text = body.replace(FRONTMATTER, "");
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return { words, characters: text.length, minutes: Math.max(1, Math.round(words / WORDS_PER_MINUTE)) };
}

function noteGoal(body) {
  const front = FRONTMATTER.exec(body);
  const m = front && /^word_goal:\s*(\d{1,7})\s*$/m.exec(front[1]);
  return m ? Number(m[1]) : 0;
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// The day's words after counting `words` in note `id`, saving the note's
// starting point and latest count when they change.
async function dayWords(settings, id, words) {
  const fresh = settings.day !== today();
  const start = fresh ? {} : { ...settings.start };
  const latest = fresh ? {} : { ...settings.latest };
  if (!(id in start) || latest[id] !== words) {
    if (!(id in start)) start[id] = words;
    latest[id] = words;
    await aquamarine.settings.set({ ...settings, day: today(), start, latest });
  }
  return Object.keys(latest).reduce((sum, key) => sum + Math.max(0, latest[key] - (start[key] ?? latest[key])), 0);
}

const { escape } = aquamarine.ui;
const n = (value) => value.toLocaleString();

aquamarine.widgets.register({
  kind: "count",
  name: "Word count",
  async render({ note }) {
    const settings = await aquamarine.settings.get();
    const { lastTotal } = settings;
    const daily = DAILY_GOALS.includes(settings.dailyGoal) ? settings.dailyGoal : 0;
    const total = typeof lastTotal === "number" ? `<p>Every note: <strong>${n(lastTotal)}</strong> words</p>` : "";
    const button = aquamarine.ui.adaptiveButton({ label: "Count every note", icon: "file", command: "total", iconOnly: "never" });
    if (!note) return `<p class="empty">Open a note to count it</p>${total}${button}`;
    if (note.body == null) return '<p class="empty">Loading</p>';
    const c = count(note.body);
    const done = await dayWords(settings, note.id, c.words);
    const stats = aquamarine.ui.stats([
      { label: "Words", value: n(c.words) },
      { label: "Characters", value: n(c.characters) },
      { label: "Reading time", value: `${c.minutes} min` }
    ]);
    const goal = noteGoal(note.body);
    const noteBar = goal ? aquamarine.ui.progress(c.words, goal, { label: "Note goal", text: `${n(c.words)} / ${n(goal)}` }) : "";
    const dayBar = daily ? aquamarine.ui.progress(done, daily, { label: "Today", text: `${n(done)} / ${n(daily)}` }) : "";
    const goalButton = aquamarine.ui.adaptiveButton({ label: daily ? "Change daily goal" : "Set a daily goal", icon: "star", command: "goal", iconOnly: "never" });
    return `<p>${escape(note.title)}</p>${stats}${noteBar}${dayBar}${total}${button}${goalButton}`;
  }
});

aquamarine.commands.register({
  id: "total",
  name: "Count every note",
  async run() {
    const notes = await aquamarine.notes.list();
    let words = 0;
    for (const note of notes) words += count((await aquamarine.notes.get(note.id)).body || "").words;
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
