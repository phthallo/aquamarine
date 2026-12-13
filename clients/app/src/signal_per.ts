import { createMemo, createSignal, type Accessor, type Setter } from "solid-js";

// A signal that starts over from `initial` whenever `key` changes. It is
// reset in the same update as the key, where an effect calling the setter
// would leave one render with the old value.
export function signalPer<T>(key: () => unknown, initial: T): [Accessor<T>, Setter<T>] {
  const current = createMemo(() => {
    key();
    return createSignal(initial);
  });
  return [() => current()[0](), ((value: Parameters<Setter<T>>[0]) => current()[1](value)) as Setter<T>];
}
