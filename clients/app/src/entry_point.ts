import type { Nav } from "./screens/shell";

// Where something from outside the app's own screens goes, such as Android's
// share sheet or a home-screen widget: the shell registers what takes it, and
// the last one to arrive before the shell registers waits for it.
export function entryPoint<T>() {
  let take: ((value: T) => void) | null = null;
  let waiting: { value: T } | null = null;
  return {
    set(next: (value: T) => void) {
      take = next;
      const held = waiting;
      waiting = null;
      if (held) next(held.value);
      return () => { if (take === next) take = null; };
    },
    send(value: T) {
      if (take) take(value);
      else waiting = { value };
    }
  };
}

// A question put in the AI's box, unsent; "" opens the box empty.
export const askEntry = entryPoint<string>();
// Runs with the shell's navigation. The caller checks where it goes.
export const navEntry = entryPoint<(nav: Nav) => void>();
