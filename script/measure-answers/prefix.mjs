// Measuring only: which part of a request the one before it already held.
//   node prefix.mjs <sessions.json>   (server and provider up)
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { PROVIDER, api, psql } from "./common.mjs";
const sessions = JSON.parse(readFileSync(process.argv[2], "utf8"));
const plain = (v) => JSON.stringify(v, (k, x) => (k === "cache_control" ? undefined : k === "content" && typeof x === "string" ? [{ text: x, type: "text" }] : x));
for (const [name, s] of Object.entries(sessions)) {
  const made = [];
  const ask = async (prompt, conversation) => {
    const run = await api(s, "POST", "/ai/runs", { prompt, context: { screen: "today", timezone: "UTC" }, ...(conversation && { conversation_id: conversation }) });
    for (let i = 0; i < 100 && (await api(s, "GET", `/ai/runs/${run.id}`)).status === "running"; i++) await sleep(100);
    made.push(run.id);
    const body = JSON.parse((await (await fetch(`${PROVIDER}/last`)).json()).body);
    return { id: run.conversation_id, tools: plain(body.tools), system: plain(body.system), messages: body.messages.map(plain) };
  };
  const a = await ask("Give me three ideas for a walk.", s.conversation), b = await ask("And in the rain?", a.id), c = await ask("Another chat.");
  const same = a.messages.findIndex((m, i) => m !== b.messages[i]);
  const size = (r) => Buffer.byteLength(r.tools + r.system + r.messages.join());
  const kept = a.tools === b.tools && a.system === b.system && same < 0 ? size(a) : null;
  const fixed = Buffer.byteLength(c.tools + c.system);
  console.log(name, { nextMessage: kept && `${kept} of ${size(b)} = ${((100 * kept) / size(b)).toFixed(1)}%`, firstDifference: same, otherChatSameToolsAndSystem: a.tools === c.tools && a.system === c.system, toolsAndSystem: `${fixed} of ${size(a)} = ${((100 * fixed) / size(a)).toFixed(1)}%` });
  for (const id of made.reverse()) psql(`DELETE FROM ai_runs WHERE id = '${id}';`);
}
