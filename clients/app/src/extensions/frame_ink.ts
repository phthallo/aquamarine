// Handwriting in an extension's view: the frame (frame.js frameInk) reports
// its keyed boxes and the strokes drawn over them, and this anchors and
// keeps them on the extension's records (../ink/box_session.ts) and sends
// back the paths to draw. Loaded only once Handwriting is on and a view
// registered with `ink: true` shows.
//
// A box's key is "<collection>/<record id>", with "/<part>" for one part of
// the record; only the extension's own collections take ink, and the server
// checks the record is in the collection named.
import { createEffect, createRoot, createSignal, type Accessor } from "solid-js";
import type { Store } from "../store";
import { BoxInk, type KeyedBox } from "../ink/box_session";
import type { InkGroup, Scope, Target } from "../ink/cache";
import type { MouseTool } from "../ink/surface";
import type { Sample } from "../ink/stroke";
import { INK_KEY, type Frame, type FrameInk } from "./frame_host";
import "../styles/ink.css";

export interface FrameInkLink {
  message(m: FrameInk): void;
  undo(): void;
  canUndo: Accessor<boolean>;
  dispose(): void;
}

// The part a group is on when its key names none.
const WHOLE = "record";

export function linkFrameInk(frame: Frame, store: Store, extensionId: string, collections: readonly string[], tool: Accessor<MouseTool>): FrameInkLink {
  return createRoot((dispose) => {
    const scope: Scope = { kind: "record", extension: extensionId };
    const [boxes, setBoxes] = createSignal(new Map<string, KeyedBox>());
    const targetOf = (key: string): { target: Target; scope: Scope } | null => {
      const m = INK_KEY.exec(key);
      if (!m || !collections.includes(m[1])) return null;
      return { target: { kind: "record", id: m[2], field: m[3] ?? WHOLE, extension: extensionId, collection: m[1] }, scope };
    };
    const keyOf = (g: InkGroup) =>
      g.extension_id === extensionId && g.collection ? `${g.collection}/${g.target_id}${g.field && g.field !== WHOLE ? `/${g.field}` : ""}` : null;
    const session = new BoxInk({ store, scopes: [scope], keyOf, targetOf }, boxes);

    createEffect(() => frame.post({ t: "ink", on: true, tool: tool() }));
    createEffect(() => {
      const erasing = session.erasing();
      frame.post({ t: "ink-paths", paths: session.drawn().map((d) => ({ id: d.id, d: d.d, erasing: erasing.has(d.id) })), pending: session.pendingPath() });
    });

    const samples = (flat: number[]): Sample[] => {
      const out: Sample[] = [];
      for (let i = 0; i + 2 < flat.length; i += 3) out.push(flat[i + 2] >= 0 ? { x: flat[i], y: flat[i + 1], pressure: flat[i + 2] } : { x: flat[i], y: flat[i + 1] });
      return out;
    };

    return {
      message(m) {
        switch (m.t) {
          case "ink-boxes":
            setBoxes(new Map(m.boxes.map((b) => [b.key, { key: b.key, rect: { left: b.x, top: b.y, width: b.w, height: b.h, em: b.em }, text: b.text }])));
            break;
          case "ink-down": session.hold(); break;
          case "ink-stroke": session.stroke(samples(m.points), m.pen); break;
          case "ink-erase":
            for (let i = 0; i + 1 < m.points.length; i += 2) session.erase({ x: m.points[i], y: m.points[i + 1] });
            break;
          case "ink-erased": session.erased(); break;
          case "ink-undo": session.undo(); break;
        }
      },
      undo: () => session.undo(),
      canUndo: session.canUndo,
      dispose: () => {
        session.finish();
        frame.post({ t: "ink", on: false });
        dispose();
      }
    };
  });
}
