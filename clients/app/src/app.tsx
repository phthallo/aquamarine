import { createEffect, on, Switch, Match } from "solid-js";
import { useStore } from "./solid";
import type { Store } from "./store";
import { Setup, SignIn, Profile, Workspaces, WorkspaceFolder } from "./screens/gate";
import { Onboarding } from "./screens/onboarding";
import { Shell } from "./screens/shell";
import { applyTheme } from "./theme";

// Which screen the app is on follows the store's state, in the order a new
// install walks through it: server, sign-in, profile, workspace, the
// workspace's folder on desktop, onboarding for a new workspace, then the app.
export function screenFor(store: Store) {
  if (!store.connected) return "setup";
  if (!store.signedIn) return "signin";
  if (store.needsProfile) return "profile";
  if (!store.hasWorkspace) return "workspaces";
  if (store.vault?.available && !store.vault.path) return "folder";
  if (store.needsOnboarding) return "onboarding";
  return "shell";
}

export function App(props: { store: Store }) {
  const store = useStore(props.store);
  const screen = () => screenFor(store());

  createEffect(() => applyTheme(document, store().preferences));

  // Dialogs the old screens open on the body outlive their screen.
  createEffect(on(screen, () => {
    for (const open of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) {
      open.close();
      open.remove();
    }
  }, { defer: true }));

  return (
    <Switch>
      <Match when={screen() === "setup"}><Setup store={props.store} /></Match>
      <Match when={screen() === "signin"}><SignIn store={props.store} /></Match>
      <Match when={screen() === "profile"}><Profile store={props.store} /></Match>
      <Match when={screen() === "workspaces"}><Workspaces store={props.store} /></Match>
      <Match when={screen() === "folder"}><WorkspaceFolder store={props.store} /></Match>
      <Match when={screen() === "onboarding"}><Onboarding store={props.store} /></Match>
      <Match when={screen() === "shell"}><Shell store={props.store} /></Match>
    </Switch>
  );
}
