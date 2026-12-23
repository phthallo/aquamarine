// The part of IndexedDB that the app uses, in memory, since jsdom has none.

// A server whose ink cannot be reached, so strokes wait in the device copy.
// The rest answers: a session that never learnt whether the workspace is
// encrypted keeps its strokes in memory only.
export const withoutInk = (fetch: typeof globalThis.fetch): typeof globalThis.fetch => async (url, init) => {
  if (new URL(String(url)).pathname.endsWith("/ink")) throw new TypeError("offline");
  return fetch(url, init);
};

type Rows = Map<string, unknown>;
interface Connection { closed: boolean; onclose: (() => void) | null; onversionchange: (() => void) | null }

export function memoryIdb() {
  const databases = new Map<string, Map<string, Rows>>();
  const connections = new Set<Connection>();
  // `silent`: the database whose requests are never answered.
  const state = { opened: 0, unreadable: false, silent: "" };

  function connect(database: string, stores: Map<string, Rows>) {
    const connection: Connection = { closed: false, onclose: null, onversionchange: null };
    connections.add(connection);
    return Object.assign(connection, {
      close() { connection.closed = true; connections.delete(connection); },
      createObjectStore(name: string) { stores.set(name, new Map()); },
      transaction(name: string) {
        if (connection.closed) throw new DOMException("The database connection is closing.", "InvalidStateError");
        const rows = stores.get(name)!;
        const tx: { objectStore: () => unknown; oncomplete?: () => void } = { objectStore: () => store };
        let waiting = 0;
        const request = (run: () => unknown) => {
          const req: { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
          waiting++;
          setTimeout(() => {
            if (state.silent === database) return;
            if (state.unreadable) {
              req.error = new DOMException("The disk could not be read.", "UnknownError");
              req.onerror?.();
              return;
            }
            req.result = run();
            req.onsuccess?.();
            waiting--;
            setTimeout(() => { if (!waiting) tx.oncomplete?.(); });
          });
          return req;
        };
        const store = {
          get: (key: string) => request(() => structuredClone(rows.get(key))),
          getAll: () => request(() => structuredClone([...rows.values()])),
          getAllKeys: () => request(() => [...rows.keys()]),
          put: (row: unknown, key: string) => { const copy = structuredClone(row); return request(() => { rows.set(key, copy); return key; }); },
          delete: (key: string) => request(() => { rows.delete(key); }),
          clear: () => request(() => { rows.clear(); }),
          openCursor: () => request(() => null)
        };
        return tx;
      }
    });
  }

  return {
    state,
    indexedDB: {
      open(name: string) {
        state.opened++;
        const req: { result?: unknown; onsuccess?: () => void; onupgradeneeded?: () => void } = {};
        setTimeout(() => {
          const made = databases.has(name);
          if (!made) databases.set(name, new Map());
          req.result = connect(name, databases.get(name)!);
          if (!made) req.onupgradeneeded?.();
          req.onsuccess?.();
        });
        return req;
      }
    },
    empty() { for (const stores of databases.values()) for (const rows of stores.values()) rows.clear(); },
    // Closes every connection, as the browser does when it clears a site's
    // storage. `told`: with the `close` event, which can also come late or
    // never. Returns what sends the events.
    close(told: boolean) {
      const events = [...connections].map((connection) => () => connection.onclose?.());
      for (const connection of connections) connection.closed = true;
      connections.clear();
      if (told) for (const event of events) event();
      return events;
    },
    // Asks every connection to make way for a newer version of its database.
    upgrade() { for (const connection of [...connections]) connection.onversionchange?.(); },
    get connected() { return connections.size; }
  };
}
