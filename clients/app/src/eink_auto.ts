import { einkOn, saveEink, saveMotionOff } from "./eink";
import { notice, undoNote } from "./notify";

// Set once the app has turned the look on or offered it, so a person who
// undid or dismissed it is not asked again on this device.
const DONE = "aquamarine.eink-auto";

function done() {
  try { return localStorage.getItem(DONE) === "done"; } catch { return true; }
}

function lookOn(on: boolean) {
  saveEink(on);
  saveMotionOff(on);
}

// At start: an e-ink reader the app knows (android.ts) gets the e-ink look
// and no motion, with Undo. Any other screen that reports slow updates is
// offered them instead. Either happens once per device.
export function startEink(reader: boolean) {
  if (done() || einkOn()) return;
  const slow = typeof matchMedia === "function" && matchMedia("(update: slow)").matches;
  if (!reader && !slow) return;
  try { localStorage.setItem(DONE, "done"); } catch { /* storage unavailable */ }
  if (reader) {
    lookOn(true);
    undoNote("E-ink look turned on for this device", () => lookOn(false), () => lookOn(true));
  } else {
    notice({ text: "This looks like an e-ink screen", action: { label: "Use e-ink look", run: () => lookOn(true) }, stay: true });
  }
}
