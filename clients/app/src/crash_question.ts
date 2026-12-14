import { note } from "./notify";
import type { Store } from "./store";

type QuestionStore = Pick<Store, "signedIn" | "hasWorkspace" | "me" | "needsOnboarding" | "diagnosticsConsent" | "subscribe">;

// Someone who never saw onboarding (invited to a workspace, or skipped it)
// is asked on this device, at the edge of the screen, until they answer or
// close the question. Onboarding asks the same question, so the note is
// hidden while onboarding is open, including after a switch to a workspace
// that is not set up, and shown again once it ends. A question that another
// note replaced is asked again at the next start.
export function askCrashQuestion(store: QuestionStore, question: string) {
  const asked = `aquamarine.crash-question-shown.${store.me?.user.id}`;
  if (localStorage.getItem(asked)) return;
  let hide: (() => void) | null = null;
  const update = () => {
    if (!store.signedIn || store.diagnosticsConsent != null) { hide?.(); stop(); return; }
    if (store.needsOnboarding) { hide?.(); hide = null; return; }
    if (hide || !store.hasWorkspace || store.me == null) return;
    hide = note(`${question}? It's off until you turn it on.`, "", {
      label: "Open settings",
      run: () => { window.location.hash = "#/settings/about/diagnostics"; }
    }, { stay: true, onDone: () => { localStorage.setItem(asked, "1"); stop(); } });
  };
  const stop = store.subscribe(update);
  update();
}
