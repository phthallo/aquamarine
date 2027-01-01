import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Api } from "../src/api";
import { Attachments, type AttachmentHost, type AttachmentKeys, type NoteEdit } from "../src/attachments";
import { decrypt, encrypt, randomBytes } from "../src/collection_crypto";
import { render } from "../src/markdown_render";
import { createSource } from "../src/editor/source";
import { createState, createView } from "../src/editor/rich";
import { pastedFiles } from "../src/editor/paste";
import { fromMarkdown, schema } from "../src/editor/markdown_doc";
import type { StoredAttachment, StoredAttachmentVersion } from "../src/types";
import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { memoryIdb } from "./memory_idb";

// jsdom's File cannot be read; the browser's can.
Object.assign(globalThis, { Blob: NodeBlob, File: NodeFile });

const ACCOUNT = "acc-1";

// The attachment routes, kept in memory, as the server answers them.
function server() {
  const rows: StoredAttachment[] = [];
  const bytes = new Map<string, Uint8Array>();
  const versions: { of: string; bytes: Uint8Array; row: StoredAttachmentVersion }[] = [];
  const posts: { query: URLSearchParams; type: string; body: Uint8Array }[] = [];
  let refuse: { status: number; body: Record<string, unknown> } | null = null;
  let loseAnswer = false;
  let offline = false;
  let held: Promise<void> | null = null;
  let onRead: (() => void) | null = null;
  const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
  const fetch = async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const path = url.pathname.replace("/api/v1", "");
    if (init.method === "POST" && path === "/attachments") {
      if (offline) throw new TypeError("Failed to fetch");
      const body = init.body instanceof Uint8Array ? init.body : new Uint8Array(await (init.body as Blob).arrayBuffer());
      const type = (init.headers as Record<string, string>)["Content-Type"];
      posts.push({ query: url.searchParams, type, body });
      if (refuse) return json(refuse.status, refuse.body);
      const q = url.searchParams;
      const existing = rows.find((r) => r.id === q.get("id"));
      if (existing) return json(200, existing);
      const sealed = q.has("ciphertext");
      let name = q.get("name");
      if (name) while (rows.some((r) => r.name?.toLowerCase() === name!.toLowerCase())) name = name.replace(/(\.\w+)$/, " 1$1");
      const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(body)))].map((b) => b.toString(16).padStart(2, "0")).join("");
      const row: StoredAttachment = {
        id: q.get("id")!, name: sealed ? null : name, content_type: sealed ? "application/octet-stream" : type, size: body.length, sha256, sealed,
        ...(sealed ? { ciphertext: q.get("ciphertext")!, key_version: Number(q.get("key_version")) } : {}), created_at: "2026-12-05T10:00:00Z"
      };
      rows.push(row);
      bytes.set(row.id, body);
      await held;
      if (loseAnswer) return json(503, { error: "the answer was lost" });
      return json(201, row);
    }
    if (path === "/attachments") return json(200, { attachments: rows });
    // A new version keeps the replaced bytes and details under `version`.
    const versioned = path.match(/^\/attachments\/([^/]+)\/versions(?:\/([^/]+))?$/);
    if (versioned) {
      const [, of, version] = versioned;
      if (!version) return json(200, { versions: versions.filter((v) => v.of === of).map((v) => v.row).reverse() });
      const kept = versions.find((v) => v.of === of && v.row.id === version);
      return kept ? new Response(new Uint8Array(kept.bytes), { status: 200 }) : json(404, { error: "not found" });
    }
    if (path.endsWith("/preview")) {
      const row = rows.find((r) => r.id === path.split("/")[2])!;
      const { sha256, ciphertext, key_version, ...preview } = JSON.parse(init.body as string);
      if (row.sha256 !== sha256 || row.sealed !== (ciphertext != null)) return json(404, { error: "not found" });
      Object.assign(row, ciphertext == null ? { preview } : { ciphertext, key_version });
      return json(200, row);
    }
    if (init.method === "PUT") {
      const id = path.split("/").pop()!;
      const row = rows.find((r) => r.id === id)!;
      const body = init.body instanceof Uint8Array ? init.body : new Uint8Array(await (init.body as Blob).arrayBuffer());
      const q = url.searchParams;
      versions.push({ of: id, bytes: bytes.get(id)!, row: { id: q.get("version")!, content_type: row.content_type, size: row.size, sha256: row.sha256!, sealed: row.sealed, ...(row.sealed ? { ciphertext: row.ciphertext, key_version: row.key_version } : {}), created_by: null, saved_at: row.created_at, created_at: "2026-12-06T10:00:00Z" } });
      Object.assign(row, { size: body.length, ...(row.sealed ? { ciphertext: q.get("ciphertext")!, key_version: Number(q.get("key_version")) } : { content_type: (init.headers as Record<string, string>)["Content-Type"] }) });
      bytes.set(id, body);
      return json(200, row);
    }
    const id = path.split("/").pop()!;
    if (!bytes.has(id)) return json(404, { error: "not found" });
    if (init.method === "DELETE") {
      rows.splice(rows.findIndex((r) => r.id === id), 1);
      bytes.delete(id);
      return new Response(null, { status: 204 });
    }
    onRead?.();
    return new Response(new Uint8Array(bytes.get(id)!), { status: 200 });
  };
  return {
    rows, bytes, posts, fetch,
    // `extra`: the rest of the error body, as the 413 of a full workspace has.
    refuse: (reason: string | null, status = 422, extra: Record<string, unknown> = {}) => { refuse = reason == null ? null : { status, body: { error: reason, ...extra } }; },
    loseAnswers: (on: boolean) => { loseAnswer = on; },
    unreachable: (on: boolean) => { offline = on; },
    // Files are stored, but their uploads aren't answered until the returned
    // function is called.
    holdAnswers: () => {
      let release = () => {};
      held = new Promise((done) => { release = () => { held = null; done(); }; });
      return () => release();
    },
    reading: (fn: (() => void) | null) => { onRead = fn; }
  };
}

