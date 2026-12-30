import { createSignal } from "solid-js";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Tabs } from "~/ui/tabs";
import type { Store } from "../store";
import { Secret } from "./settings/row";
import "../styles/connect_agent.css";

type App = "claude-code" | "codex" | "other";
const APPS: { id: App; label: string }[] = [{ id: "claude-code", label: "Claude Code" }, { id: "codex", label: "Codex" }, { id: "other", label: "Other" }];

// How an outside agent gets into a channel: its app's connection to this
// server, then what to tell it. `channel`: a project's id or "general", as the
// channel tools take it.
export function connectAgent(store: Store, channel: string, name: string) {
  const address = new URL("/mcp", store.server || location.origin).href;
  const steps: Record<App, { code: string; copy: string; then: string }> = {
    "claude-code": { code: `claude mcp add --transport http aquamarine ${address}`, copy: "Copy command", then: "Run /mcp, sign in and choose Change." },
    codex: { code: `codex mcp add aquamarine --url ${address}\ncodex mcp login aquamarine`, copy: "Copy commands", then: "Choose Change when you sign in." },
    other: { code: address, copy: "Copy address", then: "Add it as an HTTP MCP server, sign in and choose Change." }
  };
  const tell = `Read the Aquamarine channel "${name}" with channel_read (channel: "${channel}"), then call channel_wait with command: true and run the command it gives you in the background. When it ends, read what it printed and run it again. If aq isn't installed, keep calling channel_wait without command instead. Answer messages that name you with channel_post, and use the same session name in every call.`;
  const [app, setApp] = createSignal<App>("claude-code");
  const step = () => steps[app()];
  return openDialog((close) => (
    <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent class="connect-agent">
        <DialogTitle>Connect an agent</DialogTitle>
        <Tabs id="connect-agent" label="App" items={APPS} value={app()} onChange={setApp} />
        <div role="tabpanel" id="connect-agent-panel" aria-labelledby={`connect-agent-${app()}`}>
          <Secret value={step().code} copy={step().copy} />
          <p>{step().then}</p>
        </div>
        <div class="field">
          <span class="label">Then tell the agent</span>
          <Secret value={tell} copy="Copy text for the agent" />
        </div>
      </DialogContent>
    </Dialog>
  ));
}
