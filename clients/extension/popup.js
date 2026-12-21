const $ = (id) => document.getElementById(id);

async function init() {
  const settings = await AquamarineApi.settings();
  if (!settings.server || (!settings.token && !settings.signedOut)) {
    $("connect").hidden = false;
    $("open-options").addEventListener("click", () => ext.runtime.openOptionsPage());
    return;
  }
  $("app").hidden = false;
  $("sign-in").addEventListener("click", (event) => {
    event.preventDefault();
    ext.runtime.openOptionsPage();
  });
  $("open").href = settings.server;

  const stored = await ext.storage.local.get([ "today", "me" ]);
  if (stored.me) AquamarineApi.applyPreferences(document.documentElement, stored.me.account?.preferences);
  if (stored.today) renderToday(stored.today);

  refresh();

  $("capture").addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = $("text").value.trim();
    if (!text) return;
    await withStatus("Adding", async () => {
      const result = await AquamarineApi.capture(text);
      $("text").value = "";
      if (!result) return queued();
      const n = result.tasks.length;
      return n === 1 ? "Added" : `Added ${n}`;
    });
    refresh();
  });

  $("save-page").addEventListener("click", async () => {
    const [ tab ] = await ext.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url) return;
    await withStatus("Saving", async () => {
      return (await AquamarineApi.createTask({ title: (tab.title || tab.url).slice(0, 300), notes: tab.url })) ? "Saved" : queued();
    });
    refresh();
  });

  // The server reads the page and saves its article as a note in Clippings.
  $("clip-page").addEventListener("click", async () => {
    const [ tab ] = await ext.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url) return;
    await withStatus("Clipping", async () => {
      try {
        const clipped = await AquamarineApi.clip(tab.url);
        return clipped ? "Saved to Clippings" : queued();
      } catch (e) {
        // A token from before clipping has no write:notes.
        if (e.status !== 403) throw e;
        throw Object.assign(new Error("This sign-in can't clip pages."), { signIn: true });
      }
    });
  });
}

async function queued() {
  return (await AquamarineApi.settings()).signedOut
    ? "Signed out. Saved here; it sends after you sign in."
    : "The server is not answering. Saved here; it sends when the server is back.";
}

async function refresh() {
  try {
    const [ me, today ] = await Promise.all([ AquamarineApi.me(), AquamarineApi.today() ]);
    AquamarineApi.applyPreferences(document.documentElement, me.account?.preferences);
    await AquamarineApi.save({ me, today });
    $("open").href = `${(await AquamarineApi.settings()).server}/${me.account.id}/app/today`;
    renderToday(today);
    await AquamarineApi.showCount(today);
    setStatus("", "");
    if (await AquamarineApi.waiting()) ext.runtime.sendMessage({ type: "sync" }).catch(() => {});
  } catch (e) {
    const waiting = await AquamarineApi.waiting();
    setStatus(waiting ? `${describe(e)}. ${waiting === 1 ? "1 capture waits" : `${waiting} captures wait`} to be sent.` : describe(e), "error");
  }
}

function renderToday(today) {
  const list = $("today");
  list.replaceChildren();
  const items = [ ...today.overdue.map((t) => [ t, "overdue" ]), ...today.scheduled.map((t) => [ t, "" ]), ...today.due.map((t) => [ t, "" ]) ];
  const seen = new Set();
  for (const [ task, kind ] of items) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    const li = document.createElement("li");
    li.className = [ kind, task.status === "done" ? "done" : "" ].join(" ").trim();
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = task.status === "done";
    box.setAttribute("aria-label", `Done: ${task.title}`);
    box.addEventListener("change", async () => {
      li.classList.toggle("done", box.checked);
      try {
        await (box.checked ? AquamarineApi.complete(task.id) : AquamarineApi.reopen(task.id));
      } catch (e) {
        box.checked = !box.checked;
        li.classList.toggle("done", box.checked);
        setStatus(describe(e), "error");
        return;
      }
      // Only the toolbar icon: redrawing the list would undo ticks still on their way.
      AquamarineApi.today().then((today) => AquamarineApi.showCount(today)).catch(() => {});
    });
    const title = document.createElement("span");
    title.className = "title";
    title.textContent = task.title;
    const time = document.createElement("span");
    time.className = "time";
    time.textContent = kind === "overdue" ? "overdue" : task.scheduled_at ? formatTime(task.scheduled_at) : "";
    li.append(box, title, time);
    list.append(li);
  }
  $("today-empty").hidden = items.length > 0;
}

function formatTime(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

async function withStatus(working, fn) {
  setStatus(working, "");
  try {
    setStatus(await fn(), "ok");
  } catch (e) {
    setStatus(describe(e), "error", e.signIn);
  }
}

function setStatus(text, kind, signIn = false) {
  $("status").textContent = text;
  $("status").className = kind;
  AquamarineApi.settings().then(({ signedOut }) => { $("sign-in").hidden = !(signedOut || signIn); });
}

const describe = (error) => AquamarineApi.describe(error);

init();
