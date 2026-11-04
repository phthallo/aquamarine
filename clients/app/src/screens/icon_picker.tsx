import { createSignal, For } from "solid-js";
import { render } from "solid-js/web";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { Button } from "~/ui/button";

const EMOJI = [
  "📄", "📝", "📓", "📔", "📒", "📕", "📗", "📘", "📙", "📚",
  "🗂️", "📁", "📂", "🗃️", "📌", "📎", "🔖", "🏷️", "✏️", "🖊️",
  "💡", "⭐", "🔥", "✅", "❗", "❓", "🎯", "🚀", "🧠", "💼",
  "🏠", "🛒", "💰", "📅", "⏰", "✈️", "🍳", "🏋️", "🎵", "🎮",
  "🌱", "🌊", "☀️", "🌙", "❤️", "🐛", "🔧", "⚙️", "🧪", "💻"
];

// The server keeps at most this many characters of an icon.
const MAX = 8;

// Asks for a page icon. Resolves the new icon, "" to remove it, or null
// when the dialog was dismissed.
export function pickIcon(title: string, current?: string | null): Promise<string | null> {
  return new Promise((resolve) => {
    const dispose = render(() => {
      const [custom, setCustom] = createSignal(current || "");
      const close = (answer: string | null) => {
        queueMicrotask(dispose);
        resolve(answer);
      };
      return (
        <Dialog open onOpenChange={(next) => { if (!next) close(null); }}>
          <DialogContent class="icon-picker">
            <DialogTitle>Icon for {title || "Untitled"}</DialogTitle>
            <div class="icon-grid" role="listbox" aria-label="Emoji">
              <For each={EMOJI}>{(emoji) => (
                <button type="button" role="option" aria-selected={emoji === current} onClick={() => close(emoji)}>{emoji}</button>
              )}</For>
            </div>
            <form class="icon-custom" onSubmit={(e) => { e.preventDefault(); close(custom().trim()); }}>
              <input
                type="text"
                value={custom()}
                maxLength={MAX}
                placeholder="Or type an emoji"
                aria-label="Icon"
                onInput={(e) => setCustom(e.currentTarget.value)}
              />
              <Button type="submit" size="sm">Set</Button>
              <Button type="button" size="sm" variant="outline" disabled={!current} onClick={() => close("")}>Remove</Button>
            </form>
          </DialogContent>
        </Dialog>
      );
    }, document.body);
  });
}
