import { attempt, note } from "../notify";
import type { AutoEnable, ExtensionHost } from "./host";

// Notes the extensions that turned on by themselves, with a way to turn
// them off, or else one that waits for the enable prompt. The status line
// holds one note, so the events of one load share it. The prompt is part of
// Settings, which loads on demand (script/bundle-size.mjs).
export function watchAutoEnable(host: ExtensionHost) {
  let waiting: AutoEnable[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  host.addEventListener("auto-enable", (e) => {
    waiting.push((e as CustomEvent<AutoEnable>).detail);
    clearTimeout(timer);
    timer = setTimeout(() => {
      const shown = waiting;
      waiting = [];
      const on = shown.filter((d) => d.enabled);
      if (on.length) {
        const names = on.map((d) => d.name);
        const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
        note(`${list} turned on from your other devices`, "", { label: "Turn off everywhere", run: () => { for (const d of on) void attempt(() => host.disable(d.id)); } });
        return;
      }
      const manifest = host.installed.get(shown[0].id)?.manifest;
      if (manifest) note(`Turn on ${manifest.name} here too?`, "", { label: "Review", run: () => void import("../screens/settings/extensions").then((m) => m.confirmEnable(host, manifest)) });
    }, 300);
  });
}
