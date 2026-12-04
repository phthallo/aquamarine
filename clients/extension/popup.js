const $ = (id) => document.getElementById(id);

async function init() {
  const settings = await AquamarineApi.settings();
  if (!settings.server || !settings.token) {
    $("connect").hidden = false;
    $("open-options").addEventListener("click", () => ext.runtime.openOptionsPage());
    return;
  }
  $("app").hidden = false;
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
      if (!result) return QUEUED;
      const n = result.tasks.length;
      return n === 1 ? "Added" : `Added ${n}`;
    });
    refresh();
  });

  $("save-page").addEventListener("click", async () => {
    const [ tab ] = await ext.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url) return;
    await withStatus("Saving", async () => {
      return (await AquamarineApi.createTask({ title: (tab.title || tab.url).slice(0, 300), notes: tab.url })) ? "Saved" : QUEUED;
    });
    refresh();
  });
}

const QUEUED = "The server is not answering. Saved here; it sends when the server is back.";

async function refresh() {
  try {
    const [ me, today ] = await Promise.all([ AquamarineApi.me(), AquamarineApi.today() ]);
    AquamarineApi.applyPreferences(document.documentElement, me.account?.preferences);
    await AquamarineApi.save({ me, today });
    $("open").href = `${(await AquamarineApi.settings()).server}/${me.account.id}/app/today`;
    renderToday(today);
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
      }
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
    setStatus(describe(e), "error");
  }
}

function setStatus(text, kind) {
  $("status").textContent = text;
  $("status").className = kind;
}

function describe(error) {
  switch (error.message) {
    case "unreachable": return "Can't reach the server";
    case "unauthorized": return "The server rejected the token. Make a new one under Settings, Account.";
    case "not_connected": return "Not connected";
    default: return error.message;
  }
}

init();
