// Everything that browser tasks say to the server, as actions.json describes.
// Used by the background script (look) and the Task tab (the rest).
const AquamarineTasks = {
  TASK_ID: /^[A-Za-z0-9_-]{1,64}$/,

  // The site access for an address: without the port, which Firefox does not
  // match, and with and without www.
  patterns(address) {
    const { protocol, hostname } = new URL(address);
    const bare = hostname.replace(/^www\./, "");
    const hosts = /\.[a-z][a-z0-9-]*$/i.test(bare) ? [ bare, `www.${bare}` ] : [ bare ];
    const schemes = protocol === "http:" ? [ "http:", "https:" ] : [ "https:" ];
    return schemes.flatMap((scheme) => hosts.map((host) => `${scheme}//${host}/*`));
  },

  async records() { return (await ext.storage.local.get([ "browserTasks" ])).browserTasks ?? {}; },
  async saveRecord(id, record) {
    await ext.storage.local.set({ browserTasks: { ...await this.records(), [id]: { ...record, at: Date.now() } } });
  },

  // Forgets a task and removes the site access that it asked for. Access from
  // before, access to the member's server and to remembered sites stay.
  async forget(id) {
    const { [id]: record, ...rest } = await this.records();
    if (!record) return;
    const { browserSites = {} } = await ext.storage.local.get([ "browserSites" ]);
    const kept = new Set([ ...record.heldBefore, ...this.patterns(record.server), ...Object.keys(browserSites).flatMap((site) => this.patterns(`http://${site}`)) ]);
    const origins = record.asked.filter((pattern) => !kept.has(pattern));
    if (origins.length) await ext.permissions.remove({ origins }).catch(() => {});
    await ext.storage.local.set({ browserTasks: rest });
  },
  // The server ends a task that was paused for a day.
  async forgetOld() {
    for (const [ id, { at } ] of Object.entries(await this.records())) {
      if (Date.now() - at > 24 * 60 * 60 * 1000) await this.forget(id);
    }
  },

  look(id) { return AquamarineApi.request("GET", `/browser/tasks/${id}`); },
  start(id) {
    return AquamarineApi.request("POST", `/browser/tasks/${id}/start`, { version: 1, extension: ext.runtime.getManifest().version, browser: ext.runtime.getURL("").startsWith("moz") ? "firefox" : "chrome" });
  },
  resume(id, key) { return AquamarineApi.request("GET", `/browser/tasks/${id}/resume`, undefined, { "X-Aquamarine-Task-Key": key }); },

  // Sends messages in order and reads events until `close` or the end of the
  // task. on.event(name, data, id), on.online(true or false), on.over(reason)
  connect(id, key, lastEvent, on) {
    const headers = { "X-Aquamarine-Task-Key": key };
    const waiting = [];
    let last = lastEvent;
    let closed = false;
    let sending = null;
    let abort;

    const pause = (tries) => new Promise((resolve) => setTimeout(resolve, Math.min(30, 2 ** tries) * 1000));
    const lost = (e) => e.message === "unreachable" || e.status >= 500 || e.status === 429;
    const over = (e) => {
      if (closed) return;
      close();
      on.over(e.message === "unauthorized" || e.message === "not_connected" ? "signed_out" : e.status === 410 ? "ended" : "failed");
    };
    function close() {
      closed = true;
      abort?.abort();
    }

    async function flush() {
      for (let tries = 0; waiting.length;) {
        try {
          await AquamarineApi.request("POST", `/browser/tasks/${id}/messages`, waiting[0], headers);
          waiting.shift();
          tries = 0;
        } catch (e) {
          if (lost(e)) {
            await pause(tries += 1);
          } else {
            waiting.length = 0;
            over(e);
          }
        }
      }
      sending = null;
    }

    // Page text can hold a password that the member saved, so it is taken out here.
    function send(type, data = {}) {
      const message = { id: crypto.randomUUID(), type, ...data };
      for (const name of [ "value", "label", "total" ]) if (name in message) message[name] = AquamarineLogins.scrub(message[name]);
      waiting.push(message);
      sending ??= flush();
    }

    function take(block) {
      let name = "message";
      const data = [];
      for (const line of block.split("\n")) {
        const [ , field, value ] = line.match(/^(\w+): ?(.*)$/) ?? [];
        if (field === "event") name = value;
        else if (field === "data") data.push(value);
        else if (field === "id") last = value;
      }
      if (!data.length) return;
      let parsed;
      try { parsed = JSON.parse(data.join("\n")); } catch { return; }
      on.event(name, parsed, last);
    }

    async function listen() {
      for (let tries = 0; !closed; tries += 1) {
        if (tries) await pause(tries);
        if (closed) return;
        abort = new AbortController();
        // The server sends something at least every 25 seconds.
        let timer = setTimeout(() => abort.abort(), 60000);
        try {
          const response = await AquamarineApi.fetch("GET", `/browser/tasks/${id}/events`, { signal: abort.signal, headers: { ...headers, Accept: "text/event-stream", ...(last ? { "Last-Event-ID": last } : {}) } });
          on.online(true);
          tries = 0;
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
          let text = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            clearTimeout(timer);
            timer = setTimeout(() => abort.abort(), 60000);
            text = (text + value).replaceAll("\r\n", "\n");
            const blocks = text.split("\n\n");
            text = blocks.pop();
            for (const block of blocks) if (!closed) take(block);
          }
        } catch (e) {
          if (e.message === "unauthorized" || (e.status && !lost(e))) { over(e); return; }
        } finally {
          clearTimeout(timer);
        }
        if (!closed) on.online(false);
      }
    }

    listen();
    return { send, close };
  }
};

globalThis.AquamarineTasks = AquamarineTasks;
