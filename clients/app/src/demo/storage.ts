// The demo shares its origin with the real web app, whose boot script
// clears localStorage when its token changes. The demo's store keeps its
// keys under a prefix of their own, so neither ever reads or clears the
// other's.
export const DEMO_PREFIX = "aquamarine_demo:";

export function prefixedStorage(base: Storage, prefix = DEMO_PREFIX): Storage {
  const own = () => {
    const keys: string[] = [];
    for (let i = 0; i < base.length; i++) {
      const key = base.key(i);
      if (key?.startsWith(prefix)) keys.push(key.slice(prefix.length));
    }
    return keys;
  };
  return {
    get length() { return own().length; },
    key: (index: number) => own()[index] ?? null,
    getItem: (key: string) => base.getItem(prefix + key),
    setItem: (key: string, value: string) => base.setItem(prefix + key, value),
    removeItem: (key: string) => base.removeItem(prefix + key),
    clear: () => { for (const key of own()) base.removeItem(prefix + key); }
  };
}