// The pages key of an encrypted workspace, sealing as the key store does.
function sealedKeys(): AttachmentKeys {
  const key = randomBytes(32);
  const aad = (id: string) => `record|${ACCOUNT}|aquamarine|pages|${id}|1`;
  const open = async (id: string, ciphertext: string) => JSON.parse(await decrypt(key, ciphertext, aad(id)));
  return {
    encrypted: async () => true,
    sealing: () => true,
    seal: async (id, data) => ({ ciphertext: await encrypt(key, JSON.stringify(data), aad(id)), key_version: 1 }),
    open: (rows) => Promise.all(rows.map((r) => open(r.id, r.ciphertext!))),
    confirmed: () => true,
    openKept: open
  };
}

const plainKeys: AttachmentKeys = { encrypted: async () => false, sealing: () => false, seal: async () => { throw new Error("plain"); }, open: async (rows) => rows.map(() => null), confirmed: () => false, openKept: async () => { throw new Error("plain"); } };

// `held.keys` can be swapped later, as when notes become encrypted, and
// `held.account` with `held.generation` as a workspace switch changes them.
// `place`: where files not uploaded yet are kept on the device.
function setUp(keys: AttachmentKeys = plainKeys, { srv = server(), place = null as string | null } = {}) {
  const changed = vi.fn();
  const held = { keys, account: ACCOUNT, generation: 0 };
  const attachments = attachmentsOn(srv, () => held.keys, { account: () => held.account, generation: () => held.generation, changed, place: () => place });
  return { srv, attachments, changed, held };
}

function attachmentsOn(srv: ReturnType<typeof server>, keys: () => AttachmentKeys, host: Partial<AttachmentHost> = {}) {
  const api = new Api({ server: "https://notes.test", token: "t", account: ACCOUNT, fetch: srv.fetch as typeof fetch });
  const storage = new Map<string, string | null>();
  return new Attachments({ api: () => api, keys, account: () => ACCOUNT, generation: () => 0, changed: () => {}, noteId: (id) => id, editNote: () => {}, editMessage: () => {}, findNotes: async () => ({ later: [], gone: [] }), place: () => null, read: (key) => storage.get(key) ?? null, write: (key, value) => { storage.set(key, value); }, ...host });
}

// A note held as text, edited the way the editors edit it.
function note(text = "") {
  const doc = { text };
  const edit: NoteEdit = {
    insert: (markdown) => { doc.text += markdown; },
    replace: (markdown, next) => { doc.text = doc.text.replace(markdown, next); }
  };
  return { doc, edit };
}

// Every upload has been answered.
const idle = (a: Attachments) => vi.waitFor(() => expect(a.uploads.every((u) => u.error != null)).toBe(true));
const png = (name = "photo.png") => new File([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], name, { type: "image/png" });

let urls: Map<string, Blob>;
// jsdom has no blob URLs.
beforeEach(() => {
  urls = new Map();
  Object.assign(URL, {
    createObjectURL: (blob: Blob) => { const url = `blob:test/${urls.size}`; urls.set(url, blob); return url; },
    revokeObjectURL: () => {}
  });
});
afterEach(() => {
  delete (URL as { createObjectURL?: unknown }).createObjectURL;
  delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
});

