import { notice } from "../notify";
import type { AutoEnable, ExtensionHost } from "./host";
import { builtIn } from "./hosts";

// Lists the extensions that turned on by themselves as one notification,
// with a way to turn them off, or else notes one that waits for the enable
// prompt. The events of one load share it. The prompt is part of Settings,
// which loads on demand (script/bundle-size.mjs).
export function watchAutoEnable(host: ExtensionHost) {
  let waiting: AutoEnable[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  host.addEventListener("auto-enable", (e) => {
    const { detail } = e as CustomEvent<AutoEnable>;
    if (builtIn(detail.id)) return;
    waiting.push(detail);
    clearTimeout(timer);
    timer = setTimeout(() => {
      const shown = waiting;
      waiting = [];
      const on = shown.filter((d) => d.enabled);
      if (on.length) {
        const names = on.map((d) => d.name);
        const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
        const ids = on.map((d) => d.id);
        host.store.notice(`auto-enable:${ids.join(",")}`, `${list} turned on from your other devices`, [{ label: "Turn off everywhere", run: () => Promise.all(ids.map((id) => host.disable(id))) }]);
        return;
      }
      const manifest = host.installed.get(shown[0].id)?.manifest;
      if (manifest) notice({ text: `Turn on ${manifest.name} here too?`, action: { label: "Review", run: () => void import("../screens/settings/extensions").then((m) => m.confirmEnable(host, manifest)) } });
    }, 300);
  });
}
