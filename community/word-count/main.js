// Word count: a widget that counts the open note, and a command that
// counts every note for the widget to show.
const WORDS_PER_MINUTE = 200;

function count(body) {
  const text = body.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return { words, characters: text.length, minutes: Math.max(1, Math.round(words / WORDS_PER_MINUTE)) };
}

function escape(text) {
  return String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

aquamarine.widgets.register({
  kind: "count",
  name: "Word count",
  async render({ note }) {
    const { lastTotal } = await aquamarine.settings.get();
    const total = typeof lastTotal === "number" ? `<p>Every note: <strong>${lastTotal}</strong> words</p>` : "";
    const button = aquamarine.ui.adaptiveButton({ label: "Count every note", icon: "file", command: "total", iconOnly: "never" });
    if (!note) return `<p class="empty">Open a note to count it.</p>${total}${button}`;
    if (note.body == null) return '<p class="empty">Loading</p>';
    const c = count(note.body);
    const stats = aquamarine.ui.stats([
      { label: "Words", value: c.words.toLocaleString() },
      { label: "Characters", value: c.characters.toLocaleString() },
      { label: "Reading time", value: `${c.minutes} min` }
    ]);
    return `<p>${escape(note.title)}</p>${stats}${total}${button}`;
  }
});

aquamarine.commands.register({
  id: "total",
  name: "Count every note",
  async run() {
    const notes = await aquamarine.notes.list();
    let words = 0;
    for (const note of notes) words += count((await aquamarine.notes.get(note.id)).body || "").words;
    await aquamarine.settings.set({ lastTotal: words, countedAt: new Date().toISOString() });
  }
});
