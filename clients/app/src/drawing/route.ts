// The arrows of a diagram, once its boxes have their places: each goes by
// right angles through the gaps between the words, by the cheapest way over a
// grid (Lee's maze routing, with Dijkstra's costs).
export interface Box { x: number; y: number; w: number; h: number }
// `within`: the arrow meets the box from inside it, as one from an item to the
// box around it does.
export interface End { box: Box; within: boolean }
export interface Wire {
  from: End;
  to: End;
  label?: Box | undefined;
  // For each group: whether an end of the arrow is inside it, so that the
  // arrow has to go through.
  open: boolean[];
}

const PITCH = 5;
// Free space around words.
const CLEAR = 3;
// The straight piece at a start and at an end, which holds the head. Inside a
// group there is less room.
const STUB = 3, END = 12, HEAD = 8;
const APART = 11;
const COST = { bend: 8, word: 600, shut: 200, foreign: 4, border: 30, shared: 80, crossed: 8, beside: 2 };

interface Port { node: number; axis: 0 | 1; side: number; x: number; y: number; cost: number }

export function routed(size: { w: number; h: number }, words: Box[], groups: Box[], wires: Wire[]): { d: string; head: string }[] {
  const wide = Math.floor(size.w / PITCH) + 1, high = Math.floor(size.h / PITCH) + 1, count = wide * high;
  // Every place of the grid within `by` of a box.
  const over = (b: Box, by: number, each: (node: number) => void) => {
    const right = Math.min(wide - 1, Math.floor((b.x + b.w + by) / PITCH)), low = Math.min(high - 1, Math.floor((b.y + b.h + by) / PITCH));
    for (let row = Math.max(0, Math.ceil((b.y - by) / PITCH)); row <= low; row++)
      for (let col = Math.max(0, Math.ceil((b.x - by) / PITCH)); col <= right; col++) each(row * wide + col);
  };
  const ground = new Uint16Array(count);
  for (const word of words) over(word, CLEAR - 0.01, (node) => { ground[node] = COST.word; });
  // A line across (0) or down (1) that would lie on the border of a group.
  const border = [new Uint8Array(count), new Uint8Array(count)] as const;
  for (const { x, y, w, h } of groups) {
    for (const at of [y, y + h]) over({ x, y: at, w, h: 0 }, CLEAR, (node) => { border[0][node] = 1; });
    for (const at of [x, x + w]) over({ x: at, y, w: 0, h }, CLEAR, (node) => { border[1][node] = 1; });
  }
  const used = [new Uint8Array(count), new Uint8Array(count)] as const;
  const ends: { x: number; y: number }[][] = wires.map(() => []);

  const ports = ({ box, within }: End, stub: number): Port[] => {
    const found: Port[] = [];
    for (let side = 0; side < 4; side++) {
      const axis = side < 2 ? 1 : 0, first = side % 2 === 0;
      const [start, long] = axis ? [box.x, box.w] : [box.y, box.h];
      const edge = axis ? box.y + (first ? 0 : box.h) : box.x + (first ? 0 : box.w);
      const less = first !== within;
      const off = less ? Math.floor((edge - stub) / PITCH) : Math.ceil((edge + stub) / PITCH);
      if (off < 0 || off >= (axis ? high : wide)) continue;
      const margin = Math.min(6, long / 4);
      for (let at = Math.ceil((start + margin) / PITCH); at * PITCH <= start + long - margin && at < (axis ? wide : high); at++) {
        const [x, y] = axis ? [at * PITCH, edge] : [edge, at * PITCH];
        const near = ends.some((list) => list.some((e) => Math.hypot(e.x - x, e.y - y) < APART));
        found.push({ node: axis ? off * wide + at : at * wide + off, axis, side, x, y, cost: Math.round(Math.abs(at * PITCH - start - long / 2) / 10) + (near ? COST.shared : 0) });
      }
    }
    return found;
  };

  const best = new Int32Array(count * 2 + 1), before = new Int32Array(count * 2 + 1);
  // The cheapest way from one of `starts` to one of `goals`.
  const way = (starts: Port[], goals: Port[], area: Uint16Array): { from: Port; to: Port; nodes: number[]; cost: number } | null => {
    const last = count * 2;
    const goalAt = new Map<number, Port>();
    for (const p of goals) if ((goalAt.get(p.node * 2 + p.axis)?.cost ?? Infinity) > p.cost) goalAt.set(p.node * 2 + p.axis, p);
    best.fill(2 ** 30);
    const open: (number[] | undefined)[] = [];
    const reach = (state: number, cost: number, from: number) => {
      if (cost >= best[state]!) return;
      best[state] = cost;
      before[state] = from;
      (open[cost] ??= []).push(state);
    };
    const enter = (node: number, axis: 0 | 1) => {
      const next = axis ? 1 : wide, along = used[axis];
      return 1 + ground[node]! + area[node]! + (border[axis][node] ? COST.border : 0) + (along[node] ? COST.shared : 0) + (used[1 - axis]![node] ? COST.crossed : 0)
        + (along[node - next] ? COST.beside : 0) + (along[node + next] ? COST.beside : 0);
    };
    for (const p of starts) reach(p.node * 2 + p.axis, p.cost + enter(p.node, p.axis), -1);
    for (let cost = 0; cost < open.length; cost++) {
      for (const state of open[cost] ?? []) {
        if (best[state] !== cost) continue;
        if (state === last) {
          const nodes: number[] = [];
          for (let at = before[last]!; at >= 0; at = before[at]!) nodes.unshift(at);
          return { from: starts.find((p) => p.node * 2 + p.axis === nodes[0])!, to: goalAt.get(nodes.at(-1)!)!, nodes, cost };
        }
        const goal = goalAt.get(state);
        if (goal) reach(last, cost + goal.cost, state);
        const node = state >> 1, axis = (state & 1) as 0 | 1, col = node % wide;
        reach(node * 2 + 1 - axis, cost + COST.bend + (used[0][node] || used[1][node] ? COST.shared : 0), state);
        const step = axis ? wide : 1;
        if (axis ? node >= wide : col > 0) reach(state - 2 * step, cost + enter(node - step, axis), state);
        if (axis ? node < count - wide : col < wide - 1) reach(state + 2 * step, cost + enter(node + step, axis), state);
      }
    }
    return null;
  };

  const kept = wires.map((): { points: [number, number][]; states: Set<number> }[] => []);
  const lay = (wire: Wire, n: number) => {
    for (const { states } of kept[n]!) for (const s of states) used[(s & 1) as 0 | 1][s >> 1]!--;
    kept[n] = [];
    ends[n] = [];
    const area = new Uint16Array(count);
    groups.forEach((group, g) => { if (!wire.open[g]) over(group, 0, (node) => { area[node]! += COST.foreign; }); });
    for (const end of [wire.from, wire.to]) if (!end.within) over(end.box, 0, (node) => { area[node] = COST.shut; });
    const leg = (starts: Port[], goals: Port[], head: boolean) => {
      const found = way(starts, goals, area);
      if (!found) return null;
      const { from, to, nodes } = found;
      const points: [number, number][] = [[from.x, from.y], ...nodes.map((s): [number, number] => [((s >> 1) % wide) * PITCH, Math.floor((s >> 1) / wide) * PITCH]), [to.x, to.y]];
      const states = new Set(nodes);
      // No other line goes through the head.
      if (head) over({ x: Math.min(to.x, points.at(-2)![0]), y: Math.min(to.y, points.at(-2)![1]), w: Math.abs(to.x - points.at(-2)![0]), h: Math.abs(to.y - points.at(-2)![1]) }, 1, (node) => { states.add(node * 2).add(node * 2 + 1); });
      for (const s of states) used[(s & 1) as 0 | 1][s >> 1]!++;
      kept[n]!.push({ points, states });
      return found;
    };
    const from = ports(wire.from, STUB), to = ports(wire.to, wire.to.within ? HEAD : END);
    if (!wire.label) {
      const all = leg(from, to, true);
      if (all) ends[n] = [all.from, all.to];
      return;
    }
    // On through the label, not back from it, and straight, so that the line
    // reads as one: from where its first part meets the label, or its second.
    const label = ports({ box: wire.label, within: false }, STUB);
    const past = ({ side, axis, x, y }: Port) => label.map((p) => ({ ...p, cost: p.cost + (p.side !== side && p.axis === axis && (axis ? p.x === x : p.y === y) ? 0 : 2 * COST.shared) }));
    const start = way(from, label, area), end = way(label, to, area);
    if (!start || !end) return;
    const whole = (a: number, b: { cost: number } | null) => a + (b?.cost ?? Infinity);
    const ahead = whole(start.cost, way(past(start.to), to, area)) <= whole(end.cost, way(from, past(end.from), area));
    const first = ahead ? leg(from, label, false) : leg(label, to, true);
    const second = first && (ahead ? leg(past(first.to), to, true) : leg(from, past(first.from), false));
    if (!ahead) kept[n]!.reverse();
    ends[n] = first && second ? (ahead ? [first.from, second.to] : [second.from, first.to]) : [];
  };
  const middle = ({ box }: End) => [box.x + box.w / 2, box.y + box.h / 2] as const;
  const far = ({ from, to }: Wire) => { const a = middle(from), b = middle(to); return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]); };
  const order = wires.map((wire, n) => ({ wire, n })).sort((a, b) => far(a.wire) - far(b.wire));
  for (const { wire, n } of order) lay(wire, n);
  // Once more, as the first ones didn't know where the others go.
  for (const { wire, n } of order) lay(wire, n);

  return kept.map((legs) => {
    const last = legs.at(-1)?.points;
    if (!last) return { d: "", head: "" };
    const [x, y] = last.at(-1)!, back = last.at(-2)!;
    const dx = Math.sign(x - back[0]) * HEAD, dy = Math.sign(y - back[1]) * HEAD;
    return { d: legs.map((l) => pathOf(l.points)).join(""), head: `M${x - dx - dy / 2} ${y - dy - dx / 2}L${x} ${y}L${x - dx + dy / 2} ${y - dy + dx / 2}` };
  });
}

// The corners of a line only, each a little round.
function pathOf(points: [number, number][]): string {
  const apart = points.filter((p, n) => !n || p[0] !== points[n - 1]![0] || p[1] !== points[n - 1]![1]);
  const corners = apart.filter((p, n) => {
    const a = apart[n - 1], b = apart[n + 1];
    return !a || !b || !((a[0] === p[0] && p[0] === b[0]) || (a[1] === p[1] && p[1] === b[1]));
  });
  const near = (p: [number, number], to: [number, number]) => {
    const long = Math.abs(to[0] - p[0]) + Math.abs(to[1] - p[1]), by = Math.min(4, long / 2) / long;
    return `${p[0] + (to[0] - p[0]) * by} ${p[1] + (to[1] - p[1]) * by}`;
  };
  return corners.map((p, n) => {
    const a = corners[n - 1], b = corners[n + 1];
    return !a ? `M${p[0]} ${p[1]}` : !b ? `L${p[0]} ${p[1]}` : `L${near(p, a)}Q${p[0]} ${p[1]} ${near(p, b)}`;
  }).join("");
}
