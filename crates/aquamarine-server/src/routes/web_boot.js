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
      if (/^last_person:/.test(key) || known || (key === "held_writes" && theirs)) return;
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
