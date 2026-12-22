// The Keys contrast pairs, read by test/keys_contrast.test.ts on the tokens
// and by script/keys-sweep.mjs on the colours a page computes.
// [label, foreground, ground, minimum]: WCAG AA for text (4.5) and for
// edges, focus rings and the update dot (3).
export const PAIRS = [
  ["Text", "ink", "bg", 4.5], ["Secondary text", "ink-2", "bg", 4.5], ["Quiet text", "ink-3", "bg", 4.5],
  ["Secondary text on a tint", "ink-2", "surface", 4.5], ["Quiet text on a tint", "ink-3", "surface", 4.5], ["Quiet text on a hovered row", "ink-3", "surface-2", 4.5],
  ["Accent text", "accent-text", "bg", 4.5], ["Accent text on a tint", "accent-text", "surface", 4.5], ["Accent text on the Now card", "accent-text", "now-bg", 4.5],
  ["Secondary text on the Now card", "ink-2", "now-bg", 4.5], ["Label on the accent key", "accent-ink", "accent", 4.5], ["Label on a grey key", "ink", "key", 4.5],
  ["Chip text on a key", "ink-2", "key", 4.5], ["Count on a chip", "ink-3", "key", 4.5],  ["Label on a pressed key", "key-pressed-ink", "key-pressed", 4.5], ["Text on the case", "case-ink", "case", 4.5], ["Quiet text on the case", "case-ink-3", "case", 4.5],
  ["Text on the current icon", "case-ink", "case-fill", 4.5], ["Placeholder in the search field", "case-ink-3", "case-fill", 4.5], ["Shortcut edge on the case", "case-line", "case", 3], ["Update dot on the case", "case-accent", "case", 3],
  ["Shortcut edge in the open search field", "line-strong", "field", 3], ["Control edge on a module", "line-strong", "bg", 3], ["Overdue text", "danger", "bg", 4.5], ["Overdue text on a tint", "danger", "surface", 4.5],
  ["Selected edge on a pressed key", "line-strong", "key-pressed", 3],
  ["Focus on a module", "focus", "bg", 3], ["Focus on a key", "focus", "key", 3], ["Focus on the case", "case-ink", "case", 3],
  ["Sync error in the footer", "case-danger", "case", 4.5], ["Offline in the footer", "case-warn", "case", 4.5],
  ["Done text", "ok", "bg", 4.5], ["Done text on a tint", "ok", "surface", 4.5], ["Warning text", "warn", "bg", 4.5], ["Warning text on a tint", "warn", "surface", 4.5]
];
