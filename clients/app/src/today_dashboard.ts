// The Today dashboard: an ordered list of cards, each one of Today's own
// sections or a pane widget, half or full width. Saved as the
// `today_dashboard` preference.

import type { Widget } from "./layout";

export interface Card extends Widget {
  wide?: boolean;
}

export interface Dashboard {
  cards: Card[];
}

// Today's own sections, which read the day the server sends.
export const TODAY_CARDS = [
  { kind: "summary", name: "Task summary" },
  { kind: "next", name: "Next up" },
  { kind: "schedule", name: "Schedule" },
  { kind: "due", name: "Due today" },
  { kind: "overdue", name: "Overdue" },
  { kind: "routines", name: "Routines" },
  { kind: "week", name: "This week" }
] as const;

// Pane widgets that follow the open note have nothing to show here.
// "agenda" shares its name with Today's own This week card.
export const EXCLUDED_WIDGETS = new Set(["toc", "links", "screen", "agenda"]);

export function defaultDashboard(): Dashboard {
  return {
    cards: [
      { kind: "summary", wide: true },
      { kind: "next", wide: true },
      { kind: "schedule" },
      { kind: "due" },
      { kind: "overdue" },
      { kind: "routines" },
      { kind: "week", wide: true }
    ]
  };
}

// Shows the week card, adding it at the end when the dashboard has none.
export function withWeekCard(d: Dashboard): Dashboard {
  return d.cards.some((c) => c.kind === "week") ? d : addCard(d, { kind: "week", wide: true });
}

export function normalizeDashboard(raw: unknown): Dashboard {
  const cards = (raw as { cards?: unknown } | null)?.cards;
  if (!Array.isArray(cards)) return defaultDashboard();
  return {
    cards: cards
      .filter((c) => c && typeof c.kind === "string" && !EXCLUDED_WIDGETS.has(c.kind))
      .map((c) => ({ ...c, wide: c.wide === true }))
  };
}

export function moveCard(d: Dashboard, from: number, to: number): Dashboard {
  if (from < 0 || from >= d.cards.length) return d;
  const cards = [...d.cards];
  const [card] = cards.splice(from, 1);
  cards.splice(Math.min(Math.max(0, to > from ? to - 1 : to), cards.length), 0, card);
  return { cards };
}

export function removeCard(d: Dashboard, index: number): Dashboard {
  return { cards: d.cards.filter((_, i) => i !== index) };
}

export function addCard(d: Dashboard, card: Card): Dashboard {
  return { cards: [...d.cards, card] };
}

export function toggleWide(d: Dashboard, index: number): Dashboard {
  return { cards: d.cards.map((c, i) => (i === index ? { ...c, wide: !c.wide } : c)) };
}
