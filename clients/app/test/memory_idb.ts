// The part of IndexedDB that the app uses, in memory, since jsdom has none.

// A server whose ink cannot be reached, so strokes wait in the device copy.
// The rest answers: a session that never learnt whether the workspace is
// encrypted keeps its strokes in memory only.
export const withoutInk = (fetch: typeof globalThis.fetch): typeof globalThis.fetch => async (url, init) => {
  if (new URL(String(url)).pathname.endsWith("/ink")) throw new TypeError("offline");
  return fetch(url, init);
};

type Rows = Map<string, unknown>;
interface Connection { database: string; closed: boolean; onclose: (() => void) | null; onversionchange: (() => void) | null }

export function memoryIdb() {
  const databases = new Map<string, Map<string, Rows>>();
  const connections = new Set<Connection>();
  // The database of each connection opened so far.
  const opens: string[] = [];
  // `silent`: the database whose requests are never answered.
  // `full`: the database the device has no more room for.
  const state = { unreadable: false, silent: "", full: "" };

  function connect(database: string, stores: Map<string, Rows>) {
    const connection: Connection = { database, closed: false, onclose: null, onversionchange: null };
    connections.add(connection);
    return Object.assign(connection, {
      close() { connection.closed = true; connections.delete(connection); },
      createObjectStore(name: string) { stores.set(name, new Map()); },
      transaction(name: string) {
        if (connection.closed) throw new DOMException("The database connection is closing.", "InvalidStateError");
        const rows = stores.get(name)!;
        const tx: { objectStore: () => unknown; error?: unknown; oncomplete?: () => void; onabort?: () => void } = { objectStore: () => store };
        let waiting = 0;
        const request = (run: () => unknown, writes = false) => {
          const req: { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
          waiting++;
          setTimeout(() => {
            if (state.silent === database) return;
            if (state.unreadable) {
              req.error = tx.error = new DOMException("The disk could not be read.", "UnknownError");
              req.onerror?.();
              tx.onabort?.();
              return;
            }
            if (writes && state.full === database) {
              req.error = tx.error = new DOMException("The device is full.", "QuotaExceededError");
              req.onerror?.();
              tx.onabort?.();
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
          put: (row: unknown, key: string) => { const copy = structuredClone(row); return request(() => { rows.set(key, copy); return key; }, true); },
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
        opens.push(name);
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
    stored(database: string) { return JSON.stringify([...(databases.get(database)?.values() ?? [])].map((rows) => [...rows])); },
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
    // By database: what an earlier test started can still open one of its own.
    opened: (database: string) => opens.filter((name) => name === database).length,
    connected: (database: string) => [...connections].filter((c) => c.database === database).length
  };
}