describe("attachments", () => {
  it("links a pasted image at once, uploads it and shows it in the rendered note", async () => {
    const { srv, attachments } = setUp();
    const { doc, edit } = note("Trip ");
    attachments.add(png(), edit);
    expect(doc.text).toBe("Trip ![[photo.png]]");
    // The editor asks for the image before the server has it.
    const early = attachments.url("photo.png");
    await idle(attachments);
    expect(srv.posts).toHaveLength(1);
    expect(srv.posts[0].query.get("name")).toBe("photo.png");
    expect(srv.posts[0].type).toBe("image/png");
    expect([...srv.posts[0].body]).toEqual([137, 80, 78, 71, 1, 2, 3]);
    expect(attachments.uploads).toEqual([]);

    expect(await early).toBe("blob:test/0");
    const html = render(doc.text, { attachment: attachments.lookup });
    // A file name describes nothing; the `|` text does, and a number is a width.
    expect(html).toMatch(/<img src="blob:test\/0" alt="" loading="lazy" decoding="async" class="attachment-image"/);
    expect(render("![[photo.png|a sunny beach]] ![[photo.png|300]]", { attachment: attachments.lookup })).toMatch(/alt="a sunny beach".*width="300" alt=""/);
    expect(await urls.get("blob:test/0")!.arrayBuffer()).toEqual(new Uint8Array([137, 80, 78, 71, 1, 2, 3]).buffer);
    // Without the workspace's files the embed reads as before.
    expect(render(doc.text)).toContain("Image not available");
  });

  it("names a screenshot by date, numbers a clash, and links other files without embedding", async () => {
    const { srv, attachments } = setUp();
    const { doc, edit } = note();
    attachments.add(new File(["x"], "image.png", { type: "image/png" }), edit);
    expect(doc.text).toMatch(/^!\[\[Pasted image \d{14}\.png\]\]$/);
    await idle(attachments);
    attachments.add(png("Plan.pdf"), edit);
    attachments.add(png("plan.pdf"), edit);
    expect(doc.text).toContain("[[Plan.pdf]][[plan 1.pdf]]");
    await idle(attachments);
    expect(srv.rows.map((r) => r.name)).toContain("plan 1.pdf");
    expect(render("[[plan 1.pdf]]", { attachment: attachments.lookup })).toContain('data-attachment="plan 1.pdf"');
  });

  it("keeps a refused upload with its reason until it is tried again or discarded", async () => {
    const { srv, attachments } = setUp();
    srv.refuse("Files can be at most 25 MB");
    const { doc, edit } = note();
    const upload = attachments.add(png(), edit);
    await idle(attachments);
    expect(attachments.uploads.map((u) => [u.name, u.error])).toEqual([["photo.png", "Files can be at most 25 MB"]]);
    expect(doc.text).toBe("![[photo.png]]");

    srv.refuse(null);
    attachments.retry(upload.id);
    await idle(attachments);
    expect(attachments.uploads).toEqual([]);
    expect(attachments.find("photo.png")?.size).toBe(7);

    srv.refuse("file storage is unavailable; try again later");
    const second = attachments.add(png("other.png"), edit);
    await idle(attachments);
    attachments.discard(second.id);
    expect(doc.text).toBe("![[photo.png]]");
    expect(attachments.uploads).toEqual([]);
  });

  it.each([
    ["the workspace's files would pass its limit", "This workspace's files would pass its 5 GB limit. Delete some files to make room.", { used: 5 * 1024 ** 3 - 10, limit: 5 * 1024 ** 3 }, "the workspace's files are at their 5 GB limit. Delete attachments to make room.", false],
    ["the file is larger than one file may be", "Files can be at most 25 MB", {}, "Files can be at most 25 MB", true]
  ])("says when %s, and offers to try again only when that can help", async (_, said, extra, error, refused) => {
    const { srv, attachments } = setUp();
    srv.refuse(said, 413, extra);
    attachments.add(png(), note().edit);
    await idle(attachments);
    expect(attachments.uploads.map((u) => [u.error, u.refused])).toEqual([[error, refused]]);
  });

  it("seals the file and its name in an encrypted workspace and opens them on another device", async () => {
    const keys = sealedKeys();
    const { srv, attachments } = setUp(keys);
    const { edit } = note();
    attachments.add(png(), edit);
    await vi.waitFor(() => expect(attachments.uploads).toEqual([]));
    const post = srv.posts[0];
    expect(post.query.has("name")).toBe(false);
    expect(post.type).toBe("application/octet-stream");
    expect(post.body.length).toBe(7 + 12 + 16);
    expect(JSON.stringify(srv.rows)).not.toContain("photo.png");

    // Another device with the same key lists and reads it.
    const other = attachmentsOn(srv, () => keys);
    await other.load();
    const found = other.find("Photo.PNG")!;
    expect(found.content_type).toBe("image/png");
    expect([...(await other.bytes(found))]).toEqual([137, 80, 78, 71, 1, 2, 3]);
  });

  it("seals a new version of a sealed file under a new key, and another device opens both versions", async () => {
    const keys = sealedKeys();
    const { srv, attachments } = setUp(keys);
    attachments.add(png(), note().edit);
    await vi.waitFor(() => expect(attachments.uploads).toEqual([]));
    const first = attachments.find("photo.png")!;
    const firstKey = srv.rows[0]!.ciphertext;

    const { kept } = await attachments.replace(first, new File([new Uint8Array([9, 8, 7])], "x.png", { type: "image/png" }));
    expect(srv.rows[0]!.ciphertext).not.toBe(firstKey);
    expect(srv.bytes.get(first.id)!.length).toBe(3 + 12 + 16);

    const other = attachmentsOn(srv, () => keys);
    await other.load();
    const now = other.find("photo.png")!;
    expect([...(await other.bytes(now))]).toEqual([9, 8, 7]);
    const [earlier] = await other.versions(now);
    expect(earlier!.id).toBe(kept);
    expect(earlier!.content_type).toBe("image/png");
    expect([...(await other.versionBytes(now, earlier!))]).toEqual([137, 80, 78, 71, 1, 2, 3]);
  });

  it("tries an upload that found no server again after a sync, and leaves a refused one", async () => {
    const { srv, attachments } = setUp();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      srv.refuse("Files can be at most 25 MB", 413);
      attachments.add(png("large.png"), note().edit);
      await idle(attachments);
      srv.refuse(null);
      srv.unreachable(true);
      attachments.add(png(), note().edit);
      await idle(attachments);
      srv.unreachable(false);
      vi.advanceTimersByTime(60_000);
      attachments.retryUnsent();
      await vi.waitFor(() => expect(attachments.uploads.map((u) => u.name)).toEqual(["large.png"]));
      expect(srv.rows.map((r) => r.name)).toEqual(["photo.png"]);
    } finally { vi.useRealTimers(); }
  });

  it("sends files of one capture one after another, and skips one that is discarded while it waits", async () => {
    const { srv, attachments } = setUp();
    const { doc, edit } = note();
    const answer = srv.holdAnswers();
    const [, second] = ["a.png", "b.png", "c.png"].map((name) => attachments.add(png(name), edit, null, { inTurn: true }));
    await vi.waitFor(() => expect(attachments.uploads.map((u) => u.waiting)).toEqual([false, true, true]));
    attachments.discard(second.id);
    answer();
    await vi.waitFor(() => expect(attachments.uploads).toEqual([]));
    expect(srv.rows.map((r) => r.name)).toEqual(["a.png", "c.png"]);
    expect(doc.text).toBe("![[a.png]]![[c.png]]");
  });

  it("stores one file when an upload is stopped as it ends and then started again", async () => {
    const { srv, attachments } = setUp();
    const answer = srv.holdAnswers();
    const upload = attachments.add(png(), note().edit);
    await vi.waitFor(() => expect(srv.rows).toHaveLength(1));
    const first = upload.id;
    expect(attachments.stop([upload])).toEqual([upload]);
    expect(attachments.restart(upload)).toBe("![[photo.png]]");
    answer();
    await vi.waitFor(() => expect(attachments.uploads).toEqual([]));
    await vi.waitFor(() => expect(srv.rows).toHaveLength(1));
    expect(srv.rows[0].id).toBe(upload.id);
    expect(upload.id).not.toBe(first);
    expect(attachments.list()).toHaveLength(1);
  });

  it("sends nothing once the workspace is left while a file is being sealed", async () => {
    const keys = sealedKeys();
    let sealed!: () => void;
    const slow = new Promise<void>((done) => { sealed = done; });
    const seal = vi.fn(async (...args: Parameters<AttachmentKeys["seal"]>) => { await slow; return keys.seal(...args); });
    const { srv, attachments, held } = setUp({ ...keys, seal });
    const upload = attachments.add(png(), note().edit);
    await vi.waitFor(() => expect(seal).toHaveBeenCalled());
    held.generation++;
    held.account = "a-other";
    attachments.clear();
    sealed();
    await upload.sent;
    expect(srv.posts).toEqual([]);
    expect(attachments.list()).toEqual([]);
  });

  it("deletes a file from the server when it is discarded as its upload ends", async () => {
    const { srv, attachments } = setUp();
    const { doc, edit } = note();
    const answer = srv.holdAnswers();
    const upload = attachments.add(png(), edit);
    await vi.waitFor(() => expect(srv.rows).toHaveLength(1));
    attachments.discard(upload.id);
    answer();
    await vi.waitFor(() => expect(srv.rows).toEqual([]));
    await upload.sent;
    expect(attachments.find("photo.png")).toBeNull();
    expect(doc.text).toBe("");
  });

  it("deletes a file from the server when it is discarded after its answer was lost, also while it waits again", async () => {
    const { srv, attachments } = setUp();
    srv.loseAnswers(true);
    const [failed, waiting] = ["a.png", "b.png"].map((name) => attachments.add(png(name), note().edit, null, { inTurn: true }));
    await vi.waitFor(() => expect(attachments.uploads.every((u) => u.error != null)).toBe(true));
    expect(srv.rows).toHaveLength(2);
    const answer = srv.holdAnswers();
    attachments.add(png("c.png"), note().edit, null, { inTurn: true });
    attachments.retry(waiting.id);
    expect(waiting.waiting).toBe(true);
    attachments.discard(waiting.id);
    attachments.discard(failed.id);
    await vi.waitFor(() => expect(srv.rows.map((r) => r.name)).toEqual(["c.png"]));
    srv.loseAnswers(false);
    answer();
    // Undo sends it under another id, which the delete doesn't reach.
    attachments.restart(failed);
    await vi.waitFor(() => expect(srv.rows.map((r) => r.name)).toEqual(["c.png", "a.png"]));
  });

  it("keeps the file key the server stored when a sealed upload is tried again after a lost answer", async () => {
    const { srv, attachments } = setUp(sealedKeys());
    srv.loseAnswers(true);
    const upload = attachments.add(png(), note().edit);
    await idle(attachments);
    expect(attachments.uploads).toHaveLength(1);

    srv.loseAnswers(false);
    attachments.retry(upload.id);
    await vi.waitFor(() => expect(attachments.uploads).toEqual([]));
    expect([...(await attachments.bytes(attachments.find("photo.png")!))]).toEqual([137, 80, 78, 71, 1, 2, 3]);
  });

  it("moves a video's picture into its sealed copy", async () => {
    const { srv, attachments, held } = setUp();
    attachments.add(new File([new Uint8Array([1, 2, 3])], "clip.mp4", { type: "video/mp4" }), note().edit);
    await vi.waitFor(() => expect(attachments.uploads).toEqual([]));
    const preview = { seconds: 3, picture: "UElDVFVSRQ==" };
    srv.rows[0]!.preview = preview;

    held.keys = sealedKeys();
    await attachments.sealPlain();
    expect(srv.rows).toHaveLength(1);
    expect(srv.rows[0]!.sealed).toBe(true);
    expect(JSON.stringify(srv.rows)).not.toContain(preview.picture);
    const clip = attachments.find("clip.mp4")!;
    expect(clip.preview).toEqual(preview);
    expect([...(await attachments.bytes(clip))]).toEqual([1, 2, 3]);
  });

  it("uploads files added before encryption again sealed, under the same name, and deletes the plain ones", async () => {
    const { srv, attachments, held } = setUp();
    const { doc, edit } = note("Trip ");
    attachments.add(png(), edit);
    attachments.add(new File([new Uint8Array([1, 2])], "plan.pdf", { type: "application/pdf" }), note().edit);
    await vi.waitFor(() => expect(attachments.uploads).toEqual([]));
    const plainIds = srv.rows.map((r) => r.id);

    held.keys = sealedKeys();
    const progress: number[][] = [];
    await attachments.sealPlain((done, total) => progress.push([done, total]));
    expect(progress).toEqual([[1, 2], [2, 2]]);
    // Each sealed copy names the plain one it replaces, which the quota leaves out.
    expect(srv.posts.filter((p) => p.query.has("ciphertext")).map((p) => p.query.get("replaces"))).toEqual(plainIds);
    expect(srv.rows.every((r) => r.sealed && r.name == null && !plainIds.includes(r.id))).toBe(true);
    expect(JSON.stringify(srv.rows)).not.toContain("photo.png");
    expect(attachments.plainLeft).toBe(0);
    // The note's link still names the file, which now opens sealed.
    expect(doc.text).toBe("Trip ![[photo.png]]");
    const photo = attachments.find("photo.png")!;
    expect(photo.sealed).toBe(true);
    expect(photo.content_type).toBe("image/png");
    expect([...(await attachments.bytes(photo))]).toEqual([137, 80, 78, 71, 1, 2, 3]);
  });

  it("leaves a plain file in place until its sealed copy is on the server, and finishes on the next run", async () => {
    const { srv, attachments, held } = setUp();
    attachments.add(png(), note().edit);
    await vi.waitFor(() => expect(attachments.uploads).toEqual([]));
    const [plain] = srv.rows;
    held.keys = sealedKeys();

    srv.refuse("Storage is full");
    await attachments.sealPlain();
    expect(srv.rows).toEqual([plain]);
    expect(attachments.plainLeft).toBe(1);

    // The sealed copy goes up, but its answer is lost.
    srv.refuse(null);
    srv.loseAnswers(true);
    await attachments.sealPlain();
    expect(srv.rows.map((r) => r.sealed)).toEqual([false, true]);

    srv.loseAnswers(false);
    const posts = srv.posts.length;
    await attachments.sealPlain();
    expect(srv.posts.length).toBe(posts);
    expect(srv.rows.map((r) => r.sealed)).toEqual([true]);
    expect([...(await attachments.bytes(attachments.find("photo.png")!))]).toEqual([137, 80, 78, 71, 1, 2, 3]);
  });

  it("stops encrypting plain files when the workspace changes part way, deleting none and sealing none with the other workspace's key", async () => {
    const { srv, attachments, held } = setUp();
    attachments.add(png(), note().edit);
    attachments.add(new File([new Uint8Array([1, 2])], "plan.pdf", { type: "application/pdf" }), note().edit);
    await vi.waitFor(() => expect(attachments.uploads).toEqual([]));
    held.keys = sealedKeys();
    // The person moves to another workspace while the first file is read.
    srv.reading(() => { held.keys = sealedKeys(); held.account = "acc-2"; held.generation++; });
    await attachments.sealPlain();
    expect(srv.rows.map((r) => r.sealed)).toEqual([false, false]);
    expect(srv.posts.filter((p) => p.query.has("ciphertext"))).toEqual([]);
  });

  it("deletes a sealed copy whose details do not open, does not try that file again, and counts it as not encrypted", async () => {
    const { srv, attachments, held } = setUp();
    attachments.add(png(), note().edit);
    await vi.waitFor(() => expect(attachments.uploads).toEqual([]));
    held.keys = { ...sealedKeys(), open: async (rows) => rows.map(() => null) };
    await attachments.sealPlain();
    await attachments.sealPlain();
    expect(srv.posts.filter((p) => p.query.has("ciphertext"))).toHaveLength(1);
    expect(srv.rows.map((r) => r.sealed)).toEqual([false]);
    expect(attachments.notOpened).toBe(1);
    // Another workspace starts with no such file.
    attachments.clear();
    expect(attachments.notOpened).toBe(0);
  });

  it("counts a second plain file with the name of one sealed in the same run as not encrypted", async () => {
    const { srv, attachments, held } = setUp();
    attachments.add(png(), note().edit);
    await vi.waitFor(() => expect(attachments.uploads).toEqual([]));
    srv.rows.push({ ...srv.rows[0], id: "plain-2", sha256: "different bytes" });
    held.keys = sealedKeys();
    await attachments.sealPlain();
    expect(srv.rows.map((r) => [r.id === "plain-2", r.sealed])).toEqual([[true, false], [false, true]]);
    expect(attachments.nameTaken).toBe(1);
  });

  it("leaves a plain file whose name a different sealed file has, and counts it as not encrypted", async () => {
    const { srv, attachments, held } = setUp();
    attachments.add(png(), note().edit);
    await vi.waitFor(() => expect(attachments.uploads).toEqual([]));
    const keys = sealedKeys();
    held.keys = keys;
    const other = await keys.seal("s1", { name: "photo.png", content_type: "image/png", key: "k", sha256: "other" });
    srv.rows.push({ id: "s1", name: null, content_type: "application/octet-stream", size: 1, sha256: "x", sealed: true, ...other, created_at: "" });
    await attachments.sealPlain();
    expect(srv.rows.map((r) => r.sealed)).toEqual([false, true]);
    expect([attachments.plainLeft, attachments.nameTaken]).toEqual([1, 1]);
  });

  it("cleans a sealed name another device wrote, so it cannot point outside the workspace folder", async () => {
    const keys = sealedKeys();
    const { srv, attachments } = setUp(keys);
    const sealed = await keys.seal("a1", { name: "../../.ssh/x.png", content_type: "image/png", key: "k" });
    srv.rows.push({ id: "a1", name: null, content_type: "application/octet-stream", size: 1, sha256: "x", sealed: true, ...sealed, created_at: "" });
    await attachments.load();
    expect(attachments.list().map((a) => a.name)).toEqual(["-..-.ssh-x.png"]);
  });

  it("follows the change feed", async () => {
    const { attachments } = setUp();
    await attachments.apply({ id: 1, type: "Attachment", record_id: "a1", action: "created", record: { id: "a1", name: "map.jpg", content_type: "image/jpeg", size: 3, sha256: "x", sealed: false, created_at: "" } });
    expect(attachments.find("folder/map.jpg")?.id).toBe("a1");
    await attachments.apply({ id: 2, type: "Attachment", record_id: "a1", action: "deleted", record: null });
    expect(attachments.find("map.jpg")).toBeNull();
  });
});

