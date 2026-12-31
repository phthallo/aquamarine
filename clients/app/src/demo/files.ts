// Pictures put in the demo's notes: each one's bytes under a key of its own in
// the demo's storage, so a change to a note doesn't write them again.
import type { StoredAttachment } from "../types";

export const MAX_BYTES = 5_000_000;
export const NOT_KEPT = "The demo keeps only pictures up to 5 MB.";
const key = (id: string) => `demo_file:${id}`;

// Answers the attachment routes, or null for one the demo doesn't have.
export async function answerFiles(storage: Storage, files: StoredAttachment[], method: string, id: string | undefined, q: URLSearchParams, init: RequestInit): Promise<{ status: number; body: BodyInit | null; type?: string; files?: StoredAttachment[] } | null> {
  const row = files.find((f) => f.id === id);
  if (method === "GET" && !id) return { status: 200, body: JSON.stringify({ attachments: files }) };
  if (method === "GET") {
    const kept = row && storage.getItem(key(row.id));
    return kept ? { status: 200, body: Uint8Array.from(atob(kept), (c) => c.charCodeAt(0)), type: row.content_type } : null;
  }
  if (method === "DELETE") {
    storage.removeItem(key(id!));
    return { status: 204, body: null, files: files.filter((f) => f !== row) };
  }
  if (method !== "POST" || id) return null;
  const type = new Headers(init.headers).get("Content-Type") ?? "";
  const bytes = new Uint8Array(await new Response(init.body).arrayBuffer());
  if (!type.startsWith("image/") || bytes.length > MAX_BYTES) return { status: 413, body: JSON.stringify({ error: NOT_KEPT }) };
  let text = "";
  for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const made: StoredAttachment = { id: q.get("id")!, name: q.get("name"), content_type: type, size: bytes.length, sha256, sealed: false, created_at: new Date().toISOString() };
  storage.setItem(key(made.id), btoa(text));
  return { status: 201, body: JSON.stringify(made), files: [...files.filter((f) => f.id !== made.id), made] };
}
