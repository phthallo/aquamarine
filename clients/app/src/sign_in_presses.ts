import type { Store } from "./store";

// The runs whose "Sign in" was pressed in this window, by run id with the time.
// Only this window asks their question again once the member is back. Kept as
// long as the open cards are, because the sign-in can replace the page.
const LASTS_MS = 15 * 60_000;

type Kept = Pick<Store, "signInPresses">;

function pressesOf(store: Kept): Record<string, number> {
  let kept: unknown;
  try { kept = JSON.parse(store.signInPresses || "{}"); } catch { /* starts with none */ }
  const now = Date.now();
  return Object.fromEntries(Object.entries(kept ?? {}).filter(([, at]) => typeof at === "number" && at <= now && now - at < LASTS_MS));
}

function write(store: Kept, presses: Record<string, number>) {
  store.signInPresses = Object.keys(presses).length ? JSON.stringify(presses) : null;
}

export const pressedHere = (store: Kept, run: string) => run in pressesOf(store);
export const keepPress = (store: Kept, run: string) => write(store, { ...pressesOf(store), [run]: Date.now() });

// Answers true once for each press.
export function takePress(store: Kept, run: string): boolean {
  const { [run]: at, ...rest } = pressesOf(store);
  if (at === undefined) return false;
  write(store, rest);
  return true;
}
