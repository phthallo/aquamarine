import { createSignal, For, onCleanup, Show } from "solid-js";
import type { Store } from "../../store";
import type { PublishingDomain } from "../../types";
import { Button } from "~/ui/button";
import { attempt, note } from "../../notify";
import { fmtRelative } from "../../format";
import { shortList } from "../takedown";
import { AddForm, MoreMenu, removeItem, Row, SettingsList, useLoad } from "./row";

const STATUS = {
  pending: { label: "Waiting for DNS", tone: "warn" },
  verified: { label: "Verified", tone: "ok" },
  failed: { label: "Failed", tone: "danger" }
} as const;

const DOMAIN_POLL_MS = 60_000;

// Custom domains for published pages. A domain is usable once its TXT
// record is found; the server keeps checking for a week.
export function Domains(props: { store: Store }) {
  const { value: loaded, setValue, error, load } = useLoad(() => props.store.api.publishingDomains());
  const domains = (): PublishingDomain[] => loaded() || [];
  const [host, setHost] = createSignal("");
  const [checking, setChecking] = createSignal<string>();
  const api = () => props.store.api;
  // Counts changes made here, so a poll answer read before one is dropped.
  let edits = 0;
  const setDomains = (update: PublishingDomain[] | ((list: PublishingDomain[] | null) => PublishingDomain[])) => {
    edits++;
    setValue(typeof update === "function" ? update : () => update);
  };

  const replace = (d: PublishingDomain) => setDomains(domains().map((x) => (x.id === d.id ? d : x)));

  // The server's own checks can verify a domain while this tab is open.
  const poll = setInterval(() => {
    if (!domains().some((d) => d.status !== "verified")) return;
    const before = edits;
    api().publishingDomains().then((list) => { if (edits === before) setValue(() => list); }, () => {});
  }, DOMAIN_POLL_MS);
  onCleanup(() => clearInterval(poll));

  const [adding, setAdding] = createSignal(false);
  async function add(e: SubmitEvent) {
    e.preventDefault();
    if (await attempt(async () => setDomains([...domains(), await api().addPublishingDomain(host().trim())]))) { setHost(""); setAdding(false); }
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
    await removeItem(d, setDomains, { title: `Remove ${d.host}?`, body, action: "Remove domain" }, async () => {
      const { moved } = await api().removePublishingDomain(d.id, live.length > 0);
      if (moved.length) await props.store.refresh();
    });
  }

  const hint = (d: PublishingDomain) => {
    if (d.status === "verified") return `${d.publications.length} published ${d.publications.length === 1 ? "page" : "pages"}`;
    const checked = d.checked_at ? ` Checked ${fmtRelative(d.checked_at)}.` : "";
    return `${d.failure || ""}${checked}`.trim();
  };

  return (
    <div class="group">
      <h2>Custom domains</h2>
      <SettingsList items={loaded()} error={error()} retry={load} empty="No custom domains" label="Custom domains">{(d) => (
        <>
          <Row label={d.host} hint={hint(d)}>
            <div class="row">
              <span class={`chip ${STATUS[d.status].tone}`}>{STATUS[d.status].label}</span>
              <Show when={d.status !== "verified"}>
                <Button size="sm" variant="outline" disabled={checking() === d.id} onClick={() => check(d)}>{checking() === d.id ? "Checking" : "Check now"}</Button>
              </Show>
              <MoreMenu label={`${d.host} actions`} actions={[{ label: "Remove", run: () => remove(d) }]} />
            </div>
          </Row>
          <Show when={d.status !== "verified"}>
            <Row label="Add these DNS records" block
              hint={d.records.some((r) => r.type === "ALIAS") ? "A bare domain can't use a CNAME. Use your DNS provider's ALIAS, ANAME or flattened CNAME." : null}>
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
      )}</SettingsList>
      <AddForm label="Add domain" open={adding()} onOpen={() => setAdding(true)}>
        <Row label="Domain" for="domain-host" hint="Published pages move to it from their Publish panel.">
          <form class="row" onSubmit={add}>
            <input type="text" id="domain-host" required value={host()} placeholder="notes.yourdomain.com" spellcheck={false} autocapitalize="off"
              onInput={(e) => setHost(e.currentTarget.value)} />
            <Button size="sm" type="submit">Add</Button>
            <Button size="sm" variant="outline" type="button" onClick={() => setAdding(false)}>Cancel</Button>
          </form>
        </Row>
      </AddForm>
    </div>
  );
}
