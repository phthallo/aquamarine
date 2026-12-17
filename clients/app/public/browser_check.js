// Runs before the app's module script and stops the page on a browser too
// old for the app's CSS, which would otherwise show a blank or broken page.
// Plain ES5 on purpose: the browsers it is for can't parse the app's code.
// The three probes are the newest CSS the app's layout can't do without;
// together they pass Chrome 108, Safari 16 and Firefox 121. color-mix() and
// @property have fallbacks (src/color_mix_fallback.ts, Tailwind's own), so
// Chrome 109 on a Supernote runs the app.
(function () {
  var css = window.CSS;
  function supports(a, b) {
    try {
      return !!css && typeof css.supports === "function" && (b === undefined ? css.supports(a) : css.supports(a, b));
    } catch (e) {
      return false;
    }
  }
  var probes = [
    ["selector(:has(a))", supports("selector(:has(a))")],
    ["container-type", supports("container-type", "inline-size")],
    ["dvh", supports("height", "1dvh")]
  ];
  var ok = true;
  for (var i = 0; i < probes.length; i++) ok = ok && probes[i][1];
  if (ok) return;

  var ua = navigator.userAgent;
  var m;
  var current = "";
  if ((m = /Firefox\/(\d+)/.exec(ua))) current = "Firefox " + m[1];
  else if ((m = /Chrome\/(\d+)/.exec(ua))) current = "Chrome " + m[1];
  else if ((m = /Version\/(\d+(?:\.\d+)?).*Safari\//.exec(ua))) current = "Safari " + m[1];

  var app = document.getElementById("app");
  if (!app) return;
  while (app.firstChild) app.removeChild(app.firstChild);
  // Tauri's policy refuses style attributes; properties set from script pass.
  var body = document.body;
  body.style.background = "#fff";
  body.style.color = "#111";
  var box = document.createElement("main");
  box.style.maxWidth = "36em";
  box.style.margin = "0 auto";
  box.style.padding = "32px 16px";
  box.style.fontFamily = "system-ui, sans-serif";
  box.style.lineHeight = "1.5";
  function add(tag, text) {
    var el = document.createElement(tag);
    el.appendChild(document.createTextNode(text));
    box.appendChild(el);
    return el;
  }
  add("h1", "This browser is too old for Aquamarine.").style.fontSize = "1.25em";
  add("p", "It needs Chrome 108, Safari 16 or Firefox 121, or newer" + (current ? "; this one is " + current + "." : "."));
  var details = add("pre", "");
  details.style.background = "#f2f2f2";
  details.style.color = "#111";
  details.style.padding = "12px";
  details.style.whiteSpace = "pre-wrap";
  details.style.wordBreak = "break-all";
  details.style.fontSize = "0.85em";
  var lines = [ua];
  for (var j = 0; j < probes.length; j++) lines.push(probes[j][0] + ": " + (probes[j][1] ? "yes" : "no"));
  details.appendChild(document.createTextNode(lines.join("\n")));
  app.appendChild(box);
  // Stops the parser, so the app's module script (deferred, though Vite
  // puts it in the head) never runs. The load event then never fires.
  if (typeof window.stop === "function") window.stop();
})();
