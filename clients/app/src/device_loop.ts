// The agent loop of a workflow run that this device drives: it calls the
// member's AI provider itself, and sends each tool call to the server's
// run-bound endpoint, which applies the same tools and limits as a server
// run. Ported from `aquamarine-core/src/agent.rs` (`request_body`,
// `cache_through_openrouter`, `anthropic_turn`, `openai_turn`, `tool_result_messages`,
// `drop_thinking`), which the server and the runner use and this must keep
// matching.
import { ApiError, type Api } from "./api";
import type { Store } from "./store";
import { nowLine } from "./device_time";
import { inTauri } from "./platform";
import { webLocks } from "./store/shared";
import type { AiContext, DeviceFailure, DeviceLoopOffer, DeviceTool, DeviceToolCall, DeviceToolResult, FailureCause, ProviderKey, WorkflowStep } from "./types";
import { wasmReady } from "./wasm";
import { wasmRuns } from "./wasm_runs";
import { provider_error, reader_body, reader_failed, reader_notes, steps_ai_text, steps_fill, steps_reply, steps_shorten, steps_stopped } from "./wasm/aquamarine_wasm.js";
// Loaded with this module rather than on its own: alone, the build's chunk
// merging puts it in a chunk loaded at startup.
export { draftingApi } from "./drafts";

// The first message of a run this device drives: the server's when it sends
// one, else the prompt and the selection with the time, as the server's
// loop starts.
export function openingOf(offer: DeviceLoopOffer, context: AiContext, timeZone: string | undefined) {
  if (offer.opening) return offer.opening;
  const selection = typeof context.selection === "string" ? context.selection.trim() : "";
  return [offer.instructions, selection && `Selected text:\n${selection}`].filter(Boolean).join("\n\n") + nowLine(timeZone);
}

// `agent::MAX_STEPS`: the server refuses tool calls after this many requests.
const MAX_STEPS = 10;
// Tool calls the server takes in one request.
const CALLS_PER_REQUEST = 20;
const MAX_TOKENS = 16_000;
const ERROR_CHARS = 500;
// Under the 15 minutes after which the server fails an idle run.
const PROVIDER_TIMEOUT_MS = 5 * 60_000;
const RETRY_MS = 500;

type Kind = ProviderKey["kind"];
export type Message = Record<string, unknown>;
export interface Turn { text: string; calls: DeviceToolCall[]; message: Message; truncated: boolean }
type Answer = (calls: DeviceToolCall[]) => Promise<DeviceToolResult[]>;
interface Result { id: unknown; content: unknown; error: boolean }

// An error to finish the run with. Its message never holds note text or
// the key. The cause `unreachable`: the request failed before any response,
// as a refused cross-origin request or a lost network does. `thinking`: the
// provider refused the thinking blocks it was sent back.
export class ProviderError extends Error {
  failure: DeviceFailure;
  constructor(message: string, failure: DeviceFailure = {}) {
    super(message);
    this.failure = failure;
  }
}

// What a run has used so far: its provider's base URL, and the last tool it
// called, in its present step if it has steps.
// `blind`: its model takes no pictures.
interface Used { endpoint: string; tool?: string | undefined; blind?: boolean }

const blank = (text: unknown) => typeof text !== "string" || !text.trim();
const asText = (value: unknown) => (typeof value === "string" ? value : value == null ? "" : JSON.stringify(value));

// The last message's last block carries a cache mark, as on the server.
function marked(transcript: Message[], mark: object): Message[] {
  const messages = transcript.slice();
  const last = messages.at(-1);
  if (!last) return messages;
  if (typeof last.content === "string") messages[messages.length - 1] = { ...last, content: [{ type: "text", text: last.content, cache_control: mark }] };
  else if (Array.isArray(last.content) && last.content.length) {
    const blocks = last.content.slice();
    blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control: mark };
    messages[messages.length - 1] = { ...last, content: blocks };
  }
  return messages;
}

