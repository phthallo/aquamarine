import { inTauri } from "./platform";

// An open window that didn't answer another one. `workspace`: the id of the one
// it has open, if it says so, and `name` that one's name. `left`: the name of
// the workspace being left, if that may be another one. `locks`: the names of
// the locks it holds.
export interface SilentWindow { tab: string; workspace: string | undefined; name: string; left: string; locks: string[] }

export const sameWindow = (a: SilentWindow) => (b: SilentWindow) => a.tab === b.tab && a.workspace === b.workspace;

// How many of `windows` have each workspace open, as text. Always "another" or
// "other", as the window that asks may have the same one open. `where`: what
// follows "hasn't synced or uploaded yet", as only the workspace being left loses it.
export function windowNames(windows: SilentWindow[]) {
  // The desktop app's only other window, mostly hidden.
  const where = (left: string) => left && ` in ${left}`;
  if (inTauri()) return windows.slice(0, 1).map(({ left }) => ({ n: 1, text: "the launcher", where: where(left) }));
  const counts = new Map<string, { n: number; left: string }>();
  for (const { name, left } of windows) {
    const same = counts.get(name);
    counts.set(name, { n: (same?.n ?? 0) + 1, left: same?.left || left });
  }
  return [...counts].map(([name, { n, left }]) => ({ n, text: `${n === 1 ? "another window" : `${n} other windows`}${name && ` with ${name} open`}`, where: where(left) }));
}
