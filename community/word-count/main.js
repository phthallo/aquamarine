// Word count: a widget that counts the open note, and a command that
// counts every note. Renders are kit trees built with aquamarine.ui.
const WORDS_PER_MINUTE = 200;
const ui = aquamarine.ui;

function count(text) {
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return { words, characters: text.length, minutes: Math.max(1, Math.round(words / WORDS_PER_MINUTE)) };
}

const number = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

aquamarine.widgets.register({
  kind: "count",
  name: "Word count",
  async render({ note, size }) {
    if (!note) return ui.empty({ text: "Open a note to count it." });
    if (note.body == null) return ui.loading({ text: "Loading" });
    const c = count(note.body);
    const words = ui.stat({ label: "Words", value: number(c.words), hint: size === "compact" ? `${c.minutes} min read` : null });
    const button = ui.button({ label: "Count every note", action: "total", size: "small" });
    const { lastTotal } = (await aquamarine.settings.get()) || {};
    const total = typeof lastTotal === "number" ? ui.text(`Every note: ${number(lastTotal)} words`, { tone: "muted", style: "hint" }) : null;
    // A small tile has room for the word count alone.
    if (size === "compact") return ui.stack([words, ui.row([button])]);
    return ui.stack([
      ui.text(note.title || "Untitled", { style: "eyebrow", "max-lines": 1 }),
      ui.columns([words, ui.stat({ label: "Characters", value: number(c.characters) }), ui.stat({ label: "Reading time", value: `${c.minutes} min` })]),
      ...(total ? [total] : []),
      ui.row([button])
    ]);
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
    return { toast: `${number(words)} words in ${notes.length === 1 ? "1 note" : `${notes.length} notes`}` };
  }
});