function requestBody(kind: Kind, model: string, system: string, transcript: Message[], tools: DeviceTool[]) {
  const cached = { type: "ephemeral" };
  if (kind === "anthropic") {
    const body: Message = { model, max_tokens: MAX_TOKENS, system: [{ type: "text", text: system, cache_control: cached }], messages: marked(transcript, cached) };
    if (tools.length) body.tools = tools.map((t, i) => (i === tools.length - 1 ? { ...t, cache_control: cached } : t));
    return body;
  }
  const body: Message = { model, max_tokens: MAX_TOKENS, messages: [{ role: "system", content: system }, ...transcript] };
  if (tools.length) body.tools = tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  return body;
}

const MARKED_QWEN = ["qwen3-max", "qwen-plus", "qwen3.6-plus", "qwen3-coder-plus", "qwen3-coder-flash"];

function cacheThroughOpenrouter(body: Message, session: string): Message {
  const [maker, name = ""] = String(body.model).replace(/^~/, "").split(/\/(.*)/s);
  const messages = body.messages as Message[];
  if (maker !== "anthropic" && !(maker === "qwen" && MARKED_QWEN.includes(name.split(":")[0]!))) return { ...body, session_id: session };
  return {
    ...body, session_id: session,
    messages: messages.map((m, i) => ((i === 0 || i === messages.length - 1) && !blank(m.content) ? { ...m, content: [{ type: "text", text: m.content, cache_control: { type: "ephemeral" } }] } : m))
  };
}

function anthropicTurn(message: Message): Turn {
  const stop = message.stop_reason;
  if (stop === "refusal") throw new ProviderError("The model declined to do that.");
  const content = (Array.isArray(message.content) ? message.content : []).map((block) =>
    block && typeof block === "object" && !Array.isArray(block) ? Object.fromEntries(Object.entries(block).filter(([, v]) => v != null)) : block
  ) as Message[];
  const calls = content.filter((b) => b.type === "tool_use").map((b) => ({ id: asText(b.id), name: asText(b.name), arguments: b.input ?? {} }));
  const text = content.filter((b) => b.type === "text").map((b) => asText(b.text)).join("\n");
  return { text, calls, message: { role: "assistant", content }, truncated: stop === "max_tokens" };
}

// Arguments that are not JSON go to the server as `_unparsed`, which tells the model.
function openaiArguments(args: unknown) {
  if (typeof args !== "string") return args ?? {};
  try {
    return JSON.parse(blank(args) ? "{}" : args);
  } catch {
    return { _unparsed: args };
  }
}

const isThinking = (block: Message | null) => block?.type === "thinking" || block?.type === "redacted_thinking";

// The transcript without its thinking blocks, and without a message that
// held nothing else. Null when it has no thinking.
function withoutThinking(transcript: Message[]): Message[] | null {
  const holds = (m: Message) => Array.isArray(m.content) && m.content.some(isThinking);
  if (!transcript.some(holds)) return null;
  return transcript.flatMap((message) => {
    if (!holds(message)) return [message];
    const content = (message.content as Message[]).filter((b) => !isThinking(b));
    return content.length ? [{ ...message, content }] : [];
  });
}

function openaiTurn(name: string, answer: Message): Turn {
  const choice = Array.isArray(answer.choices) ? answer.choices[0] : null;
  if (!choice) throw new ProviderError(`${name} sent an empty answer.`);
  const message = (choice.message && typeof choice.message === "object" ? choice.message : {}) as Message;
  const calls = (Array.isArray(message.tool_calls) ? message.tool_calls : []).map((call: Message) => {
    const fn = (call.function ?? {}) as Message;
    return { id: asText(call.id), name: asText(fn.name), arguments: openaiArguments(fn.arguments) };
  });
  const kept: Message = { role: "assistant" };
  for (const key of ["content", "tool_calls"]) if (key in message) kept[key] = message[key];
  return { text: asText(message.content), calls, message: kept, truncated: choice.finish_reason === "length" };
}

