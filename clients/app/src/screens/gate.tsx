import { createSignal, onCleanup, Show, Suspense, Switch, Match, For, type JSX } from "solid-js";
import { lazy } from "../lazy";
import { useStore } from "../solid";
import type { Store } from "../store";
import { ApiError, SERVER_ADDRESS_FORMAT, serverAddress, unencrypted, UNENCRYPTED } from "../api";
import type { Access, WebSignInProvider, WebSignInStart } from "../types";
import { GithubMark, GoogleButton } from "~/ui/brand-marks";
import { Button } from "~/ui/button";
import { TextField, TextFieldInput, TextFieldLabel, TextFieldErrorMessage } from "~/ui/text-field";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Logo } from "~/ui/logo";
import { DuskField } from "~/ui/dusk_field";
import { NARROW, useMedia } from "~/ui/responsive";
import { Mail } from "lucide-solid";
import { attempt, errorText } from "../notify";
import { askSignOut, confirmLeave, SignOutButton } from "./confirm";
import { openExternal } from "../platform";
import "../styles/later/gate.css";

// Screens before the workspace: server choice, sign-in, first-run profile
// and workspace choice.

// The app picture beside the form is left out of the startup scripts, which
// load this file for signed-in people too.
const SamplePreview = lazy(() => Promise.all([import("~/ui/app_preview"), import("~/ui/today_preview")])
  .then(([m, t]) => ({ default: (p: { highlight?: "workspace" }) => <m.AppPreview day={t.SAMPLE_DAY} {...p} /> })));

interface DeviceCode {
  device_code: string;
  user_code: string;
  verification_uri: string;
  interval?: number;
  expires_in?: number;
}

// Focuses the element once it is in the document.
function focusOnMount(el: HTMLElement) {
  queueMicrotask(() => el.focus());
}

const onEnter = (run: () => void) => (e: KeyboardEvent) => { if (e.key === "Enter") run(); };

// Only the profile step shows it, so it and onboarding.css stay out of the
// startup bundle (script/bundle-size.mjs).
const PersonPicture = lazy(() => import("~/ui/person_picture").then((m) => ({ default: m.PersonPicture })));

// The first-run frame: the dusk band with a preview of the app, and the form.
// `phone` keeps the preview on narrow windows, where the band is short.
// `picture` (ui/person_picture.tsx) takes the preview's place; it comes
// after the form in reading order, and under it on narrow windows, where
// `foot` (Back, Sign out) moves below it. `foot` is made again on each move,
// so callers keep its state outside it.
export function Gate(props: { children: JSX.Element; preview?: JSX.Element; picture?: JSX.Element; foot?: () => JSX.Element; phone?: boolean; wide?: boolean }) {
  // Read once: each read of an element prop makes it again.
  const picture = props.picture;
  const narrow = useMedia(NARROW);
  if (picture) return (
    <div class="gate with-band with-picture">
      <main class="gate-main"><div class="card" classList={{ wide: !!props.wide }}>{props.children}<Show when={!narrow()}>{props.foot?.()}</Show></div></main>
      <div class="gate-band">
        <DuskField class="gate-art" />
        {picture}
      </div>
      <Show when={narrow()}>{props.foot?.()}</Show>
    </div>
  );
  return (
    <div class="gate with-band">
      <div class="gate-band" classList={{ "with-phone": !!props.phone }}>
        <DuskField class="gate-art" />
        <Suspense>{props.preview ?? <SamplePreview />}</Suspense>
      </div>
      <main class="gate-main"><div class="card" classList={{ wide: !!props.wide }}>{props.children}</div></main>
    </div>
  );
}

// Sign out, at the foot of the column, once signed in.
export function GateFoot(props: { store: Store }) {
  return (
    <div class="gate-foot">
      <div class="row"><SignOutButton variant="ghost" signOut={() => askSignOut(props.store)} /></div>
    </div>
  );
}

const STAGES = ["Sign in", "Workspace", "Set up"];

