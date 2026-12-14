// Devices sharing one workspace through random outages, restarts and
// crashes. Whatever a device kept (saveNow resolved) reaches the server once,
// and every device ends with the server's tasks and note.
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";

const SEEDS = 25;
const STEPS = 40;
const signedIn = { server: "https://s", token: "tok", account: "a1" };
const tick = () => new Promise((r) => setTimeout(r, 0));

function random(seed) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
}

async function run(seed) {
  const rand = random(seed);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const server = fakeServer({ pages: [{ id: "p1", title: "Home", icon: null, body: "start", updated_at: "2026-11-01T10:00:00Z" }] });
  const log = [];
  // The fake records no change for these writes; the real server records one
  // for every write, which is how the other device hears of it.
  const serverFetch = async (url, init = {}) => {
    const res = await server.fetch(url, init);
    if (!res.ok) return res;
    const path = new URL(url).pathname.replace(/^\/api\/v1/, "");
    const action = path.match(/^\/tasks\/([^/]+)\/(complete|reopen)$/);
    const one = path.match(/^\/tasks\/([^/]+)$/);
    if (path === "/captures") for (const task of (await res.clone().json()).tasks) server.change("Task", task, "created");
    else if (action) server.change("Task", server.state.tasks.find((t) => t.id === action[1]));
    else if (one && init.method === "DELETE") server.change("Task", { id: one[1] }, "deleted");
    else if (path === "/pages/p1" && init.method === "PATCH") server.change("Page", server.state.pages.find((p) => p.id === "p1"));
    return res;
  };

  // A tab's session storage, which holds its outbox's tab id, outlives a reload.
  const device = (name) => ({ name, storage: memoryStorage(signedIn), session: memoryStorage(), offline: false, pending: [], holds: [], store: null, life: null });
  // What one run of the app sees. Once it ends, its storage writes are lost
  // and its requests never answer, though one already sent may still reach
  // the server.
  const view = (base, life) => ({
    getItem: (k) => base.getItem(k),
    setItem: (k, v) => { if (life.alive) base.setItem(k, v); },
    removeItem: (k) => { if (life.alive) base.removeItem(k); },
    key: (i) => base.key(i),
    get length() { return base.length; }
  });
  const start = async (d) => {
    if (d.life) {
      d.store.stop();
      d.life.alive = false;
    }
    const life = (d.life = { alive: true });
    const fetch = async (url, init) => {
      if (d.offline) throw new TypeError("fetch failed");
      if (!life.alive) return new Promise(() => {});
      const res = await serverFetch(url, init);
      return life.alive ? res : new Promise(() => {});
    };
    d.store = await Store.open(view(d.storage, life), { fetch, session: view(d.session, life) });
  };
  const devices = [device("a"), device("b")];
  // Signing in loads the workspace once. A device that never loaded it keeps
  // writes in memory only and says so (outbox.test.js).
  for (const d of devices) {
    await start(d);
    await d.store.refresh();
  }

  // Kept: titles and bodies a device stored before it could crash. Made:
  // everything asked for, which a crash may lose but never duplicate.
  const kept = { tasks: new Set(), bodies: new Set(), deleted: new Set() };
  const made = { tasks: new Set(), bodies: new Set() };
  // Tasks whose delete was committed, which a crash may still lose.
  const deleting = new Set();
  // A held delete's Undo window ends: it is queued like any other write.
  const commit = (d, hold) => {
    deleting.add(hold.title);
    d.pending.push(["deleted", hold.title]);
  };
  // For each body, the edits made on top of it, which may replace it.
  const editedOver = new Map();
  let n = 0;

  const steps = {
    async capture(d) {
      const title = `task ${seed}-${++n}`;
      made.tasks.add(title);
      d.pending.push(["tasks", title]);
      await d.store.capture(title);
    },
    async complete(d) {
      const open = [...d.store.tasks.values()].filter((t) => t.status !== "done" && !String(t.id).startsWith("local"));
      if (open.length) await d.store.completeTask(pick(open).id);
    },
    // Page lists leave out bodies; the editor loads the note before it can be edited.
    async edit(d) {
      const open = await d.store.loadPage("p1").catch(() => null);
      if (open?.body == null) return;
      const body = `body ${seed}-${++n}`;
      made.bodies.add(body);
      editedOver.set(open.body, (editedOver.get(open.body) ?? new Set()).add(body));
      d.pending.push(["bodies", body]);
      await d.store.updatePage("p1", { body });
    },
    // Deleting offers Undo for a while before the delete is queued.
    async remove(d) {
      const tasks = [...d.store.tasks.values()].filter((t) => !t.parent_id);
      if (!tasks.length) return;
      const task = pick(tasks);
      let end;
      const window = new Promise((resolve) => (end = resolve));
      d.holds.push({ title: task.title, handle: d.store.holdDelete("task", task.id, window), end });
    },
    async undo(d) {
      if (!d.holds.length) return;
      const hold = d.holds.splice(Math.floor(rand() * d.holds.length), 1)[0];
      hold.handle.undo();
    },
    async endUndo(d) {
      if (!d.holds.length) return;
      const hold = d.holds.splice(Math.floor(rand() * d.holds.length), 1)[0];
      hold.end();
      await hold.handle.settled;
      commit(d, hold);
    },
    // `closing`: the page is going, which ends every Undo window.
    async save(d, closing = false) {
      if (closing) for (const hold of d.holds.splice(0)) commit(d, hold);
      await d.store.saveNow(closing);
      // Writes the device warns it could not keep are not counted as kept.
      if (d.store.outboxAtRisk) return;
      for (const [kind, value] of d.pending.splice(0)) kept[kind].add(value);
    },
    async offline(d) { d.offline = !d.offline; },
    async sync(d) { await d.store.sync().catch(() => {}); },
    async wait() { await tick(); },
    async restart(d) {
      await steps.save(d, true);
      await start(d);
    },
    async crash(d) {
      d.pending.length = 0;
      d.holds.length = 0;
      await start(d);
    }
  };

  for (let i = 0; i < STEPS; i++) {
    const d = pick(devices);
    const name = pick(Object.keys(steps));
    log.push(`${d.name}.${name}`);
    await steps[name](d);
  }

  for (const d of devices) {
    d.offline = false;
    while (d.holds.length) await steps.endUndo(d);
    await steps.save(d);
  }
  // sync() returns at once while another sync runs, so each round waits that one out.
  for (let round = 0; round < 3; round++) {
    for (const d of devices) {
      await vi.waitFor(() => expect(d.store.syncing).toBe(false));
      await d.store.sync();
    }
  }

  const where = `seed ${seed}: ${log.join(" ")}`;
  const titles = server.state.tasks.map((t) => t.title);
  for (const title of made.tasks) {
    const count = titles.filter((t) => t === title).length;
    expect(count, `${title} reached the server ${count} times. ${where}`).toBeLessThanOrEqual(1);
    if (kept.deleted.has(title)) expect(count, `${title} was deleted and kept but is still on the server. ${where}`).toBe(0);
    else if (kept.tasks.has(title) && !deleting.has(title)) expect(count, `${title} was kept but never reached the server. ${where}`).toBe(1);
  }
  const bodies = server.state.pages.map((p) => p.body ?? "").join("\n");
  // An edit sent before a crash can replace a body without ever counting as kept.
  const sent = new Set(server.state.requests.filter((r) => r.method === "PATCH" && r.path === "/pages/p1").map((r) => r.body.body));
  for (const body of kept.bodies) {
    if ([...(editedOver.get(body) ?? [])].some((next) => kept.bodies.has(next) || sent.has(next))) continue;
    expect(bodies, `${body} was kept, no later edit was sent, and it is in no note. ${where}`).toContain(body);
  }

  const serverTasks = server.state.tasks.map((t) => `${t.title}:${t.status === "done"}`).sort();
  const serverHome = server.state.pages.find((p) => p.id === "p1")?.body;
  for (const d of devices) {
    const local = [...d.store.tasks.values()].filter((t) => !t.parent_id).map((t) => `${t.title}:${t.status === "done"}`).sort();
    expect(local, `device ${d.name} has different tasks. ${where}`).toEqual(serverTasks);
    // A device that never opened the note holds no body for it.
    const body = d.store.pages.get("p1")?.body;
    if (body != null) expect(body, `device ${d.name} has a different note. ${where}`).toBe(serverHome);
    d.store.stop();
  }
}

describe("devices sharing a workspace", () => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    it(`keep every saved write, once, and agree with the server (seed ${seed})`, () => run(seed));
  }
});
