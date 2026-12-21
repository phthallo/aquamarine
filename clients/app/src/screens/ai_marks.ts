import { createSignal } from "solid-js";
import type { AiAction } from "../types";

// The proposal under the pointer, in the bar or on the screen; both
// highlight it.
const [hovered, setHovered] = createSignal<string | null>(null);
export { hovered, setHovered };

// What every in-place marker carries: the attribute the bar finds it by,
// and the shared hover.
export function marks(action: AiAction) {
  return {
    "data-ai-action": action.id,
    onMouseEnter: () => setHovered(action.id),
    onMouseLeave: () => setHovered((id) => (id === action.id ? null : id)),
    get classList() { return { "ai-hot": hovered() === action.id }; }
  };
}