// Where the person is in setting up: signing in, the workspace, then the
// questions that set it up. Not shown to someone back after setting up.
// `part` fills the current stage's bar to how far through its screens the
// person is, the first of them counting as one.
export function SetupSteps(props: { at: number; returning?: boolean; part?: { step: number; of: number } }) {
  const current = (i: number) => i === props.at;
  return (
    <Show when={!props.returning}>
      <ol class="setup-steps" aria-label="Setup">
        <For each={STAGES}>{(name, i) => (
          <li classList={{ on: i() < props.at || (current(i()) && !props.part), part: current(i()) && !!props.part }}
            style={current(i()) && props.part ? { "--done": `${(props.part.step / props.part.of) * 100}%` } : undefined}
            aria-current={current(i()) ? "step" : undefined}>
            {name}
            <Show when={current(i()) && props.part}>{(part) => <span class="sr-only">, {part().step} of {part().of}</span>}</Show>
          </li>
        )}</For>
      </ol>
    </Show>
  );
}

const held = (n: number, workspace: string) => {
  const count = n === 1 ? "1 change" : `${n} changes`;
  const them = n === 1 ? "it" : "them";
  if (!workspace) return `${count} ${n === 1 ? "wasn't" : "weren't"} sent. Sign in as the same person to send ${them}.`;
  return `${count} in ${workspace} ${n === 1 ? "wasn't" : "weren't"} sent. Sign in as the same person and open ${workspace} to send ${them}.`;
};

const host = (server: string | null) => {
  try {
    return new URL(server || "").host;
  } catch {
    return server || "";
  }
};

// The hosted server release builds offer first. Without one the screen asks
// for an address only.
function hostedServer() {
  const address = (import.meta.env.VITE_DEFAULT_SERVER ?? "").trim().replace(/\/+$/, "");
  return serverAddress(address) ? address : null;
}

