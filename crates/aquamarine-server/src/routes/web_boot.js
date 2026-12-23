// During a deploy the old and new server both take requests for about a
// minute, so this page's entry script can be asked of a server that doesn't
// have it. The first failure reloads after a pause; another within a minute
// (chunks.ts shares the mark) leaves the message for the person.
(function () {
  var shown = false;
  window.addEventListener("error", function (e) {
    var script = e.target;
    if (shown || !script || script.tagName !== "SCRIPT" || script.type !== "module") return;
    shown = true;
    var box = document.createElement("div");
    box.setAttribute("role", "alert");
    box.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:inherit;font:15px/1.5 system-ui,sans-serif;text-align:center;padding:30vh 16px 0";
    var text = document.createElement("p");
    text.textContent = "Aquamarine didn't finish loading.";
    var button = document.createElement("button");
    button.type = "button";
    button.textContent = "Reload";
    button.style.cssText = "font:inherit;padding:6px 16px;cursor:pointer";
    button.onclick = function () { location.reload(); };
    box.appendChild(text);
    box.appendChild(button);
    document.body.appendChild(box);
    try {
      var at = Number(sessionStorage.getItem("chunk_reloaded_at")) || 0;
      if (!navigator.onLine || Date.now() - at < 60000) return;
      sessionStorage.setItem("chunk_reloaded_at", String(Date.now()));
      setTimeout(function () { location.reload(); }, 3000);
    } catch (x) {}
  }, true);
})();

(function () {
  var boot = __BOOT__;
  var ls = window.localStorage;
  if (ls.getItem("server") !== boot.server || ls.getItem("token") !== boot.token) {
    var held = null;
    try { held = JSON.parse(ls.getItem("held_writes")).key.split("|"); } catch (e) {}
    var theirs = held && held[0] === boot.server && held[2] === boot.person;
    var keys = [];
    for (var i = 0; i < ls.length; i++) keys.push(ls.key(i));
    keys.forEach(function (key) {
      var outbox = /^outbox:([^|]*\|[^|]*)\|([^|]*)/.exec(key);
      var known = outbox && (outbox[2] !== "?" || ls.getItem("last_person:" + outbox[1]) === boot.person);
      var noted = /^ext_auto_noted:[^:]*:([^:]*):/.exec(key);
      if (/^last_person:/.test(key) || known || (noted && noted[1] === boot.person) || (key === "held_writes" && theirs) || key === "alerts_off") return;
      ls.removeItem(key);
    });
  }
  ls.setItem("server", boot.server);
  ls.setItem("token", boot.token);
  ls.setItem("needs_profile", "false");
  if (boot.flash) window.aquamarineFlash = boot.flash;
  if (ls.getItem("account") !== boot.account) {
    ls.removeItem("snapshot");
    ls.setItem("cursor", "0");
    ls.setItem("account", boot.account);
  }
})();
