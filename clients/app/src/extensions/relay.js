onmessage = function (e) {
  if (e.source !== parent || !e.data || e.data.t !== "boot" || !e.ports[0]) return;
  onmessage = null;
  var port = e.ports[0];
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
