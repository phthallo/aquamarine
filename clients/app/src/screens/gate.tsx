import { createSignal, onCleanup, Show, Switch, Match, For, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { GithubWebStart } from "../types";
import { Button } from "~/ui/button";
import { TextField, TextFieldInput, TextFieldLabel, TextFieldErrorMessage } from "~/ui/text-field";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { attempt } from "../notify";
import { openExternal } from "../platform";
import { fileName } from "../vault";

// Screens before the workspace: server address, sign-in, first-run profile
// and workspace choice.

interface DeviceCode {
  device_code: string;
  user_code: string;
  verification_uri: string;
  interval?: number;
}

// Focuses the element once it is in the document.
function focusOnMount(el: HTMLElement) {
  queueMicrotask(() => el.focus());
}

const onEnter = (run: () => void) => (e: KeyboardEvent) => { if (e.key === "Enter") run(); };

function Gate(props: { children: JSX.Element }) {
  return <div class="gate"><div class="card">{props.children}</div></div>;
}

export function Setup(props: { store: Store }) {
  const [url, setUrl] = createSignal("https://");
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);

  async function save() {
    const address = url().trim();
    let ok = false;
    try {
      const u = new URL(address);
      ok = /^https?:$/.test(u.protocol) && u.hostname !== "";
    } catch {
      ok = false;
    }
    if (!ok) {
      setError("Enter the address of your Aquamarine server, starting with https://");
      return;
    }
    setError("");
    setBusy(true);
    try {
      await props.store.setServer(address);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Gate>
      <h1>Aquamarine</h1>
      <div class="brand">Connect to your server</div>
      <TextField class="field" value={url()} onChange={setUrl} validationState={error() ? "invalid" : "valid"}>
        <TextFieldLabel>Server</TextFieldLabel>
        <TextFieldInput type="url" spellcheck={false} autocomplete="off" ref={focusOnMount} onKeyDown={onEnter(save)} />
        <TextFieldErrorMessage>{error()}</TextFieldErrorMessage>
      </TextField>
      <Button onClick={save} disabled={busy()}>Continue</Button>
    </Gate>
  );
}

type SignInStep = "probe" | "start" | "github" | "email" | "code";

// A GitHub sign-in under way: in the system browser, polled with the code the
// server gave, or GitHub's device flow with a code the person types in.
type GithubPending = { kind: "web"; start: GithubWebStart } | { kind: "device"; device: DeviceCode };

// The server's poll limit is 30 a minute.
const WEB_POLL = 3000;

// Sign-in: GitHub in the system browser when the server offers it (GitHub's
// device flow as the fallback), a one-time email code otherwise. The server
// is probed first when its methods are not known.
export function SignIn(props: { store: Store }) {
  const store = useStore(props.store);
  const [step, setStep] = createSignal<SignInStep>("probe");
  const [mode, setMode] = createSignal<GithubPending["kind"]>("web");
  const [pending, setPending] = createSignal<GithubPending | null>(null);
  const [error, setError] = createSignal("");
  const [email, setEmail] = createSignal("");
  const [code, setCode] = createSignal("");
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let interval = 5000;

  function set(next: SignInStep) {
    setError("");
    setStep(next);
  }

  async function probe() {
    try {
      await props.store.setServer(props.store.server!);
      begin();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  // The first step after the server's methods are known. GitHub alone goes
  // straight to the browser.
  function begin() {
    if (store().githubSignIn && store().emailSignIn) set("start");
    else if (store().githubSignIn) startGithub();
    else set("email");
  }

  function startGithub(kind: GithubPending["kind"] = mode()) {
    clearTimeout(pollTimer);
    setPending(null);
    setMode(kind);
    set("github");
    return kind === "web" ? startWeb() : startDevice();
  }

  async function startWeb() {
    try {
      const start = await props.store.githubWebStart();
      setPending({ kind: "web", start });
      openExternal(start.url);
      schedulePoll(WEB_POLL);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function startDevice() {
    try {
      const device = (await props.store.githubDeviceCode()) as DeviceCode;
      setPending({ kind: "device", device });
      interval = (Number(device.interval) || 5) * 1000 + 1000;
      openExternal(device.verification_uri);
      schedulePoll(interval);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function schedulePoll(ms: number) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, ms);
  }

  async function poll() {
    const polled = pending();
    if (!polled) return;
    try {
      const result = polled.kind === "web"
        ? await props.store.githubWebPoll(polled.start.code)
        : await props.store.githubPoll(polled.device.device_code);
      // Back or a fresh start while the request was out: this poll is over.
      if (result === "done" || pending() !== polled) return;
      if (result === "slow_down") interval += 5000;
      schedulePoll(polled.kind === "web" ? WEB_POLL : interval);
    } catch (e) {
      setError((e as Error).message);
      setPending(null);
    }
  }

  function back() {
    clearTimeout(pollTimer);
    setPending(null);
    set("start");
  }

  async function sendCode() {
    const address = email().trim();
    if (!address) return;
    setEmail(address);
    if (await attempt(() => props.store.requestCode(address))) set("code");
  }

  async function redeem() {
    const value = code().trim();
    if (!value) return;
    await attempt(() => props.store.redeemCode(value));
  }

  if (props.store.signInKnown) begin();
  else probe();

  onCleanup(() => {
    clearTimeout(pollTimer);
    setPending(null);
  });

  const webPending = () => { const p = pending(); return p?.kind === "web" ? p.start : null; };
  const devicePending = () => { const p = pending(); return p?.kind === "device" ? p.device : null; };
  const changeServer = () => <Button variant="link" onClick={() => props.store.clearServer()}>Change server</Button>;
  const backButton = () => <Button variant="ghost" size="sm" onClick={back}>Back</Button>;
  const spinner = (text: string) => <div class="muted"><span class="spinner" />{text}</div>;
  const err = () => <Show when={error()}><div class="error">{error()}</div></Show>;

  return (
    <Gate>
      <h1>Aquamarine</h1>
      <div class="brand">{store().server}</div>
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
            <Button onClick={() => startGithub()}>Sign in with GitHub</Button>
            <Button variant="outline" onClick={() => set("email")}>Sign in with email</Button>
            {err()}
            {changeServer()}
          </Match>
          <Match when={step() === "github"}>
            <Switch
              fallback={
                <>
                  <Show when={error()} fallback={spinner(mode() === "web" ? "Opening your browser" : "Contacting GitHub")}>{err()}</Show>
                  <div class="row">
                    <Show when={error()}>
                      <Button onClick={() => startGithub()}>Try again</Button>
                      <Show when={mode() === "web"}><Button variant="outline" onClick={() => startGithub("device")}>Use a code instead</Button></Show>
                    </Show>
                    {store().emailSignIn ? backButton() : changeServer()}
                  </div>
                </>
              }
            >
              <Match when={webPending()}>
                {(start) => (
                  <>
                    <p>Finish signing in with GitHub in your browser.</p>
                    {spinner("Waiting for the browser")}
                    <div class="row">
                      <Button variant="outline" onClick={() => openExternal(start().url)}>Open the browser again</Button>
                      <Button variant="ghost" size="sm" onClick={() => startGithub("device")}>Use a code instead</Button>
                      {store().emailSignIn ? backButton() : changeServer()}
                    </div>
                  </>
                )}
              </Match>
              <Match when={devicePending()}>
                {(device) => (
                  <>
                    <p>Enter this code on GitHub</p>
                    <div class="code">{device().user_code}</div>
                    {spinner("Waiting for GitHub")}
                    <div class="row">
                      <Button variant="outline" onClick={() => openExternal(device().verification_uri)}>Open GitHub</Button>
                      {store().emailSignIn ? backButton() : changeServer()}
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
            <Button onClick={sendCode}>Send code</Button>
            {err()}
            <div class="row">
              <Show when={store().githubSignIn}>{backButton()}</Show>
              {changeServer()}
            </div>
          </Match>
          <Match when={step() === "code"}>
            <p class="muted">Code sent to {email()}</p>
            <TextField class="field" value={code()} onChange={setCode}>
              <TextFieldLabel>Code</TextFieldLabel>
              <TextFieldInput type="text" inputMode="numeric" autocomplete="one-time-code" spellcheck={false} ref={focusOnMount} onKeyDown={onEnter(redeem)} />
            </TextField>
            <Button onClick={redeem}>Sign in</Button>
            {err()}
            <div class="row"><Button variant="ghost" size="sm" onClick={() => set("email")}>Back</Button></div>
          </Match>
        </Switch>
      </div>
    </Gate>
  );
}

export function Profile(props: { store: Store }) {
  const [name, setName] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  async function save() {
    const value = name().trim();
    if (!value) return;
    setBusy(true);
    await attempt(() => props.store.createProfile(value));
    setBusy(false);
  }
  return (
    <Gate>
      <h1>What should we call you?</h1>
      <div class="brand">This makes your account and first workspace</div>
      <TextField class="field" value={name()} onChange={setName}>
        <TextFieldLabel>Name</TextFieldLabel>
        <TextFieldInput type="text" autocomplete="name" ref={focusOnMount} onKeyDown={onEnter(save)} />
      </TextField>
      <div class="row">
        <Button onClick={save} disabled={busy()}>Continue</Button>
        <Button variant="ghost" onClick={() => props.store.signOut()}>Sign out</Button>
      </div>
    </Gate>
  );
}

// Several workspaces, or none yet.
export function Workspaces(props: { store: Store }) {
  const store = useStore(props.store);
  const [creating, setCreating] = createSignal(false);
  return (
    <Gate>
      <h1>{store().accounts.length ? "Workspaces" : "Name your workspace"}</h1>
      <Show when={store().accounts.length} fallback={<NewWorkspaceForm store={props.store} />}>
        <div class="list">
          <For each={store().accounts}>{(a) => <button onClick={() => props.store.chooseWorkspace(a.id)}>{a.name}</button>}</For>
        </div>
        <Button variant="outline" onClick={() => setCreating(true)}>New workspace</Button>
        <NewWorkspaceDialog store={props.store} open={creating()} onOpenChange={setCreating} />
      </Show>
      <div class="row"><Button variant="ghost" size="sm" onClick={() => props.store.signOut()}>Sign out</Button></div>
    </Gate>
  );
}

function NewWorkspaceForm(props: { store: Store; onDone?: () => void }) {
  const [name, setName] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  async function save() {
    const value = name().trim();
    if (!value) return;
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

// On desktop every workspace mirrors into a folder of its own, chosen before
// the app opens: a new folder named after the workspace inside a chosen
// location, or an existing folder used as it is.
export function WorkspaceFolder(props: { store: Store }) {
  const store = useStore(props.store);
  const [mode, setMode] = createSignal<"new" | "existing">("new");
  const [picked, setPicked] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const name = () => store().accounts.find((a) => a.id === store().accountId)?.name || store().workspaceName || "Workspace";
  const path = () => {
    const base = picked();
    if (!base) return null;
    return mode() === "new" ? `${base.replace(/[\\/]+$/, "")}/${fileName(name())}` : base;
  };
  async function pick() {
    const title = mode() === "new" ? "Choose where to make the workspace folder" : "Choose the workspace folder";
    const chosen = await props.store.vault.fs.pickFolder(title);
    if (chosen) setPicked(chosen);
  }
  function switchMode(next: "new" | "existing") {
    setMode(next);
    setPicked(null);
  }
  async function save() {
    const target = path();
    if (!target) return;
    setBusy(true);
    await attempt(() => props.store.vault.open(target));
    setBusy(false);
  }
  return (
    <Gate>
      <h1>Choose a folder for {name()}</h1>
      <div class="brand">Notes are kept here as Markdown files. Edits made in the folder sync back.</div>
      <div class="stack tight">
        <div class="row" role="radiogroup" aria-label="Folder">
          <Button size="sm" variant={mode() === "new" ? "default" : "outline"} role="radio" aria-checked={mode() === "new"} onClick={() => switchMode("new")}>New folder</Button>
          <Button size="sm" variant={mode() === "existing" ? "default" : "outline"} role="radio" aria-checked={mode() === "existing"} onClick={() => switchMode("existing")}>Existing folder</Button>
        </div>
        <Button variant="outline" onClick={pick}>{mode() === "new" ? "Choose location" : "Choose folder"}</Button>
        <Show when={path()}>{(p) => <div class="muted folder-path">{p()}</div>}</Show>
        <Button onClick={save} disabled={busy() || !path()}>Continue</Button>
      </div>
      <div class="row"><Button variant="ghost" size="sm" onClick={() => props.store.signOut()}>Sign out</Button></div>
    </Gate>
  );
}

// For screens not yet in Solid: opens the dialog on its own and unmounts it
// once closed.
export function newWorkspace(store: Store) {
  const dispose = render(() => {
    const [open, setOpen] = createSignal(true);
    return <NewWorkspaceDialog store={store} open={open()} onOpenChange={(next) => { setOpen(next); if (!next) queueMicrotask(dispose); }} />;
  }, document.createElement("div"));
}