export function toolResultMessages(kind: Kind, results: Result[]): Message[] {
  if (kind === "anthropic") {
    return [{ role: "user", content: results.map((r) => ({ type: "tool_result", tool_use_id: r.id, content: r.content, is_error: r.error })) }];
  }
  return results.map((r) => ({ role: "tool", tool_call_id: r.id, content: r.error ? `Error: ${asText(r.content)}` : r.content }));
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

type ProviderFetch = (url: string, init: RequestInit & { headers: Record<string, string> }) => Promise<Response>;

// A redirect is refused, as on the server, so the key goes to no other host;
// with no redirects followed the desktop answers a redirect as an error status.
// On the desktop the app sends the request instead of the webview, so an
// endpoint that sends no CORS headers, such as a local server, answers too.
// An empty Origin makes the plugin send none: Ollama refuses the Windows
// webview's origin, http://tauri.localhost, by default.
async function providerFetch(api: Api): Promise<ProviderFetch> {
  if (!inTauri()) return (url, init) => api.fetch(url, { ...init, redirect: "error" });
  const { fetch } = await import("@tauri-apps/plugin-http");
  return (url, init) => fetch(url, { ...init, headers: { ...init.headers, Origin: "" }, maxRedirections: 0 });
}

// The error for an answer with an error status. Neither it nor the log gets
// text of the answer, which can quote the prompt.
async function refused(name: string, key: ProviderKey, response: Response, pictures: boolean) {
  const text = await response.text().catch(() => "");
  if (pictures && (await wasmRuns()).pictures_refused(response.status, text)) return new ProviderError(`${key.model} can't see pictures.`, { cause: "pictures" });
  await wasmReady;
  const id = response.headers.get("request-id") ?? response.headers.get("x-request-id") ?? undefined;
  const error: { message: string; cause: FailureCause; kind: string; request_id: string } = JSON.parse(provider_error(name, key.model, key.kind === "anthropic", response.status, text, id));
  console.warn("The AI provider answered with an error", { status: response.status, kind: error.kind, request_id: error.request_id });
  return new ProviderError(error.message, { cause: error.cause, status: response.status, kind: error.kind, request_id: error.request_id });
}

// One request, retried once on a failed connection, 408, 409, 429 or 5xx.
// `pictures`: it holds some.
async function providerTurn(fetchFn: ProviderFetch, key: ProviderKey, body: Message, pictures = false): Promise<Turn> {
  const base = key.base_url.replace(/\/+$/, "");
  let name: string;
  try {
    name = new URL(base).host;
  } catch {
    throw new ProviderError("The AI provider's base URL is not valid.");
  }
  const anthropic = key.kind === "anthropic";
  const url = anthropic ? `${base}/v1/messages` : `${base}/chat/completions`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (anthropic) Object.assign(headers, { "anthropic-version": "2026-10-21", "anthropic-dangerous-direct-browser-access": "true" });
  if (!blank(key.api_key)) headers.Authorization = `Bearer ${key.api_key}`;
  let response: Response | null = null;
  for (let attempt = 0; ; attempt++) {
    // The desktop's fetch rejects a timed-out request with its own error.
    const signal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS);
    try {
      response = await fetchFn(url, { method: "POST", headers, body: JSON.stringify(body), signal });
    } catch {
      response = null;
    }
    const timedOut = !response && signal.aborted;
    const retry = !response || [408, 409, 429].includes(response.status) || response.status >= 500;
    if (retry && attempt === 0 && !timedOut) {
      await sleep(RETRY_MS);
      continue;
    }
    if (!response) throw new ProviderError(timedOut ? `${name} took too long to answer.` : `Could not reach ${name}.`, timedOut ? {} : { cause: "unreachable" });
    break;
  }
  if (!response.ok) throw await refused(name, key, response, pictures);
  let answer: Message;
  try {
    answer = await response.json();
  } catch {
    throw new ProviderError(`${name} sent an answer that could not be read.`);
  }
  return anthropic ? anthropicTurn(answer) : openaiTurn(name, answer);
}