export function Setup(props: { store: Store }) {
  const hosted = hostedServer();
  const last = props.store.lastServer;
  const [choice, setChoice] = createSignal<"hosted" | "own">(hosted && (!last || last === hosted) ? "hosted" : "own");
  const [url, setUrl] = createSignal(last && last !== hosted ? last : "https://");
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const own = () => !hosted || choice() === "own";

  function choose(next: "hosted" | "own") {
    setError("");
    setChoice(next);
  }

  async function save() {
    if (busy()) return;
    const address = own() ? url().trim() : hosted!;
    if (!serverAddress(address)) {
      setError(SERVER_ADDRESS_FORMAT);
      return;
    }
    setError("");
    setBusy(true);
    try {
      await props.store.setServer(address);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const option = (value: "hosted" | "own", label: string, detail?: string) => (
    <label class="scope-option">
      <input type="radio" name="server-choice" value={value} checked={choice() === value} onChange={() => choose(value)}
        ref={(el) => { if (choice() === value && value === "hosted") focusOnMount(el); }} />
      <span class="stack">
        <span>{label}</span>
        <Show when={detail}><span class="muted">{detail}</span></Show>
      </span>
    </label>
  );

  return (
    <Gate>
      <SetupSteps at={0} returning={props.store.setUpBefore} />
      <h1 id="setup-title"><Logo size={24} />{hosted ? "Where are your notes?" : "Connect to your server"}</h1>
      <div class="stack">
        <Show when={hosted}>
          <fieldset class="scope-choice" aria-labelledby="setup-title" onKeyDown={onEnter(save)}>
            {option("hosted", host(hosted), "The hosted server. Sign in with GitHub or email.")}
            {option("own", "My own server")}
          </fieldset>
          <Show when={!own() && error()}><p class="error" role="alert">{error()}</p></Show>
        </Show>
        <Show when={own()}>
          <TextField class="field" value={url()} onChange={setUrl} validationState={error() ? "invalid" : "valid"}>
            <TextFieldLabel>Server</TextFieldLabel>
            <TextFieldInput type="url" spellcheck={false} autocomplete="off" ref={focusOnMount} onKeyDown={onEnter(save)} />
            <TextFieldErrorMessage>{error()}</TextFieldErrorMessage>
            <Show when={!error() && unencrypted(url().trim())}><p class="unencrypted-note">{UNENCRYPTED}</p></Show>
          </TextField>
        </Show>
        <div class="row gate-actions"><Button onClick={save} disabled={busy()}>Continue</Button></div>
      </div>
    </Gate>
  );
}

type SignInStep = "probe" | "start" | "browser" | "email" | "code" | "request" | "requested";

const NOTE_MAX = 500;

// The line under "Request access". Only the hosted server points at
// hosting one's own.
function RequestLead(props: { store: Store; hosted?: boolean | undefined }) {
  const docs = () => `${originOf(props.store.server) ?? ""}/docs/self-hosting`;
  return (
    <Show when={props.hosted ?? props.store.hostedServer} fallback={<p class="muted">Sign-ups on this server are closed.</p>}>
      <p class="muted">
        Request access to the hosted version of Aquamarine. (Hey, did you know this is open source and you can{" "}
        <a href={docs()} onClick={(e) => { e.preventDefault(); attempt(() => openExternal(docs())); }}>host the server yourself</a>?)
      </p>
    </Show>
  );
}

function NoteField(props: { value: string; onChange: (v: string) => void }) {
  return (
    <div class="field">
      <label for="access-note">Note (optional)</label>
      <textarea id="access-note" rows={3} maxlength={NOTE_MAX} value={props.value} onInput={(e) => props.onChange(e.currentTarget.value)} />
    </div>
  );
}

// "GitHub or an email code": how an approved address signs in here.
function signInWays(store: Store) {
  const ways = [store.googleSignIn && "Google", store.githubSignIn && "GitHub", store.emailSignIn && "an email code"].filter(Boolean) as string[];
  return ways.length > 1 ? `${ways.slice(0, -1).join(", ")} or ${ways.at(-1)}` : ways[0] ?? "";
}

// The link in a sign-in email, `<server>/session/magic_link/<code>?email=…&proof=…`:
// the server takes its proof in place of the token of the request that asked
// for the code, so the link works where that request was refused or made elsewhere.
export function signInLink(text: string): { code: string; email: string; proof: string; origin: string } | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  const code = url.pathname.match(/\/session\/magic_link\/([A-Za-z0-9]+)$/)?.[1];
  const email = url.searchParams.get("email");
  const proof = url.searchParams.get("proof");
  return code && code !== "new" && email && proof ? { code, email, proof, origin: url.origin } : null;
}

export const originOf = (server: string | null) => {
  try {
    return server ? new URL(server).origin : null;
  } catch {
    return null;
  }
};

// A sign-in under way: Google or GitHub in the system browser, polled with
// the code the server gave, or GitHub's device flow with a code the person
// types in.
type BrowserPending = { kind: "web"; start: WebSignInStart; expires: number } | { kind: "device"; device: DeviceCode; expires: number };

const PROVIDER_NAME: Record<WebSignInProvider, string> = { google: "Google", github: "GitHub" };

// The server's poll limit is 30 a minute.
const WEB_POLL = 3000;

// How long the server keeps a browser sign-in: sessions.rs `PENDING_LIFETIME`.
const WEB_LIFETIME = 10 * 60_000;

// The request failed, not the sign-in.
const passing = (e: unknown) => e instanceof ApiError && (e.unreachable || e.status === 408 || e.status === 429);

// Sign-in with whatever the server offers: Google or GitHub in the system
// browser (GitHub's device flow as its fallback), or a one-time email code.
// One method goes straight to it; several are offered as a choice. The
// server is probed first when its methods are not known.
export function SignIn(props: { store: Store }) {
  const store = useStore(props.store);
  const [step, setStep] = createSignal<SignInStep>("probe");
  const [provider, setProvider] = createSignal<WebSignInProvider>("github");
  const [mode, setMode] = createSignal<BrowserPending["kind"]>("web");
  const [pending, setPending] = createSignal<BrowserPending | null>(null);
  const [error, setError] = createSignal("");
  const [email, setEmail] = createSignal("");
  const [code, setCode] = createSignal("");
  // The server refused to send a code (too soon or too many).
  const [refused, setRefused] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let interval = 5000;
  let polling = false;
  // The browser closed while a poll was out, whose answer may be older.
  let pollAgain = false;
  // Android's browser tab covers the app, and Android may then refuse the
  // app's requests. The poll waits for the tab to close.
  let tabOpen = false;
  // False once that tab closed and the sign-in was not finished in it.
  const [waiting, setWaiting] = createSignal(true);

  function set(next: SignInStep) {
    setError("");
    setStep(next);
  }

  async function probe() {
    try {
      await props.store.setServer(props.store.server!);
      begin();
    } catch (e) {
      setError(errorText(e));
    }
  }

  const methods = () => [store().googleSignIn, store().githubSignIn, store().emailSignIn].filter(Boolean).length;
  // With sign-ups closed the start step stays even for one method, for its
  // Request access link.
  const hasStart = () => methods() > 1 || (store().signUpsClosed && methods() > 0);

  // The first step after the server's methods are known. One browser method
  // goes straight to the browser. With none, the probe step shows the error
  // with "Try again" and "Change server".
  function begin() {
    const kept = props.store.browserSignIn;
    if (kept) {
      setProvider(kept.provider);
      setMode("web");
      set("browser");
      setPending({ kind: "web", start: kept.start, expires: kept.expires });
      schedulePoll(0);
    } else if (hasStart()) set("start");
    else if (store().googleSignIn) startBrowser("google", "web");
    else if (store().githubSignIn) startBrowser("github", "web");
    else if (store().emailSignIn) set("email");
    else {
      set("probe");
      setError("This server has no sign-in method set up. Ask its administrator to set up Google, GitHub or email sign-in.");
    }
  }

  function startBrowser(next: WebSignInProvider, kind: BrowserPending["kind"] = mode()) {
    drop();
    setProvider(next);
    setMode(kind);
    set("browser");
    return kind === "web" ? startWeb(next) : startDevice();
  }

  async function startWeb(next: WebSignInProvider) {
    try {
      const start = await props.store.webSignInStart(next, !!window.aquamarineSignIn);
      // Back or another start while the request was out.
      if (step() !== "browser" || provider() !== next || mode() !== "web") return;
      const expires = Date.now() + WEB_LIFETIME;
      setPending({ kind: "web", start, expires });
      props.store.keepBrowserSignIn({ provider: next, start, expires });
      openStart(start.url);
      schedulePoll(WEB_POLL);
    } catch (e) {
      setError(errorText(e));
    }
  }

  // Android shows the page in a tab over the app and says when it closed.
  function openStart(url: string) {
    const tab = window.aquamarineSignIn;
    if (!tab) return attempt(() => openExternal(url));
    tab.onmessage = () => {
      tabOpen = false;
      if (pending()?.kind !== "web") return;
      if (polling) pollAgain = true;
      else schedulePoll(0);
    };
    clearTimeout(pollTimer);
    tabOpen = true;
    setWaiting(true);
    tab.postMessage(url);
  }

  // Ends the sign-in under way, here and in what this device keeps of it.
  function drop() {
    clearTimeout(pollTimer);
    tabOpen = false;
    setWaiting(true);
    setPending(null);
    props.store.keepBrowserSignIn(null);
  }

  async function startDevice() {
    try {
      const device = (await props.store.githubDeviceCode()) as DeviceCode;
      setPending({ kind: "device", device, expires: Date.now() + (Number(device.expires_in) || 900) * 1000 });
      interval = (Number(device.interval) || 5) * 1000 + 1000;
      attempt(() => openExternal(device.verification_uri));
      schedulePoll(interval);
    } catch (e) {
      setError(errorText(e));
    }
  }

  function schedulePoll(ms: number) {
    clearTimeout(pollTimer);
    if (!tabOpen) pollTimer = setTimeout(poll, ms);
  }

  const again = (kind: BrowserPending["kind"]) => schedulePoll(kind === "device" ? interval : pollAgain ? 0 : WEB_POLL);

  async function poll() {
    const polled = pending();
    if (!polled) return;
    polling = true;
    pollAgain = false;
    try {
      const result = polled.kind === "web"
        ? await props.store.webSignInPoll(provider(), polled.start.code)
        : await props.store.githubPoll(polled.device.device_code);
      // Back or a fresh start while the request was out: this poll is over.
      if (result === "done" || pending() !== polled) return;
      if (result === "slow_down") interval += 5000;
      // The page may still be finished in the browser itself, so the poll
      // goes on after the tab has closed.
      if (window.aquamarineSignIn && !tabOpen && !pollAgain) setWaiting(false);
      again(polled.kind);
    } catch (e) {
      if (pending() !== polled) return;
      const expired = Date.now() >= polled.expires;
      if (passing(e) && !expired) return again(polled.kind);
      drop();
      setError(passing(e) ? "That sign-in has expired. Try again." : errorText(e));
    } finally {
      polling = false;
    }
  }

  function back() {
    drop();
    set("start");
  }

  // One request at a time: a second click would send a second code.
  async function request(action: () => Promise<unknown>) {
    if (busy()) return false;
    setBusy(true);
    setError("");
    try {
      await action();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  // The token the server answered the last code request with, for the
  // address it was sent to. A refused request keeps the one before, so
  // the code it asked for still works.
  let codeToken: { email: string; pending: string } | null = null;
  async function sendCode() {
    const address = email().trim();
    if (!address) return setError("Enter your email address.");
    setEmail(address);
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      const { pending } = await props.store.requestCode(address);
      codeToken = { email: address, pending };
      setRefused(false);
      setCode("");
      set("code");
    } catch (e) {
      setError(errorText(e));
      // A code sent earlier to the address still works, with its token or
      // with the link in its email.
      if (e instanceof ApiError && e.status === 429) {
        setRefused(true);
        setStep("code");
      }
    } finally {
      setBusy(false);
    }
  }

  function redeem() {
    const value = code().trim();
    if (!value) return setError("Enter the code from the email.");
    const link = signInLink(value);
    // Its proof would go to the server the app is set to.
    if (link && link.origin !== originOf(props.store.server)) return setError("That link is for another server.");
    if (link) return request(() => props.store.redeemCode(link.email, link.code, link.proof));
    // A code works only with the token of the request that sent it.
    if (!token()) return setError("Paste the link from the email, not the code.");
    // A code typed with spaces or dashes, as people group what they read.
    return request(() => props.store.redeemCode(email(), value.replace(/[\s-]/g, ""), token()));
  }
  const [note, setNote] = createSignal("");
  async function sendRequest() {
    const address = email().trim();
    if (!address) return setError("Enter your email address.");
    setEmail(address);
    if (await request(() => props.store.api.requestAccess(address, note().trim()))) set("requested");
  }

  const token = () => (codeToken?.email === email() ? codeToken.pending : "");
  const codeLabel = () => !refused() ? "Code" : token() ? "Code or link from the email" : "Link from the email";

  if (props.store.signInKnown) begin();
  else probe();

  onCleanup(() => {
    clearTimeout(pollTimer);
    setPending(null);
  });

  const webPending = () => { const p = pending(); return p?.kind === "web" ? p.start : null; };
  const devicePending = () => { const p = pending(); return p?.kind === "device" ? p.device : null; };
  const changeServer = () => <Button variant="link" tone="quiet" class="h-auto p-0" onClick={() => props.store.clearServer()}>Change server</Button>;
  const backButton = () => <Button variant="ghost" size="sm" onClick={back}>Back</Button>;
  const spinner = (text: JSX.Element) => <div class="muted" role="status"><span class="spinner" />{text}</div>;
  const err = () => <Show when={error()}><div class="error" role="alert">{error()}</div></Show>;

  return (
    <Gate>
      <SetupSteps at={0} returning={store().setUpBefore} />
      <h1><Logo size={24} />{step() === "request" || step() === "requested" ? "Request access" : "Sign in"}</h1>
      <div class="brand">{host(store().server)}</div>
      <Show when={store().heldWrites}>{(n) => (
        <p role="status">{held(n(), store().heldWorkspace)}</p>
      )}</Show>
      <div class="stack">
        <Switch>
          <Match when={step() === "probe"}>
            <Show when={error()} fallback={spinner("Connecting")}>
              {err()}
              <div class="row">
                <Button onClick={() => { setError(""); probe(); }}>Try again</Button>
                {changeServer()}
              </div>
            </Show>
          </Match>
          <Match when={step() === "start"}>
            {/* Google's button keeps Google's colours, so when it is offered
                no button here is filled and it leads by coming first. */}
            <div class="stack tight">
              <Show when={store().googleSignIn}>
                <GoogleButton size="lg" onClick={() => startBrowser("google", "web")} />
              </Show>
              <Show when={store().githubSignIn}>
                <Button size="lg" variant={store().googleSignIn ? "outline" : "default"} onClick={() => startBrowser("github", "web")}>
                  <GithubMark white={!store().googleSignIn} />Sign in with GitHub
                </Button>
              </Show>
              <Show when={store().emailSignIn}>
                <Button size="lg" variant="outline" onClick={() => set("email")}><Mail size={16} aria-hidden="true" />Sign in with email</Button>
              </Show>
            </div>
            <Show when={store().signUpsClosed} fallback={<p class="muted">New here? {methods() > 2 ? "Any of these" : "Either one"} creates your account.</p>}>
              <p class="muted">New here? <Button variant="link" class="h-auto p-0" onClick={() => set("request")}>Request access</Button></p>
            </Show>
            {err()}
          </Match>
          <Match when={step() === "request"}>
            <RequestLead store={props.store} />
            <TextField class="field" value={email()} onChange={setEmail}>
              <TextFieldLabel>Email</TextFieldLabel>
              <TextFieldInput type="email" autocomplete="email" maxlength={254} ref={focusOnMount} />
            </TextField>
            <NoteField value={note()} onChange={setNote} />
            {err()}
            <div class="row gate-actions">
              <Button onClick={sendRequest} disabled={busy()}>Request access</Button>
              <Button variant="ghost" size="sm" onClick={() => set("start")}>Back</Button>
            </div>
          </Match>
          <Match when={step() === "requested"}>
            <p role="status">Request sent. Once it's approved, sign in{signInWays(store()) ? ` with ${signInWays(store())}` : ""} as {email()}.</p>
            <div class="row"><Button variant="ghost" size="sm" onClick={() => set("start")}>Back to sign in</Button></div>
          </Match>
          <Match when={step() === "browser"}>
            <Switch
              fallback={
                <>
                  <Show when={error()} fallback={spinner(mode() === "web" ? "Opening your browser" : "Contacting GitHub")}>{err()}</Show>
                  <div class="row">
                    <Show when={error()}>
                      <Button onClick={() => startBrowser(provider())}>Try again</Button>
                      <Show when={mode() === "web" && provider() === "github"}><Button variant="outline" onClick={() => startBrowser("github", "device")}>Use a code instead</Button></Show>
                    </Show>
                    {hasStart() ? backButton() : changeServer()}
                  </div>
                </>
              }
            >
              <Match when={webPending()}>
                {(start) => (
                  <>
                    <Show when={waiting()}>{spinner("Finish in your browser")}</Show>
                    <div class="row">
                      <Button variant="outline" onClick={() => openStart(start().url)}>Open again</Button>
                      {/* The server has no device-code route for Google. */}
                      <Show when={provider() === "github"}>
                        <Button variant="ghost" size="sm" onClick={() => startBrowser("github", "device")}>Use a code instead</Button>
                      </Show>
                      {hasStart() ? backButton() : changeServer()}
                    </div>
                  </>
                )}
              </Match>
              <Match when={devicePending()}>
                {(device) => (
                  <>
                    <p>Enter this code on GitHub</p>
                    <div class="code">{device().user_code}</div>
                    <p class="muted" role="status">Waiting for GitHub</p>
                    <div class="row">
                      <Button variant="outline" onClick={() => attempt(() => openExternal(device().verification_uri))}>Open GitHub</Button>
                      {hasStart() ? backButton() : changeServer()}
                    </div>
                  </>
                )}
              </Match>
            </Switch>
          </Match>
          <Match when={step() === "email"}>
            <TextField class="field" value={email()} onChange={setEmail}>
              <TextFieldLabel>Email</TextFieldLabel>
              <TextFieldInput type="email" autocomplete="email" ref={focusOnMount} onKeyDown={onEnter(sendCode)} />
            </TextField>
            <Button onClick={sendCode} disabled={busy()}>{busy() ? "Sending" : "Send code"}</Button>
            {err()}
            <div class="row">
              <Show when={hasStart()}>{backButton()}</Show>
              {changeServer()}
            </div>
          </Match>
          <Match when={step() === "code"}>
            <p class="muted">Code sent to {email()}</p>
            <TextField class="field" value={code()} onChange={setCode}>
              <TextFieldLabel>{codeLabel()}</TextFieldLabel>
              <TextFieldInput type="text" autocomplete="one-time-code" spellcheck={false} ref={focusOnMount} onKeyDown={onEnter(redeem)} />
            </TextField>
            <Button onClick={redeem} disabled={busy()}>{busy() ? "Signing in" : "Sign in"}</Button>
            {err()}
            <div class="row">
              <Button variant="ghost" size="sm" onClick={() => set("email")}>Back</Button>
              <Button variant="ghost" size="sm" onClick={sendCode} disabled={busy()}>Send a new code</Button>
            </div>
          </Match>
        </Switch>
      </div>
      <Show when={step() === "start"}><div class="gate-foot">{changeServer()}</div></Show>
    </Gate>
  );
}

const WORKSPACE_NAMES = ["Personal", "Work", "School"];

// First sign-in while sign-ups are closed and this address may not make an
// account: a request from the signed-in address, or that it is waiting.
function NoAccount(props: { store: Store; access: Access; onChange: (a: Access) => void }) {
  const [note, setNote] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  // Read again: a server chosen before this release has no stored answer.
  const [hosted, setHosted] = createSignal<boolean | undefined>(undefined);
  props.store.api.serverInfo().then((info) => setHosted(info?.hosted === true), () => {});
  async function send() {
    setBusy(true);
    await attempt(async () => props.onChange(await props.store.api.requestOwnAccess(note().trim())));
    setBusy(false);
  }
  async function check() {
    setBusy(true);
    await attempt(async () => props.onChange(await props.store.api.access()));
    setBusy(false);
  }
  const pending = () => props.access.status !== "closed";
  return (
    <Gate foot={() => <GateFoot store={props.store} />}>
      <SetupSteps at={0} />
      <h1>{pending() ? "Waiting for approval" : "No account yet"}</h1>
      <div class="stack">
        <Show
          when={!pending()}
          fallback={<>
            <p class="muted">Your request from <strong>{props.access.email}</strong> has not been approved yet.</p>
            <div class="row gate-actions"><Button variant="outline" onClick={check} disabled={busy()}>Check again</Button></div>
          </>}
        >
          <RequestLead store={props.store} hosted={hosted()} />
          <p>Send a request as <strong>{props.access.email}</strong>.</p>
          <NoteField value={note()} onChange={setNote} />
          <div class="row gate-actions"><Button size="lg" onClick={send} disabled={busy()}>Request access</Button></div>
        </Show>
      </div>
    </Gate>
  );
}

// The profile step, or NoAccount when the server will not make the account.
export function Profile(props: { store: Store }) {
  const [access, setAccess] = createSignal<Access | null>(null);
  const [checked, setChecked] = createSignal(false);
  // A server older than closed sign-ups has no such route: the form shows.
  // The picture's styles lay out the step, so it waits for them too.
  const checkAccess = props.store.api.access().then(setAccess, () => setAccess(null));
  void Promise.allSettled([checkAccess, PersonPicture.preload()]).then(() => setChecked(true));
  return (
    <Show when={checked()}>
      <Show when={access() && access()!.status !== "admitted"} fallback={<ProfileForm store={props.store} />}>
        <NoAccount store={props.store} access={access()!} onChange={setAccess} />
      </Show>
    </Show>
  );
}

// First sign-in: the person's name and their first workspace's name, which
// the preview shows in the workspace switcher as it is typed.
function ProfileForm(props: { store: Store }) {
  const [name, setName] = createSignal("");
  const [workspace, setWorkspace] = createSignal("Personal");
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  async function save() {
    const value = name().trim();
    if (!value) return setError("Enter your name.");
    setError("");
    setBusy(true);
    await attempt(() => props.store.createProfile(value, workspace().trim()));
    setBusy(false);
  }
  return (
    <Gate picture={<PersonPicture name={name()} workspace={workspace().trim() || (name().trim() ? `${name().trim()}'s workspace` : "Your workspace")} />} foot={() => <GateFoot store={props.store} />}>
      <SetupSteps at={1} />
      <h1>Set up your workspace</h1>
      <div class="stack">
        <TextField class="field" value={name()} onChange={setName} validationState={error() ? "invalid" : "valid"}>
          <TextFieldLabel>Your name</TextFieldLabel>
          <TextFieldInput type="text" autocomplete="name" maxlength={80} ref={focusOnMount} onKeyDown={onEnter(save)} />
          <TextFieldErrorMessage>{error()}</TextFieldErrorMessage>
        </TextField>
        <div class="stack tight">
          <TextField class="field" value={workspace()} onChange={setWorkspace}>
            <TextFieldLabel>Workspace name</TextFieldLabel>
            <TextFieldInput type="text" maxlength={100} onKeyDown={onEnter(save)} />
          </TextField>
          <div class="row" role="group" aria-label="Suggested names">
            <For each={WORKSPACE_NAMES}>{(n) => <Button variant="outline" size="sm" onClick={() => setWorkspace(n)}>{n}</Button>}</For>
          </div>
        </div>
        <div class="row gate-actions"><Button size="lg" onClick={save} disabled={busy()}>Create workspace</Button></div>
      </div>
    </Gate>
  );
}

// Several workspaces, or none yet.
export function Workspaces(props: { store: Store }) {
  const store = useStore(props.store);
  const [creating, setCreating] = createSignal(false);
  return (
    <Gate preview={<SamplePreview highlight="workspace" />}>
      <SetupSteps at={1} returning={store().setUpBefore || store().accounts.length > 0} />
      <h1>{store().accounts.length ? "Workspaces" : "Set up your workspace"}</h1>
      <div class="stack">
        <Show when={store().accounts.length} fallback={<NewWorkspaceForm store={props.store} />}>
          <div class="list">
            <For each={store().accounts}>{(a) => <button onClick={() => props.store.chooseWorkspace(a.id)}>{a.name}</button>}</For>
          </div>
          <div><Button variant="outline" onClick={() => setCreating(true)}>New workspace</Button></div>
          <NewWorkspaceDialog store={props.store} open={creating()} onOpenChange={setCreating} />
        </Show>
      </div>
      <GateFoot store={props.store} />
    </Gate>
  );
}

function NewWorkspaceForm(props: { store: Store; onDone?: () => void }) {
  const [name, setName] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  async function save() {
    const value = name().trim();
    if (!value || !(await confirmLeave(props.store, "Create"))) return;
    setBusy(true);
    if (await attempt(() => props.store.createWorkspace(value))) props.onDone?.();
    setBusy(false);
  }
  return (
    <div class="stack tight">
      <TextField class="field" value={name()} onChange={setName}>
        <TextFieldLabel>Workspace name</TextFieldLabel>
        <TextFieldInput type="text" ref={focusOnMount} onKeyDown={onEnter(save)} />
      </TextField>
      <Button onClick={save} disabled={busy()}>Create</Button>
    </div>
  );
}

export function NewWorkspaceDialog(props: { store: Store; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent>
        <DialogTitle>New workspace</DialogTitle>
        <NewWorkspaceForm store={props.store} onDone={() => props.onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}


// Renames the open workspace.
export function renameWorkspace(store: Store) {
  void openDialog((close) => {
    const [open, setOpen] = createSignal(true);
    const [name, setName] = createSignal(store.workspaceName);
    const [busy, setBusy] = createSignal(false);
    const done = () => { setOpen(false); close(); };
    async function save() {
      const value = name().trim();
      if (!value || value === store.workspaceName) return done();
      setBusy(true);
      if (await attempt(() => store.renameWorkspace(value))) done();
      setBusy(false);
    }
    return (
      <Dialog open={open()} onOpenChange={(next) => { if (!next) done(); }}>
        <DialogContent>
          <DialogTitle>Rename workspace</DialogTitle>
          <div class="stack tight">
            <TextField class="field" value={name()} onChange={setName}>
              <TextFieldLabel>Workspace name</TextFieldLabel>
              <TextFieldInput type="text" maxLength={100} ref={focusOnMount} onKeyDown={onEnter(() => void save())} />
            </TextField>
            <Button onClick={() => void save()} disabled={busy()}>Rename</Button>
          </div>
        </DialogContent>
      </Dialog>
    );
  });
}

