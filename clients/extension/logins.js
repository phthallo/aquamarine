// Logins saved for browser tasks, for the Task tab and the options page only.
// Each is encrypted with a key that this extension can use and nobody can read
// out, so a copied settings file is useless without the whole browser profile.
const AquamarineLogins = (() => {
  const FIELD = "browserLogins";
  const encoder = new TextEncoder();
  // Every password read or saved by this page, so that none leaves in a message.
  const known = new Set();

  function database() {
    return new Promise((resolve, reject) => {
      const opening = indexedDB.open("aquamarine-logins", 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore("keys");
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error);
    });
  }

  function inStore(db, mode, use) {
    return new Promise((resolve, reject) => {
      const change = db.transaction("keys", mode);
      const asked = use(change.objectStore("keys"));
      change.oncomplete = () => resolve(asked.result);
      change.onabort = change.onerror = () => reject(change.error);
    });
  }

  async function key() {
    const db = await database();
    try {
      const saved = await inStore(db, "readonly", (store) => store.get("key"));
      if (saved) return saved;
      const made = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [ "encrypt", "decrypt" ]);
      // Another page may have saved one in the meantime; the first one stays.
      await inStore(db, "readwrite", (store) => store.add(made, "key")).catch(() => {});
      return await inStore(db, "readonly", (store) => store.get("key"));
    } finally {
      db.close();
    }
  }

  const toText = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
  const toBytes = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  async function all() { return (await ext.storage.local.get([ FIELD ]))[FIELD] ?? {}; }

  async function get(origin) {
    const entry = (await all())[origin];
    if (!entry) return null;
    try {
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: toBytes(entry.iv), additionalData: encoder.encode(origin) }, await key(), toBytes(entry.data));
      const login = JSON.parse(new TextDecoder().decode(plain));
      known.add(login.password);
      return login;
    } catch {
      // The key is gone, for example after the browser's data was cleared.
      return null;
    }
  }

  async function save(origin, username, password) {
    if (new URL(origin).protocol !== "https:") throw new Error("not_https");
    known.add(password);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(origin) }, await key(), encoder.encode(JSON.stringify({ username, password })));
    await ext.storage.local.set({ [FIELD]: { ...await all(), [origin]: { iv: toText(iv), data: toText(data) } } });
  }

  async function list() {
    const origins = Object.keys(await all()).sort();
    return Promise.all(origins.map(async (origin) => ({ origin, username: (await get(origin))?.username ?? "" })));
  }

  async function remove(origin) {
    const { [origin]: _, ...rest } = await all();
    await ext.storage.local.set({ [FIELD]: rest });
  }
  async function removeAll() { await ext.storage.local.set({ [FIELD]: {} }); }

  // Replaces known passwords in everything that is about to be sent, also in
  // the forms they take in an address and in quoted text.
  function scrub(value) {
    if (typeof value === "string") {
      let text = value;
      const forms = [ ...known ].filter(Boolean).flatMap((password) => {
        const address = encodeURIComponent(password);
        return [ password, address, address.replaceAll("%20", "+"), new URLSearchParams({ p: password }).toString().slice(2), JSON.stringify(password).slice(1, -1) ];
      });
      for (const form of forms.sort((a, b) => b.length - a.length)) text = text.replaceAll(form, "(hidden)");
      return text;
    }
    if (Array.isArray(value)) return value.map(scrub);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([ name, inner ]) => [ name, scrub(inner) ]));
    return value;
  }

  return { get, save, list, remove, removeAll, scrub };
})();

globalThis.AquamarineLogins = AquamarineLogins;
