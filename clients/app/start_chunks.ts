import type { Plugin, Rollup } from "vite";

// Puts the modules that the app loads at startup into a few files, since many
// small ones compress badly. What the home and docs pages (site.ts), the
// recovery code window or the home page's preview of the app also load gets a
// file of its own, so none of them loads the rest of the app. The icons that
// only later screens use share one file too. Every other module is left to
// Rollup, and so are those that `fixed` names.
export function startChunks(fixed: (id: string) => string | undefined): Rollup.GetManualChunk {
  let planned: Rollup.ManualChunkMeta | undefined;
  let names = new Map<string, string>();
  const plan = ({ getModuleIds, getModuleInfo }: Rollup.ManualChunkMeta) => {
    const ids = [...getModuleIds()];
    // Every module that these load with static imports.
    const loadedBy = (entry: RegExp) => {
      const seen = new Set<string>();
      const visit = (id: string) => {
        if (seen.has(id) || fixed(id)) return;
        seen.add(id);
        getModuleInfo(id)?.importedIds.forEach(visit);
      };
      ids.filter((id) => entry.test(id)).forEach(visit);
      return seen;
    };
    const site = loadedBy(/\/src\/site\.ts$/), recovery = loadedBy(/\/src\/recovery\.ts$/), home = loadedBy(/\/src\/(home_preview\.tsx|home_replicas\/.*)$/);
    names = new Map(ids.filter((id) => /\/lucide-solid\/dist\/source\/icons\//.test(id)).map((id) => [id, "icons"]));
    for (const id of loadedBy(/\/src\/main\.tsx$/)) {
      if (/\/src\/main\.tsx$/.test(id)) continue;
      names.set(id, site.has(id) ? "start-site" : recovery.has(id) ? "start-base" : home.has(id) ? "start-home" : "start");
    }
  };
  return (id, meta) => {
    // A build that watches for changes plans again each time.
    if (planned !== meta) { planned = meta; plan(meta); }
    return fixed(id) ?? names.get(id);
  };
}

// Vite links a file that holds only styles after all others. start-base has
// the design tokens and the kit's styles, which the others override, so its
// link goes first, as main.tsx imports them.
export function baseStylesFirst(): Plugin {
  return {
    name: "base-styles-first",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        if (!ctx.filename.endsWith("/index.html")) return;
        const links = html.match(/<link rel="stylesheet"[^>]*>/g) ?? [];
        const base = links.find((link) => link.includes("/start-base-"));
        if (!base) throw new Error("index.html links no start-base styles.");
        return html.replace(base, "").replace('<link rel="stylesheet"', () => base + '<link rel="stylesheet"');
      }
    }
  };
}
