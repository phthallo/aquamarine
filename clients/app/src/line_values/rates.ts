import { createSignal } from "solid-js";
import type { Rates } from "./calc";

// The ECB's daily rates, fetched from the server once they are needed and
// kept on this device, so a note converts currencies offline with the last
// rates it saw. The request carries no note text.

const KEY = "aquamarine.currency-rates";
// The server refreshes them about this often.
const FRESH_MS = 6 * 3600_000;
const RETRY_MS = 15 * 60_000;

interface Kept extends Rates { at: number }

function read(): Kept | null {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "null") as Kept | null;
    return kept && typeof kept.rates === "object" && kept.rates ? kept : null;
  } catch {
    return null;
  }
}

const [rates, setRates] = createSignal<Kept | null>(read());
let asked = 0;

// The rates kept on this device, or null when none were ever fetched.
export const currencyRates = (): Rates | null => rates();

// Fetches the rates when the kept ones are old or missing; `fetch` is the
// API's GET /rates.
export function wantRates(fetch: () => Promise<Rates>) {
  const now = Date.now();
  const kept = rates();
  if (kept && now - kept.at < FRESH_MS) return;
  if (now - asked < RETRY_MS) return;
  asked = now;
  void fetch().then((answer) => {
    if (!answer.date || !Object.keys(answer.rates).length) return;
    const next: Kept = { date: answer.date, rates: answer.rates, at: Date.now() };
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
    setRates(next);
  }, () => { /* offline: the kept rates stay */ });
}
