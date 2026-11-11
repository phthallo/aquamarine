onmessage = function (e) {
  if (e.source !== parent || !e.data || !e.ports[0]) return;
  var port = e.ports[0];
  if (e.data.t === "view") {
    onmessage = null;
    window.framePort = port;
    var script = document.createElement("script");
    script.src = URL.createObjectURL(new Blob([e.data.source], { type: "text/javascript" }));
    document.head.appendChild(script);
    return;
  }
  if (e.data.t !== "boot") return;
  onmessage = null;
  try {
    var url = URL.createObjectURL(new Blob([e.data.source], { type: "text/javascript" }));
    var worker = new Worker(url);
    // WebKit fails the worker's own importScripts of a blob if its script URL is revoked before it runs.
    var release = function () { if (url) { URL.revokeObjectURL(url); url = null; } };
    worker.onmessage = function (m) { release(); port.postMessage(m.data); };
    worker.onerror = function (m) { release(); port.postMessage({ t: "error", message: m.message || "the extension crashed" }); };
    port.onmessage = function (m) { worker.postMessage(m.data); };
  } catch (x) {
    port.postMessage({ t: "error", message: "this app cannot start extensions: " + (x && x.message) });
  }
};
