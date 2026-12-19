import { vi } from "vitest";

// jsdom has no matchMedia. This one answers width, height and pointer
// queries for a made-up screen, so the app's real queries decide.
export function screen(width: number, height: number, pointer: "fine" | "coarse") {
  const feature = (f: string) => {
    const m = /^\(\s*([\w-]+)\s*:\s*([\d.]+|\w+)(?:px)?\s*\)$/.exec(f.trim());
    if (!m) return false;
    const [, name, value] = m;
    if (name === "max-width") return width <= Number(value);
    if (name === "max-height") return height <= Number(value);
    if (name === "pointer") return pointer === value;
    return false;
  };
  const matches = (query: string) => query.split(",").some((alt) => alt.split(/\band\b/).every(feature));
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: matches(query), media: query, addEventListener() {}, removeEventListener() {} }));
}

// A window narrow enough for the composer's answer card, which the AI uses
// there in place of the cards beside what a question is about.
export const narrowWindow = () => screen(700, 900, "fine");
