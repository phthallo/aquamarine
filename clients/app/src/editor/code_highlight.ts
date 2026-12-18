import { createRoot, createSignal } from "solid-js";
import { code_tokens } from "../wasm/aquamarine_wasm.js";
import { wasmLoaded, wasmReady } from "../wasm";

// Read by highlightCode, so a note drawn before the wasm loaded is drawn
// again with colours once it has.
const loaded = createRoot(() => {
  const [ready, setReady] = createSignal(wasmLoaded());
  void wasmReady.then(() => setReady(true));
  return ready;
});

// Colours in fenced code, from core's markdown/highlight.rs through wasm, so
// the editor, the preview and published pages mark the same words. Until
// the wasm has loaded, code stays plain. The rich editor's plugin is in
// code_highlight_rich.ts, so the preview does not load ProseMirror.

// The class of each kind, in the order highlight.rs numbers them.
const KINDS = ["tok-keyword", "tok-string", "tok-comment", "tok-number"] as const;

export interface CodeToken { from: number; to: number; className: string }

// The first word of a fence's info string.
export const fenceLanguage = (info: string) => info.trim().split(/\s+/)[0] ?? "";

export function codeTokens(info: string, code: string): CodeToken[] {
  const lang = fenceLanguage(info);
  if (!lang || !code || !wasmLoaded()) return [];
  const flat = code_tokens(lang, code);
  const out: CodeToken[] = [];
  for (let i = 0; i + 2 < flat.length; i += 3) out.push({ from: flat[i], to: flat[i + 1], className: KINDS[flat[i + 2]] ?? "" });
  return out;
}

// Wraps the tokens of each `<pre><code class="language-…">` under `root`
// in spans. Code that already holds elements is left alone.
export function highlightCode(root: ParentNode) {
  for (const code of root.querySelectorAll<HTMLElement>("pre > code[class*='language-']")) {
    if (!loaded()) return;
    if (code.childElementCount) continue;
    const lang = [...code.classList].find((c) => c.startsWith("language-"))?.slice("language-".length) ?? "";
    const text = code.textContent ?? "";
    const tokens = codeTokens(lang, text);
    if (!tokens.length) continue;
    const doc = code.ownerDocument;
    const parts: Node[] = [];
    let at = 0;
    for (const t of tokens) {
      if (t.from > at) parts.push(doc.createTextNode(text.slice(at, t.from)));
      const span = doc.createElement("span");
      span.className = t.className;
      span.textContent = text.slice(t.from, t.to);
      parts.push(span);
      at = t.to;
    }
    if (at < text.length) parts.push(doc.createTextNode(text.slice(at)));
    code.replaceChildren(...parts);
  }
}