// Text for a failed run: only messages written for that purpose.
const said = (e: unknown) => (e instanceof ProviderError || e instanceof ApiError ? e.message : "The run stopped on this device.");
// A short text needs no WebAssembly, which may be what failed to load.
export const errorText = (e: unknown) => { const text = said(e); return text.length > ERROR_CHARS ? steps_shorten(text, ERROR_CHARS) : text; };

const ended = (e: unknown) => e instanceof ApiError && e.status === 409;

// The runs this device drives, by id, so Stop can end the one asked for
// without waiting for its provider request to answer.
const driving = new Map<string, AbortController>();

// Ends a run this device drives, after the server has stopped it: the
// request in flight is abandoned and nothing more is sent.
export function stopDeviceRun(runId: string) {
  driving.get(runId)?.abort();
}

function stoppable(fetchFn: ProviderFetch, stop: AbortSignal): ProviderFetch {
  return (url, init) => fetchFn(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, stop]) : stop });
}

// `agent::read_into_notes`: outside text the server sent goes to a reader
// request with no tools, whose notes take the result's place. A provider
// failure leaves the note that says so.
async function readIntoNotes(fetchFn: ProviderFetch, key: ProviderKey, result: DeviceToolResult): Promise<DeviceToolResult> {
  const quarantine = result.quarantine;
  if (!quarantine) return result;
  await wasmReady;
  const source = asText(quarantine.source);
  const body = JSON.parse(reader_body(key.kind, key.model, source, asText(quarantine.text), quarantine.asked));
  let answer = "";
  try {
    answer = (await providerTurn(fetchFn, key, body)).text;
  } catch (e) {
    if (!(e instanceof ProviderError)) throw e;
  }
  const notes = reader_notes(answer, source);
  return { id: result.id, content: notes ?? reader_failed(), is_error: notes == null };
}

// `pictures::read_into_notes`: the message's pictures, opened here, go to a
// reader request with no tools, whose notes take the result's place.
async function readPictures(store: Store | undefined, fetchFn: ProviderFetch, key: ProviderKey, result: DeviceToolResult, used: Used): Promise<DeviceToolResult> {
  if (!result.pictures || !store) return result;
  const { openPictures } = await import("./pictures");
  const opened = JSON.stringify(await openPictures(store, result.pictures.ids));
  const rules = await wasmRuns();
  const body = rules.pictures_body(key.kind, key.model, asText(result.pictures.question), result.pictures.own, opened);
  let answer: string | undefined;
  try {
    if (body) answer = (await providerTurn(fetchFn, key, JSON.parse(body), true)).text;
    used.blind ||= !!answer && rules.pictures_unseen(answer);
  } catch (e) {
    if (!(e instanceof ProviderError)) throw e;
    used.blind ||= e.failure.cause === "pictures";
  }
  return { id: result.id, content: rules.pictures_told(answer, used.blind ? key.model : undefined, opened), is_error: false };
}

const runLock = (runId: string) => `aquamarine:run:${runId}`;

// Ends a run that the page before a reload drove, which stopped with that
// page. Nothing when another tab drives it. Answers false when the server
// could not be asked.
export async function endLeftRun(api: Api, runId: string): Promise<boolean> {
  const end = () => api.finishDeviceRun(runId, { reply: null, failed: true, error: "The answer stopped because the app was reloaded." })
    .then(() => true, (e) => e instanceof ApiError && e.status >= 400 && e.status < 500);
  const locks = webLocks();
  if (!locks) return end();
  return (await locks.request(runLock(runId), { ifAvailable: true }, async (lock) => !lock || end())) as boolean;
}

