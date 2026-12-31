import { execFileSync } from "node:child_process";
export const SERVER = "http://127.0.0.1:3971";
export const PROVIDER = "http://127.0.0.1:3972";
export const DB = "postgres://aquamarine:aquamarine@127.0.0.1:5432/aquamarine_measure";
export const psql = (sql) => execFileSync("psql", [DB, "-v", "ON_ERROR_STOP=1", "-qtA"], { input: sql, encoding: "utf8", maxBuffer: 1 << 28 }).trim();
export const headers = (s) => ({ Authorization: `Bearer ${s.token}`, "X-Aquamarine-Account": s.account, "Content-Type": "application/json", Accept: "application/json" });
export async function api(s, method, path, body) {
  const res = await fetch(`${SERVER}/api/v1${path}`, { method, headers: headers(s), body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}