describe("rich editor", () => {
  it.each([["plain", plainKeys], ["encrypted", sealedKeys()]])("shows a pasted image once its upload ends, without reopening the note (%s)", async (_, keys) => {
    const { attachments } = setUp(keys);
    const host = document.createElement("div");
    document.body.append(host);
    const view = createView(host, createState(fromMarkdown("Trip").doc, { placeholder: "" }), {
      placeholder: "", renderRaw: () => "", onChange: () => {}, onSelection: () => {}, onLinkKey: () => {}, onOpen: () => {},
      imageUrl: (name) => attachments.url(name)
    });
    // As the rich editor puts a pasted file's link in.
    attachments.add(png(), {
      insert: (markdown) => view.dispatch(view.state.tr.replaceSelectionWith(schema.nodes.wikilink.create({ raw: markdown }), false)),
      replace: () => {}
    });
    await vi.waitFor(() => expect(view.dom.querySelector("img.attachment-image")?.getAttribute("src")).toMatch(/^blob:test\//));
    view.destroy();
  });
});

describe("files kept on the device until they are uploaded", () => {
  const device = memoryIdb();
  const PLACE = `https://notes.test|${ACCOUNT}|u1`;
  const stored = () => device.stored("aquamarine_uploads");
  beforeEach(() => { vi.stubGlobal("indexedDB", device.indexedDB); });
  afterEach(() => {
    delete (navigator as { locks?: unknown }).locks;
    device.empty();
    vi.unstubAllGlobals();
  });
  // An upload that can't reach the server, once the device has its file.
  async function offline(keys: AttachmentKeys = plainKeys) {
    const app = setUp(keys, { place: PLACE });
    app.srv.unreachable(true);
    const upload = app.attachments.add(png(), note().edit, "n1");
    await idle(app.attachments);
    await vi.waitFor(() => expect(upload.kept).toBe(true));
    return { ...app, upload };
  }

  it.each([["plain", () => plainKeys], ["sealed", sealedKeys]] as const)("sends a %s file from a new session under the same id and name", async (kind, made) => {
    const keys = made();
    const { srv, upload } = await offline(keys);
    if (kind === "sealed") {
      expect(stored()).not.toContain("photo.png");
      expect(stored()).not.toContain("image/png");
      // The first bytes of the file as added.
      expect(stored()).not.toContain('"0":137,"1":80,"2":78');
    }
    srv.unreachable(false);
    const later = setUp(keys, { srv, place: PLACE }).attachments;
    await later.resume();
    expect(later.uploads.map((u) => [u.id, u.name, u.page, u.size])).toEqual([[upload.id, "photo.png", "n1", 7]]);
    await vi.waitFor(() => expect(later.uploads).toEqual([]));
    expect(srv.rows.map((r) => r.id)).toEqual([upload.id]);
    const file = later.find("photo.png")!;
    expect(file.content_type).toBe("image/png");
    expect([...(await later.bytes(file))]).toEqual([137, 80, 78, 71, 1, 2, 3]);
    await vi.waitFor(() => expect(stored()).toBe("[[]]"));
  });

  it.each([
    ["plain", "loaded", () => plainKeys], ["plain", "not loaded", () => plainKeys],
    ["sealed", "loaded", sealedKeys], ["sealed", "not loaded", sealedKeys]
  ] as const)("adds a %s file once when the app closed before the server's answer, its list %s", async (_, list, made) => {
    const keys = made();
    const { srv, attachments } = setUp(keys, { place: PLACE });
    srv.loseAnswers(true);
    const upload = attachments.add(png(), note().edit, "n1");
    await idle(attachments);
    await vi.waitFor(() => expect(upload.kept).toBe(true));
    expect(srv.rows).toHaveLength(1);
    srv.loseAnswers(false);
    const later = setUp(keys, { srv, place: PLACE }).attachments;
    if (list === "loaded") await later.load();
    await later.resume();
    await vi.waitFor(() => expect(stored()).toBe("[[]]"));
    expect(later.uploads).toEqual([]);
    expect(srv.rows.map((r) => r.id)).toEqual([upload.id]);
    expect([...(await later.bytes(later.find("photo.png")!))]).toEqual([137, 80, 78, 71, 1, 2, 3]);
  });

  it.each(["the same", "a later"])("seals a waiting file in %s session once notes are encrypted", async (session) => {
    const { srv, attachments, held } = await offline();
    expect(stored()).toContain("photo.png");
    const keys = sealedKeys();
    held.keys = keys;
    const now = session === "the same" ? attachments : setUp(keys, { srv, place: PLACE }).attachments;
    await now.resume();
    await vi.waitFor(() => expect(stored()).toContain("ciphertext"));
    expect(stored()).not.toContain("photo.png");
    srv.unreachable(false);
    const next = setUp(keys, { srv, place: PLACE }).attachments;
    await next.resume();
    await vi.waitFor(() => expect(next.find("photo.png")).toBeTruthy());
    expect([...(await next.bytes(next.find("photo.png")!))]).toEqual([137, 80, 78, 71, 1, 2, 3]);
  });

  it("deletes a file from the device once the server says it is too large", async () => {
    const { srv, attachments, upload } = await offline();
    srv.unreachable(false);
    srv.refuse("Files can be at most 25 MB", 413);
    attachments.retry(upload.id);
    await vi.waitFor(() => expect(upload.refused).toBe(true));
    await vi.waitFor(() => expect(stored()).toBe("[[]]"));
    await attachments.resume();
    await upload.saving;
    expect(stored()).toBe("[[]]");
  });

  it("never writes a file in plain text when it can't be sealed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const keys = { ...sealedKeys(), encrypted: async () => { throw new Error("the keys didn't load"); } };
    const { srv, attachments } = setUp(keys, { place: PLACE });
    srv.unreachable(true);
    const upload = attachments.add(png(), note().edit);
    await vi.waitFor(() => expect(upload.kept).toBe(false));
    // No database, or one with no rows.
    expect(["[]", "[[]]"]).toContain(stored());
    vi.restoreAllMocks();
  });

  it("gives up on one from an earlier session with Discard, and Undo sends it again", async () => {
    const { srv } = await offline();
    const later = setUp(plainKeys, { srv, place: PLACE }).attachments;
    await later.resume();
    await idle(later);
    const [upload] = later.uploads;
    later.stop([upload]);
    await vi.waitFor(() => expect(stored()).toBe("[[]]"));
    srv.unreachable(false);
    expect(later.restart(upload)).toBe("![[photo.png]]");
    await vi.waitFor(() => expect(srv.rows.map((r) => r.id)).toEqual([upload.id]));
    expect([...srv.bytes.get(upload.id)!]).toEqual([137, 80, 78, 71, 1, 2, 3]);
  });

  it("leaves a file that another window is sending to that window", async () => {
    const held = new Set<string>();
    const locks = {
      async request(name: string, _: unknown, run: (lock: object | null) => Promise<void>) {
        if (held.has(name)) return run(null);
        held.add(name);
        await run({}).finally(() => held.delete(name));
      }
    };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    const { srv, attachments } = await offline();
    srv.unreachable(false);
    const window = () => setUp(plainKeys, { srv, place: PLACE }).attachments;
    const other = window();
    await other.resume();
    expect(other.uploads).toEqual([]);
    // The first window closes.
    attachments.clear();
    await vi.waitFor(() => expect(held.size).toBe(0));
    const next = window();
    await next.resume();
    await vi.waitFor(() => expect(srv.rows).toHaveLength(1));
  });
});

describe("rich editor, opened before the file list", () => {
  it("shows an embedded image once the workspace's files have loaded", async () => {
    const { srv, attachments } = setUp();
    await attachments.add(png(), note().edit).sent;
    const later = attachmentsOn(srv, () => plainKeys);
    const host = document.createElement("div");
    document.body.append(host);
    const view = createView(host, createState(fromMarkdown("![[photo.png]]").doc, { placeholder: "" }), {
      placeholder: "", renderRaw: () => "", onChange: () => {}, onSelection: () => {}, onLinkKey: () => {}, onOpen: () => {},
      imageUrl: (name) => later.url(name), watchFiles: (fn) => later.watch(fn)
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(view.dom.querySelector("img.attachment-image")).toBeNull();

    await later.load();
    await vi.waitFor(() => expect(view.dom.querySelector("img.attachment-image")?.getAttribute("src")).toMatch(/^blob:test\//));
    view.destroy();
  });
});

describe("pasting", () => {
  const clip = (files: File[], text: string) => ({ files: files as unknown as FileList, getData: (type: string) => (type === "text/plain" ? text : "") });
  const pdf = new File(["x"], "report.pdf", { type: "application/pdf" });
  it.each([
    ["a screenshot", [png("image.png")], "", ["image.png"]],
    ["a picture copied from a web page, with its address", [png("image.png")], "https://example.com/photo.jpg", ["image.png"]],
    ["a file copied in a file manager, with its path", [pdf], "/home/kim/Documents/report.pdf", ["report.pdf"]],
    ["files copied in a file manager, as URIs", [pdf, png()], "file:///home/kim/report.pdf\r\nfile:///home/kim/photo.png", ["report.pdf", "photo.png"]],
    ["cells from a spreadsheet, with a picture of them", [png("image.png")], "Name\tCount\nBeans\t3", []],
    ["a paragraph from a word processor, with a picture of it", [png("image.png")], "Meeting notes for Monday", []],
    ["only text", [], "hello", []]
  ])("%s", (_, files, text, expected) => {
    expect(pastedFiles(clip(files, text)).map((f) => f.name)).toEqual(expected);
  });
});

describe("source editor", () => {
  it("hands pasted files to the note and keeps them out of the text", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const files: File[][] = [];
    const view = createSource(host, "Notes", { placeholder: "", onChange: () => {}, onFiles: (f) => files.push(f) });
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files: [png()], getData: () => "" } });
    view.contentDOM.dispatchEvent(event);
    expect(files.map((f) => f.map((x) => x.name))).toEqual([["photo.png"]]);
    expect(event.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe("Notes");

    const text = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(text, "clipboardData", { value: { files: [], getData: () => "hello" } });
    view.contentDOM.dispatchEvent(text);
    expect(files).toHaveLength(1);
    view.destroy();
  });
});
