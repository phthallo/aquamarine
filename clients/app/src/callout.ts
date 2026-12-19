// Callout headers as aquamarine-core reads them (comrak 0.59,
// `parser/callouts.rs`): `[!`, a payload up to the first `]`, an optional
// `+` or `-`, then the end of the line or one whitespace character before
// the title. `line` is the first line of the quote without its `>` and the
// one space after it. The whitespace is Rust's `char::is_whitespace`.

const WS = "\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const HEAD = /^\[!([^\]\n]+)\]([+-]?)/;
const SPACE = new RegExp(`^[${WS}]`);
const EDGES = new RegExp(`^[${WS}]+|[${WS}]+$`, "g");
const RUNS = new RegExp(`[${WS}]+`);

export interface CalloutHeader { kind: string; fold: string; title: string }

// `kind` is the payload as written, `|metadata` included.
export function calloutHeader(line: string): CalloutHeader | null {
  const m = HEAD.exec(line);
  if (!m) return null;
  const after = line.slice(m[0].length).split("\n")[0];
  if (after && !SPACE.test(after)) return null;
  return { kind: m[1], fold: m[2], title: after.slice(1) };
}

// The type a payload names: the text before `|`, trimmed, in lower case,
// with each run of whitespace as one hyphen. It may be empty.
export function calloutType(kind: string) {
  return kind.split("|")[0].replace(EDGES, "").toLowerCase().split(RUNS).filter(Boolean).join("-");
}

// The question hash a draft answer carries as `|q-<hash>` metadata, or null.
export function draftHash(kind: string): string | null {
  const meta = kind.split("|").slice(1).map((m) => m.trim()).find((m) => m.startsWith("q-"));
  return meta ? meta.slice(2) || null : null;
}

// Whether `kind` can be written back between `[!` and `]`.
export const isCalloutKind = (kind: string) => /^[^\]\n]+$/.test(kind);
