import { describe, it, expect } from "vitest";
import { Store } from "../src/store";
import { CORE, keysFor } from "../src/collection_keys";
import * as cc from "../src/collection_crypto";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { grant, identityIndex, identityKey, person } from "./account_key_fixture";

const signedIn = { server: "https://s", token: "tok", account: "a1" };

// Workspace a1 with its calendar events end-to-end encrypted, and this
// device approved with their key.
async function sealedCalendar() {
  const server = fakeServer();
  const storage = memoryStorage(signedIn);
  const store = new Store(storage, { fetch: server.fetch });
  await store.refresh();
  const keys = keysFor(store);
  await keys.ready(true, true);
  const me = await person();
  const key = await identityKey(me, 1);
  server.state.identity = await identityIndex(me, key, server.state.devicePublicKey!, "d1");
  server.state.grants.push(await grant("a1", CORE, "calendar_events", cc.randomBytes(32), key, me, key.id));
  server.state.encrypted[CORE] = { calendar_events: 1 };
  await keys.ready(true);
  await keys.trustApproval();
  return { server, storage, store };
}

const patches = (server: ReturnType<typeof fakeServer>, id: string) =>
  server.state.requests.filter((r) => r.method === "PATCH" && r.path === `/calendar_events/${id}`);

describe("sealed calendar events", () => {
  // The server can say an event came from a connected calendar, whose text
  // is sent plain; one whose text arrived sealed stays sealed.
  it("seals the next edit of an encrypted event the server relabels as a connected calendar's", async () => {
    const relabel = [
      ["keeping its ciphertext", (_event: Record<string, unknown>) => {}],
      ["sending made-up plain text", (event: Record<string, unknown>) => {
        delete event.ciphertext;
        delete event.key_version;
        event.title = "Imported";
      }]
    ] as const;
    for (const [name, change] of relabel) {
      for (const restart of [false, true]) {
        const { server, storage, store: first } = await sealedCalendar();
        const local = first.createEvent({ title: "Therapy", starts_at: "2026-11-10T10:00:00Z", ends_at: "2026-11-10T11:00:00Z" });
        await first.flush();
        const id = first.serverId(local);
        await first.calendar("2026-11-10", "2026-11-10", "UTC");
        await first.saveNow();
        let store = first;
        if (restart) {
          first.stop();
          store = Store.load(storage, { fetch: server.fetch });
          await keysFor(store).ready();
        }
        const served = server.state.events.find((e: { id: string }) => e.id === id);
        served.source = "google";
        change(served);
        await store.calendar("2026-11-10", "2026-11-10", "UTC");

        store.updateEvent(id, { record_refs: ["people/ada-1"], tags: ["health"] });
        await store.flush();
        const sent = patches(server, id);
        const label = `${name}${restart ? ", after a restart" : ""}`;
        expect(JSON.stringify(sent.map((r) => r.body)), label).not.toContain("ada-1");
        // A browser's device key lives only as long as the page here, so after
        // the restart this device has no key and the edit is refused instead.
        if (!restart) expect(sent[0]?.body.ciphertext, label).toEqual(expect.any(String));
        store.stop();
      }
    }
  });

  it("sends a connected calendar's event plain", async () => {
    const { server, store } = await sealedCalendar();
    server.state.events.push({ id: "g1", title: "Standup", starts_at: "2026-11-10T09:00:00Z", ends_at: "2026-11-10T09:15:00Z", source: "google" });
    await store.calendar("2026-11-10", "2026-11-10", "UTC");
    store.updateEvent("g1", { record_refs: ["people/ada-1"], tags: [] });
    await store.flush();
    expect(patches(server, "g1")[0].body).toEqual({ record_refs: ["people/ada-1"], tags: [] });
    store.stop();
  });
});