// The loop of a started run, to its end, under a lock that tells other tabs
// this one drives it.
export function driveDeviceRun(...run: Parameters<typeof drive>): ReturnType<typeof drive> {
  const locks = webLocks();
  return locks ? (locks.request(runLock(run[1].run_id), {}, () => drive(...run)) as ReturnType<typeof drive>) : drive(...run);
}

// `userText` is the first user message, or for a run of steps what makes it
// from an AI step's text. `answer` answers the tool calls of a run whose text
// the server may not see: the calls and the reply then stay on this device.
// `unreachable`: the provider's base URL, when no request to it got a
// response. `store` opens the pictures of a run's message.
async function drive(api: Api, offer: DeviceLoopOffer, userText: string | ((instructions: string) => string), answer?: Answer, store?: Store): Promise<{ unreachable: string | null }> {
  const used: Used = { endpoint: "" };
  let unreachable: string | null = null;
  let end: { reply: string | null; failed: boolean; error: string | null; failure?: DeviceFailure; pictures_unseen?: boolean };
  const stop = new AbortController();
  driving.set(offer.run_id, stop);
  const textFor = typeof userText === "string" ? () => userText : userText;
  try {
    end = offer.steps?.length
      ? await walk(api, offer, offer.steps, textFor, used, stop.signal)
      : await loop(api, offer, textFor(offer.instructions), used, stop.signal, { left: MAX_STEPS }, answer, store);
    if (used.blind) end.pictures_unseen = true;
    if (answer) end.reply = null;
  } catch (e) {
    // Stopped by the member, or failed by the server.
    if (ended(e) || stop.signal.aborted) return { unreachable };
    const failure = e instanceof ProviderError ? e.failure : {};
    end = { reply: null, failed: true, error: errorText(e), failure: { ...failure, ...(used.tool && !answer && { tool: used.tool }) } };
    if (failure.cause === "unreachable") unreachable = used.endpoint;
  } finally {
    driving.delete(offer.run_id);
  }
  // A stop that came as the last answer arrived: the server has ended it.
  if (stop.signal.aborted) return { unreachable };
  await api.finishDeviceRun(offer.run_id, end).catch(() => {
    // Already ended, or the server fails it after 15 idle minutes.
  });
  return { unreachable };
}

// `agent::run_steps`, with this device's provider: each AI step is one
// loop told its filled instructions, and each tool step one call the
// server checks against the saved step. The first that fails stops the run.
// The steps share one budget of provider requests, as the server counts
// the run's requests whatever the step.
async function walk(api: Api, offer: DeviceLoopOffer, steps: WorkflowStep[], textFor: (instructions: string) => string, used: Used, stop: AbortSignal) {
  await wasmReady;
  const outputs: string[] = [];
  const budget = { left: MAX_STEPS };
  for (const [index, step] of steps.entries()) {
    used.tool = step.kind === "ai" ? undefined : step.tool;
    try {
      if (step.kind === "ai") {
        const text = textFor(steps_ai_text(offer.preamble ?? "", step.instructions, JSON.stringify(outputs), offer.instructions));
        outputs.push((await loop(api, offer, text, used, stop, budget)).reply ?? "");
        continue;
      }
      stop.throwIfAborted();
      const args = JSON.parse(steps_fill(JSON.stringify(step.arguments), JSON.stringify(outputs)));
      const { results } = await api.deviceToolCalls(offer.run_id, [{ id: `step-${index + 1}`, name: step.tool, arguments: args, step: index, outputs: [...outputs] }]);
      const result = results[0];
      if (!result || result.is_error) throw new ProviderError(asText(result?.content) || "This call was not answered.");
      outputs.push(asText(result.content));
    } catch (e) {
      if (ended(e) || stop.aborted) throw e;
      throw new ProviderError(steps_stopped(JSON.stringify(outputs), said(e)), { ...(e instanceof ProviderError && e.failure), step: index + 1 });
    }
  }
  return { reply: steps_reply(JSON.stringify(outputs)), failed: false, error: null };
}

