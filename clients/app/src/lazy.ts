import { createMemo, createResource, untrack, type Component } from "solid-js";

// Used in place of Solid's lazy, whose places all wait on the first one: if
// that one is removed while the file loads, the others stay empty for good.
// Here each place waits for itself. The file is still fetched once.
export function lazy<T extends Component<any>>(load: () => Promise<{ default: T }>): T & { preload: () => Promise<{ default: T }> } {
  let loaded: T | undefined;
  let loading: Promise<{ default: T }> | undefined;
  const preload = () => loading ??= load().then(
    (file) => { loaded = file.default; return file; },
    // A later place tries again.
    (error) => { loading = undefined; throw error; }
  );
  const Lazy = (props: Parameters<T>[0]) => {
    if (loaded) return loaded(props);
    const [part] = createResource(async () => (await preload()).default);
    return createMemo(() => {
      const Part = part();
      return Part ? untrack(() => Part(props)) : "";
    });
  };
  return Object.assign(Lazy, { preload }) as unknown as T & { preload: () => Promise<{ default: T }> };
}
