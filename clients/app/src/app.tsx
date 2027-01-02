import { createEffect, createMemo, createSignal, on, onCleanup, Suspense, Switch, Match } from "solid-js";
import { lazy } from "./lazy";
import { useStore } from "./solid";
import type { Store } from "./store";
import { Shell, closedOnRoute } from "./screens/shell";

// Only signing in and a new workspace need these, so they stay out of the
// startup bundle (script/bundle-size.mjs).
const Setup = lazy(() => import("./screens/gate").then((m) => ({ default: m.Setup })));
const SignIn = lazy(() => import("./screens/gate").then((m) => ({ default: m.SignIn })));
const Profile = lazy(() => import("./screens/gate").then((m) => ({ default: m.Profile })));
const Workspaces = lazy(() => import("./screens/gate").then((m) => ({ default: m.Workspaces })));
const AiQuestions = lazy(() => import("./screens/ai_questions").then((m) => ({ default: m.AiQuestions })));
const Onboarding = lazy(() => import("./screens/onboarding").then((m) => ({ default: m.Onboarding })));
const WorkspaceFolder = lazy(() => import("./screens/onboarding").then((m) => ({ default: m.WorkspaceFolder })));
const Loading = () => <main class="app-loading" aria-busy="true" aria-label="Loading" />;
import { applyTheme, LOOK_KEYS } from "./theme";
import { setTextScale } from "./text_size";
import { einkOn, onDisplayChange } from "./eink";
import { whenHost } from "./extensions/hosts";
import { inTauri, navigateTo } from "./platform";

const WEB_APP = /^(\/[^/]+\/app)(?:\/|$)/;
const REDIRECTED = "signin_redirected_at";
// A web app sent back here this soon after the last redirect shows its own
// sign-in screen, so a token the server keeps refusing cannot loop.
const REDIRECT_AGAIN = 30_000;

// The web build, served by the server at /<workspace>/app. Signing in there
// is the server's own page.
function webApp(store: Store) {
  if (inTauri() || store.server !== location.origin || !WEB_APP.test(location.pathname)) return false;
  return Date.now() - Number(sessionStorage.getItem(REDIRECTED) || 0) > REDIRECT_AGAIN;
}

// The server's sign-in page, set to come back to `hash`'s screen. The
// server takes a return path only of the characters in this pattern.
export function signInPath(hash = location.hash) {
  const base = WEB_APP.exec(location.pathname)?.[1] ?? "/";
  const route = hash.replace(/^#\/?/, "").split("?")[0];
  const plain = /^[A-Za-z0-9\-_.!~*'()%/]+$/.test(route) && !route.split("/").some((s) => s === "." || s === "..");
  return `/session/new?return_to=${encodeURIComponent(plain ? `${base}/${route}` : base)}`;
}

// Which screen the app is on follows the store's state, in the order a new
// install walks through it: server, sign-in, profile, workspace, its folder
// on desktop, onboarding for a new workspace, then the app.
export function screenFor(store: Store) {
  if (!store.connected) return "setup";
  if (!store.signedIn) return webApp(store) ? "redirect" : "signin";
  if (store.needsProfile) return "profile";
  if (!store.hasWorkspace) return "workspaces";
  if (store.vault?.needsFolder) return "folder";
  if (store.workspacePending) return "loading";
  if (store.needsOnboarding || store.needsMemberSetup) return "onboarding";
  if (store.needsQuestions) return "questions";
  return "shell";
}

export function App(props: { store: Store }) {
  const store = useStore(props.store);
  // A memo: the effects below look for open dialogs in the whole page, which
  // should happen when the screen changes, not on every store change.
  const screen = createMemo(() => screenFor(store()));

  // Rewriting the theme sheets restyles the whole page, so it only happens
  // when the look changes, not on every store change.
  // This device's display settings (eink.ts) change the look too.
  const [display, setDisplay] = createSignal(0);
  onCleanup(onDisplayChange(() => setDisplay((n) => n + 1)));
  const look = createMemo(() => {
    const prefs = store().preferences;
    return JSON.stringify([...LOOK_KEYS.map((k) => prefs[k]), prefs.tabs, prefs.text_size, prefs.theme_tokens, prefs.theme_style, prefs.custom_css, prefs.custom_css_in_extensions, display()]);
  });
  createEffect(on(look, () => {
    setTextScale(props.store.preferences.text_size);
    applyTheme(document, props.store.preferences);
    const targets = einkOn() && import("./styles/eink_targets.css").catch(() => {});
    // Extension frames exist only once the host does, which loads frame_host.
    whenHost(props.store, () => void import("./extensions/frame_host").then(async (m) => { await targets; m.setFrameLook(props.store.preferences); }));
  }));

  // Waits for sign-out to end the browser session, or the sign-in page
  // would send the browser straight back.
  createEffect(on(screen, (now) => {
    if (now !== "redirect") return;
    const path = signInPath(location.hash || closedOnRoute() || "");
    void props.store.whenSignedOut().then(() => {
      sessionStorage.setItem(REDIRECTED, String(Date.now()));
      navigateTo(path);
    });
  }));

  // Dialogs the old screens open on the body outlive their screen.
  createEffect(on(screen, () => {
    for (const open of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) {
      open.close();
      open.remove();
    }
  }, { defer: true }));

  return (
    <Switch>
      <Match when={screen() === "setup"}><Suspense fallback={<Loading />}><Setup store={props.store} /></Suspense></Match>
      <Match when={screen() === "signin"}><Suspense fallback={<Loading />}><SignIn store={props.store} /></Suspense></Match>
      <Match when={screen() === "profile"}><Suspense fallback={<Loading />}><Profile store={props.store} /></Suspense></Match>
      <Match when={screen() === "workspaces"}><Suspense fallback={<Loading />}><Workspaces store={props.store} /></Suspense></Match>
      <Match when={screen() === "folder"}><Suspense fallback={<Loading />}><WorkspaceFolder store={props.store} /></Suspense></Match>
      <Match when={screen() === "onboarding"}><Suspense fallback={<Loading />}><Onboarding store={props.store} /></Suspense></Match>
      <Match when={screen() === "questions"}><Suspense fallback={<Loading />}><AiQuestions store={props.store} /></Suspense></Match>
      <Match when={screen() === "loading"}><Loading /></Match>
      <Match when={screen() === "shell"}><Shell store={props.store} /></Match>
    </Switch>
  );
}