// The member's model `providerId` for one run, called from this device.
// `ask` answers the transcript too: without its thinking blocks when the
// provider refused them, as it would again.
export async function modelFor(api: Api, providerId: string | null, conversationId: string, stop: AbortSignal) {
  if (!providerId) throw new ProviderError("No AI model is set up. Add one in Settings > Models and tools.", { cause: "model" });
  const key = await api.aiProviderKey(providerId);
  const fetchFn = stoppable(await providerFetch(api), stop);
  const send = (system: string, tools: DeviceTool[], transcript: Message[]) => {
    const body = requestBody(key.kind, key.model, system, transcript, tools);
    const openrouter = key.kind === "openai" && key.base_url.startsWith("https://openrouter.ai/");
    return providerTurn(fetchFn, key, openrouter ? cacheThroughOpenrouter(body, conversationId) : body);
  };
  const ask = async (system: string, tools: DeviceTool[], transcript: Message[]): Promise<{ turn: Turn; transcript: Message[] }> => {
    try {
      return { turn: await send(system, tools, transcript), transcript };
    } catch (e) {
      const kept = e instanceof ProviderError && e.failure.cause === "thinking" ? withoutThinking(transcript) : null;
      if (!kept) throw e;
      return { turn: await send(system, tools, kept), transcript: kept };
    }
  };
  return { key, fetchFn, ask };
}

async function loop(api: Api, offer: DeviceLoopOffer, userText: string, used: Used, stop: AbortSignal, budget: { left: number }, answer?: Answer, store?: Store) {
  const { key, fetchFn, ask } = await modelFor(api, offer.provider_id, offer.conversation_id, stop);
  used.endpoint = key.base_url.replace(/\/+$/, "");
  let transcript: Message[] = [{ role: "user", content: userText }];
  let said = "";
  // Not offered where notes are encrypted, so one that comes anyway can be a
  // note's own words, which the server must not get.
  const quotes = offer.tools.some((t) => t.name === "show_records" && JSON.stringify(t).includes('"quote"'));
  while (budget.left > 0) {
    budget.left--;
    const asked = await ask(offer.system_prompt, offer.tools, transcript);
    const { turn } = asked;
    transcript = asked.transcript;
    if (!turn.calls.length) {
      let reply = blank(turn.text) ? said : turn.text;
      if (turn.truncated) reply += "\n\n(The reply was cut off at the length limit.)";
      return { reply: blank(reply) ? null : reply, failed: false, error: null };
    }
    used.tool = turn.calls.at(-1)?.name;
    transcript.push(turn.message);
    if (!blank(turn.text)) said = turn.text;
    const sent = turn.calls.slice(0, CALLS_PER_REQUEST);
    for (const [i, call] of sent.entries()) if (call.name === "left_off") sent[i] = await api.sealedLeftOff(call, (offer.left_off ??= []));
    if (!quotes) for (const call of sent) if (call.name === "show_records") call.arguments = JSON.parse(JSON.stringify(call.arguments, (key, value) => (key === "quote" ? undefined : value)));
    stop.throwIfAborted();
    const results = answer ? await answer(sent) : (await api.deviceToolCalls(offer.run_id, sent)).results;
    const read: DeviceToolResult[] = [];
    for (const r of results) read.push(await readPictures(store, fetchFn, key, await readIntoNotes(fetchFn, key, r), used));
    const byId = new Map(read.map((r) => [r.id, r]));
    const answered: Result[] = turn.calls.map((call, i) => {
      const r = i < CALLS_PER_REQUEST ? byId.get(call.id) : undefined;
      if (r) return { id: call.id, content: r.content, error: !!r.is_error };
      return { id: call.id, content: i < CALLS_PER_REQUEST ? "This call was not answered." : `Make at most ${CALLS_PER_REQUEST} tool calls at a time.`, error: true };
    });
    transcript.push(...toolResultMessages(key.kind, answered));
  }
  throw new ProviderError(`Stopped after ${MAX_STEPS} steps without finishing.`);
}
