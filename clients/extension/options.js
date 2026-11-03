const $ = (id) => document.getElementById(id);

async function init() {
  const settings = await AquamarineApi.settings();
  $("server").value = settings.server;
  $("token").value = settings.token;
  if (settings.server && settings.token) await loadAccounts(settings.account);

  $("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const server = $("server").value.trim().replace(/\/+$/, "");
    const token = $("token").value.trim();
    const account = $("account").value;
    setStatus("Connecting");
    try {
      const granted = await ext.permissions.request({ origins: [ `${new URL(server).origin}/*` ] });
      if (!granted) return setStatus("Allow access to the server to continue", "error");
      await AquamarineApi.save({ server, token, account, cursor: 0 });
      const me = await AquamarineApi.me();
      await AquamarineApi.save({ me, account: me.account.id });
      await loadAccounts(me.account.id);
      await ext.runtime.sendMessage({ type: "reschedule" });
      setStatus(`Connected as ${me.user.name}`, "ok");
    } catch (e) {
      setStatus(e.message === "unauthorized" ? "Token rejected" : e.message === "unreachable" ? "Can't reach the server" : e.message, "error");
    }
  });
}

async function loadAccounts(selected) {
  try {
    const me = await AquamarineApi.me();
    AquamarineApi.applyPreferences(document.documentElement, me.account?.preferences);
    const select = $("account");
    select.replaceChildren(...me.accounts.map((a) => {
      const option = document.createElement("option");
      option.value = a.id;
      option.textContent = a.name;
      option.selected = a.id === (selected || me.account.id);
      return option;
    }));
    $("account-label").hidden = me.accounts.length < 2;
    select.addEventListener("change", async () => {
      await AquamarineApi.save({ account: select.value, cursor: 0 });
      await ext.runtime.sendMessage({ type: "reschedule" });
    });
  } catch {}
}

function setStatus(text, kind = "") {
  $("status").textContent = text;
  $("status").className = kind;
}

init();
