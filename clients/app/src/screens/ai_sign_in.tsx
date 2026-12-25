import { batch, createSignal, onCleanup, Show, type JSX } from "solid-js";
import { Button } from "~/ui/button";
import { NoticeRow } from "~/ui/notice-row";
import type { Store } from "../store";
import type { AiBlock, AiRun, AiServer } from "../types";
import type { Repeat, Thread } from "../ai_session";
import { attempt } from "../notify";
import { openExternal } from "../platform";
import { keepPress, pressedHere, takePress } from "../sign_in_presses";
import { useStore } from "../solid";

const CHECK_MS = 5000;

// What an answer in a conversation needs to ask its question again. `typed`:
// the box of this conversation holds unsent text.
export interface AsksAgain { thread: Thread; typed: () => boolean; ask: (run: AiRun, repeat: Repeat) => void }

const Row = (props: { name: string; result: string | undefined; children?: JSX.Element }) => (
  <NoticeRow source="client" sourceLabel="Service" tone="quiet" name={props.name} result={props.result} answers={props.children} />
);

// Over an answer whose question ran again after the sign-in.
export const SignedIn = (props: { name: string }) => <Row name={props.name} result="Signed in" />;

// A signed-out service that an answer would have used. Pressing "Sign in"
// opens the service's own sign-in; once the member is back, the question runs
// again by itself, unless its run changed something or the member has gone on
// with another message. "Try again" stands there then. Without `again`, as in
// a capture, the row only signs in.
export function SignIn(props: { store: Store; run: AiRun; block: Extract<AiBlock, { type: "sign_in" }>; again?: AsksAgain | undefined }) {
  const store = useStore(props.store);
  // Undefined until the service's status was read, null once it was removed.
  const [server, setServer] = createSignal<AiServer | null>();
  const [unread, setUnread] = createSignal(false);
  const [opening, setOpening] = createSignal(false);
  // A sign-in this row started, and whether the member came back from it.
  const [pressed, setPressed] = createSignal(false);
  const [back, setBack] = createSignal(false);

  // Signed out when the run ended, so still that when the status can't be read.
  const signedOut = () => (server() === undefined ? unread() : !!server()?.enabled && server()!.status === "needs_sign_in");
  const signedIn = () => !!server()?.enabled && server()!.status !== "needs_sign_in";
  const result = () => {
    if (signedOut()) return back() ? "Sign-in not finished" : "Signed out";
    if (signedIn()) return "Signed in";
    const now = server();
    return now === undefined ? undefined : now ? "Off" : "Removed";
  };
  const askedAgain = () => {
    const runs = (store(), props.again?.thread.runs ?? []);
    return runs.slice(runs.findIndex((r) => r.id === props.run.id) + 1).some((r) => r.prompt === props.run.prompt);
  };
  const changed = () => !!props.block.acted || props.run.actions.length > 0 || props.store.ai.draftIds(props.run).length > 0;
  const canAsk = () => (store(), !!props.again && props.run.status === "done" && !askedAgain() && !props.again.thread.busy && props.store.ai.canRetry(props.run, props.again.thread));

  function askAgain() {
    takePress(props.store, props.run.id);
    // The server refuses to repeat a run that changed something, so its
    // question goes as a message the member sent again.
    props.again!.ask(props.run, { signedIn: props.block.name, ...(!changed() && { again: { after_sign_in: props.run.id } }) });
  }

  let gone = false;
  // An earlier check may answer from before the sign-in.
  let latest = 0;
  async function check() {
    const turn = ++latest;
    const list = await props.store.api.aiSettings().then((settings) => settings.servers, () => null);
    if (gone || turn !== latest) return;
    if (!list) { setUnread(true); return; }
    batch(() => {
      setServer(list.find((s) => s.id === props.block.id) ?? null);
      if (returned && !signedIn()) clearInterval(timer);
      // The server saves the sign-in before it has listed the service's tools.
      const usable = signedIn() && (server()!.tools.length > 0 || !!server()!.last_error);
      if (!usable || !takePress(props.store, props.run.id)) return;
      if (canAsk() && !changed() && !props.again!.typed() && props.store.ai.goesOn(props.run, props.again!.thread)) askAgain();
    });
  }
  const seen = () => {
    if (document.hidden) return;
    if (pressed()) setBack(true);
    returned = true;
    if (pressedHere(props.store, props.run.id)) follow();
    void check();
  };

  // While a sign-in is under way its end is also noticed without a focus event.
  // A member who came back without signing in ends that until the next focus.
  let timer: ReturnType<typeof setInterval> | undefined;
  let returned = true;
  const follow = () => {
    clearInterval(timer);
    timer = setInterval(() => {
      if (!pressedHere(props.store, props.run.id)) clearInterval(timer);
      else if (!document.hidden) void check();
    }, CHECK_MS);
  };

  async function signIn() {
    setOpening(true);
    await attempt(async () => {
      const { url } = await props.store.api.aiServerSignIn(props.block.id);
      // Before the address opens, since that can replace this page.
      keepPress(props.store, props.run.id);
      try {
        await openExternal(url);
      } catch (e) {
        takePress(props.store, props.run.id);
        throw e;
      }
      if (gone) return;
      returned = false;
      batch(() => { setPressed(true); setBack(false); });
      follow();
    });
    setOpening(false);
  }

  void check();
  if (pressedHere(props.store, props.run.id)) follow();
  window.addEventListener("focus", seen);
  document.addEventListener("visibilitychange", seen);
  onCleanup(() => {
    gone = true;
    clearInterval(timer);
    window.removeEventListener("focus", seen);
    document.removeEventListener("visibilitychange", seen);
  });

  return (
    <>
      <Row name={props.block.name} result={result()}>
        <Show when={signedOut() && props.run.status !== "running" && !askedAgain()}>
          <Button size="sm" aria-label={`Sign in to ${props.block.name}`} disabled={opening()} onClick={() => void signIn()}>Sign in</Button>
        </Show>
        <Show when={signedIn() && canAsk()}>
          <Button variant="outline" size="sm" onClick={askAgain}>Try again</Button>
        </Show>
      </Row>
      <p class="sr-only" role="status">{pressed() && (back() || signedIn()) ? `${props.block.name}: ${result()}` : ""}</p>
    </>
  );
}
