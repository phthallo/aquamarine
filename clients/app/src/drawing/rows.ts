import type { DiagramPart } from "../types";

// What stands in a row of a diagram, or of an item with others inside it: an
// item, the label of an arrow, or the place where a long arrow passes a row.
export type Cell = { item: number } | { label: number } | { pass: number };

// The rows of each item that has others inside it, and of the diagram itself
// under -1. An arrow goes down from its row to the next, and its label has a
// row between them, so all text is laid out as boxes and none can overlap.
export function rowsOf({ items, arrows }: DiagramPart): Map<number, Cell[][]> {
  const pathOf = (n: number) => {
    const path = [n];
    for (let up = items[n]!.in; up !== undefined; up = items[up]!.in) path.unshift(up);
    return [-1, ...path];
  };
  const inside = new Map<number, number[]>([[-1, []]]);
  items.forEach((item, n) => {
    const at = item.in ?? -1;
    inside.set(at, [...(inside.get(at) ?? []), n]);
  });

  // Each arrow belongs to the smallest box around both its ends, and goes
  // there between the two that hold them. One from an item to what is inside
  // it starts at the item's own name.
  interface Edge { arrow: number; from: number | null; to: number | null }
  const edges = new Map<number, Edge[]>();
  arrows.forEach((arrow, n) => {
    const a = pathOf(arrow.from), b = pathOf(arrow.to);
    let same = 0;
    while (same < a.length && same < b.length && a[same] === b[same]) same++;
    const around = a[same - 1]!;
    edges.set(around, [...(edges.get(around) ?? []), { arrow: n, from: a[same] ?? null, to: b[same] ?? null }]);
  });

  const rows = new Map<number, Cell[][]>();
  for (const [around, held] of inside) {
    const own = edges.get(around) ?? [];
    const next = new Map<number, number[]>(held.map((n) => [n, []]));
    for (const e of own) if (e.from !== null && e.to !== null) next.get(e.from)!.push(e.to);

    // Down by the arrows, without those that close a circle.
    const order: number[] = [], state = new Map<number, 1 | 2>(), back = new Set<string>();
    const visit = (n: number) => {
      state.set(n, 1);
      for (const to of next.get(n)!) {
        if (state.get(to) === 1) back.add(`${n}>${to}`);
        else if (!state.has(to)) visit(to);
      }
      state.set(n, 2);
      order.unshift(n);
    };
    for (const n of held) if (!state.has(n)) visit(n);
    const row = new Map<number, number>(held.map((n) => [n, 0]));
    for (const n of order) for (const to of next.get(n)!) if (!back.has(`${n}>${to}`)) row.set(to, Math.max(row.get(to)!, row.get(n)! + 1));

    // The row n of items is at 2n + 1, and the labels after it at 2n + 2.
    const cells: Cell[][] = Array.from({ length: 2 * Math.max(0, ...row.values()) + 3 }, () => []);
    const linked = new Set(own.flatMap((e) => [e.from, e.to]));
    // Those without an arrow come last.
    const alone = held.filter((n) => !linked.has(n));
    for (const n of held) if (linked.has(n)) cells[2 * row.get(n)! + 1]!.push({ item: n });
    for (const { arrow, from, to } of own) {
      const a = from === null ? -1 : row.get(from)!, b = to === null ? -1 : row.get(to)!;
      const first = Math.min(a, b);
      if (arrows[arrow]!.label) cells[2 * first + 2]!.push({ label: arrow });
      for (let between = first + 1; between < Math.max(a, b); between++) cells[2 * between + 1]!.push({ pass: arrow });
    }
    if (alone.length) cells.push(alone.map((item) => ({ item })));

    // Each cell near what leads to it, so that fewer lines cross.
    const placed = new Map<string, number>();
    const key = (c: Cell) => ("item" in c ? `i${c.item}` : "label" in c ? `l${c.label}` : `p${c.pass}`);
    for (const line of cells) {
      const wants = new Map(line.map((c, n) => {
        const from = "item" in c ? own.filter((e) => e.to === c.item) : own.filter((e) => e.arrow === ("label" in c ? c.label : c.pass));
        const at = from.flatMap((e) => [`p${e.arrow}`, `l${e.arrow}`, `i${e.from}`].map((k) => placed.get(k)).find((p) => p !== undefined) ?? []);
        return [c, at.length ? at.reduce((sum, p) => sum + p, 0) / at.length : (n + 0.5) / line.length];
      }));
      line.sort((p, q) => wants.get(p)! - wants.get(q)!);
      line.forEach((c, n) => placed.set(key(c), (n + 0.5) / line.length));
    }
    rows.set(around, cells.filter((line) => line.length));
  }
  return rows;
}
