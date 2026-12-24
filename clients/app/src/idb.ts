// An IndexedDB request as a promise.
export function request<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Resolves once the transaction's writes are on the disk, which a request's
// success doesn't say: a full disk can still abort them. Call it before
// anything is awaited.
export function committed(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export interface Database {
  // Runs `run` in a transaction of its own on the database's object store.
  transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore, tx: IDBTransaction) => Promise<T>): Promise<T>;
}

// A database with one object store, opened on first use. The browser closes
// its connection when the site's storage is cleared, or the database is
// deleted or upgraded elsewhere; the next transaction opens a new one.
export function database(name: string, storeName: string): Database {
  let opened: Promise<IDBDatabase> | null = null;
  const forget = (connection: Promise<IDBDatabase>) => { if (opened === connection) opened = null; };
  const connect = () => {
    if (opened) return opened;
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(storeName);
    const current: Promise<IDBDatabase> = request(open).then((db) => {
      db.onclose = () => forget(current);
      db.onversionchange = () => { db.close(); forget(current); };
      return db;
    });
    current.catch(() => forget(current));
    return (opened = current);
  };
  return {
    async transaction(mode, run) {
      for (let attempt = 0; ; attempt++) {
        const connection = connect();
        const db = await connection;
        let tx: IDBTransaction;
        try {
          tx = db.transaction(storeName, mode);
        } catch (e) {
          // A connection closed without an event is noticed only here; the
          // transaction is retried once on a new one.
          if (attempt > 0 || (e as DOMException)?.name !== "InvalidStateError") throw e;
          forget(connection);
          continue;
        }
        return run(tx.objectStore(storeName), tx);
      }
    }
  };
}
