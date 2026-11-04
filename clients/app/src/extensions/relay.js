onmessage = function (e) {
  if (e.source !== parent || !e.data || e.data.t !== "boot" || !e.ports[0]) return;
  onmessage = null;
  var port = e.ports[0];
  try {
    var url = URL.createObjectURL(new Blob([e.data.source], { type: "text/javascript" }));
    var worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onmessage = function (m) { port.postMessage(m.data); };
    worker.onerror = function (m) { port.postMessage({ t: "error", message: m.message || "the extension crashed" }); };
    port.onmessage = function (m) { worker.postMessage(m.data); };
  } catch (x) {
    port.postMessage({ t: "error", message: "this app cannot start extensions: " + (x && x.message) });
  }
};
