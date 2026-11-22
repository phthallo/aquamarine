import { createSignal, For, Show } from "solid-js";
import type { Store } from "../../store";
import type { PublishingDomain } from "../../types";
import { Button } from "~/ui/button";
import { attempt, note } from "../../notify";
import { fmtRelative } from "../../format";
import { confirm } from "../confirm";
import { shortList } from "../takedown";
import { LoadState, Row, useLoad } from "./row";

const STATUS = { pending: "Waiting for DNS", verified: "Verified", failed: "Failed" } as const;

// Custom domains for published pages. A domain is usable once its TXT
// record is found; the server keeps checking for a week.
export function Domains(props: { store: Store }) {
  const { value: loaded, setValue: setDomains, error, load } = useLoad(() => props.store.api.publishingDomains());
  const domains = (): PublishingDomain[] => loaded() || [];
  const [host, setHost] = createSignal("");
  const [checking, setChecking] = createSignal<string>();
  const api = () => props.store.api;

  const replace = (d: PublishingDomain) => setDomains(domains().map((x) => (x.id === d.id ? d : x)));

  async function add(e: SubmitEvent) {
    e.preventDefault();
    if (await attempt(async () => setDomains([...domains(), await api().addPublishingDomain(host().trim())]))) setHost("");
  }

  async function check(d: PublishingDomain) {
    setChecking(d.id);
    await attempt(async () => {
      const checked = await api().checkPublishingDomain(d.id);
      replace(checked);
      if (checked.status === "verified") note(`${checked.host} is verified`);
    });
    setChecking(undefined);
  }

  async function remove(d: PublishingDomain) {
    const live = d.publications.filter((p) => p.live);
    const body = live.length
      ? `${shortList(live.map((p) => `https://${d.host}${p.path}`))} ${live.length === 1 ? "moves" : "move"} to the main address. Links shared with the old address stop working.`
      : "No published pages use it.";
    if (!(await confirm(`Remove ${d.host}?`, { body, action: "Remove domain", danger: true }))) return;
    if (await attempt(async () => {
      const { moved } = await api().removePublishingDomain(d.id, live.length > 0);
      if (moved.length) await props.store.refresh();
    })) setDomains(domains().filter((x) => x.id !== d.id));
  }

  const hint = (d: PublishingDomain) => {
    if (d.status === "verified") return `${d.publications.length} published ${d.publications.length === 1 ? "page" : "pages"}`;
    const checked = d.checked_at ? ` Checked ${fmtRelative(d.checked_at)}.` : "";
    return `${d.failure || ""}${checked}`.trim();
  };

  return (
    <div class="group">
      <h2>Custom domains</h2>
      <Show when={!loaded()}><LoadState error={error()} retry={load} /></Show>
      <For each={domains()}>{(d) => (
        <>
          <Row label={d.host} hint={hint(d)}>
            <div class="row">
              <span class="domain-status" data-status={d.status}>{STATUS[d.status]}</span>
              <Show when={d.status !== "verified"}>
                <Button size="sm" variant="outline" disabled={checking() === d.id} onClick={() => check(d)}>{checking() === d.id ? "Checking" : "Check now"}</Button>
              </Show>
              <Button size="sm" variant="destructive" onClick={() => remove(d)}>Remove</Button>
            </div>
          </Row>
          <Show when={d.status !== "verified"}>
            <Row label="Add these DNS records" block>
              <table class="dns-records">
                <thead><tr><th>Type</th><th>Name</th><th>Value</th></tr></thead>
                <tbody>
                  <For each={d.records}>{(r) => (
                    <tr><td>{r.type}</td><td><code>{r.name}</code></td><td><code>{r.value}</code></td></tr>
                  )}</For>
                </tbody>
              </table>
            </Row>
          </Show>
        </>
      )}</For>
      <form class="row block" onSubmit={add}>
        <div>
          <label for="domain-host">Add a domain</label>
          <div class="hint">Published pages can then be moved to it from their Publish panel.</div>
        </div>
        <input type="text" id="domain-host" required value={host()} placeholder="notes.yourdomain.com" spellcheck={false} autocapitalize="off"
          onInput={(e) => setHost(e.currentTarget.value)} />
        <div class="form-actions"><Button size="sm" type="submit">Add domain</Button></div>
      </form>
    </div>
  );
}
