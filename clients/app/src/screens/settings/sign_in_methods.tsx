import { Show } from "solid-js";
import type { Store } from "../../store";
import type { LinkedProvider, SignInMethodList, WebSignInProvider } from "../../types";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { inTauri, openExternal } from "../../platform";
import { confirm } from "../confirm";
import { Row, LoadState, useLoad } from "./row";

const NAME: Record<WebSignInProvider, string> = { google: "Google", github: "GitHub" };

// The browser session's CSRF token, which the web app's page carries. The
// desktop and Android apps have no browser session, so they connect and
// disconnect in the browser instead.
const csrfToken = () => (inTauri() || typeof document === "undefined" ? null : document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? null);

// How the person can sign in: Google, GitHub and email codes, as
// GET /settings/sign_in_methods lists them. Connecting and disconnecting
// happen on the server's browser routes (/session/google, /session/github),
// which keep at least one way in.
export function SignInMethods(props: { store: Store }) {
  const { value: methods, error, load } = useLoad(() => props.store.api.signInMethods());
  const back = () => `/${props.store.accountId}/app/settings/sign-in-and-devices`;
  const inBrowser = () => openExternal(`${props.store.server}${back()}`);

  // A form post, so the browser follows the server to the provider and back.
  function connect(provider: WebSignInProvider) {
    const csrf = csrfToken();
    if (!csrf) return void attempt(inBrowser);
    const form = document.createElement("form");
    form.method = "post";
    form.action = `${props.store.server}/session/${provider}`;
    for (const [name, value] of [["authenticity_token", csrf], ["return_to", back()]]) {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = name!;
      input.value = value!;
      form.append(input);
    }
    document.body.append(form);
    form.submit();
    form.remove();
  }

  async function disconnect(provider: WebSignInProvider, account: string | null) {
    const csrf = csrfToken();
    if (!csrf) return void attempt(inBrowser);
    const name = NAME[provider];
    const ok = await confirm(`Disconnect ${name}?`, {
      body: account ? `You can no longer sign in with ${name} as ${account}.` : undefined,
      action: "Disconnect"
    });
    if (!ok) return;
    await attempt(async () => {
      // The server answers with a redirect to `return_to` either way, so the
      // list is read again to show what happened.
      await (props.store.fetchFn ?? fetch)(`${props.store.server}/session/${provider}`, {
        method: "DELETE",
        headers: { "X-CSRF-Token": csrf, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ return_to: back() }),
        credentials: "same-origin",
        redirect: "manual"
      });
      await load();
    });
  }

  // The reason beside a Disconnect that would leave no way in.
  const lastWay = (provider: WebSignInProvider, list: SignInMethodList) => {
    const other: WebSignInProvider = provider === "google" ? "github" : "google";
    return list[other].offered && !list[other].linked
      ? `Add a passkey or connect ${NAME[other]} before you disconnect ${NAME[provider]}.`
      : `Add a passkey before you disconnect ${NAME[provider]}.`;
  };

  const row = (provider: WebSignInProvider, list: SignInMethodList) => {
    const linked: LinkedProvider = list[provider];
    return (
      <Show when={linked.offered || linked.linked}>
        <Show
          when={linked.linked}
          fallback={
            <Row label={NAME[provider]} hint="Not connected">
              <Button size="sm" variant="outline" onClick={() => connect(provider)}>{csrfToken() ? "Connect" : "Open in browser"}</Button>
            </Row>
          }
        >
          <Row label={NAME[provider]} hint={linked.account} detail={linked.can_disconnect ? undefined : lastWay(provider, list)}>
            <Button size="sm" variant="outline" disabled={!linked.can_disconnect} onClick={() => void disconnect(provider, linked.account)}>
              {csrfToken() || !linked.can_disconnect ? "Disconnect" : "Open in browser"}
            </Button>
          </Row>
        </Show>
      </Show>
    );
  };

  return (
    <div class="group">
      <h2>Sign-in methods</h2>
      <Show when={methods()} fallback={<LoadState error={error()} retry={load} />}>
        {(list) => (
          <>
            {row("google", list())}
            {row("github", list())}
            <Show when={list().email_codes}>
              <Row label="Email code" hint={list().email_address} />
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
