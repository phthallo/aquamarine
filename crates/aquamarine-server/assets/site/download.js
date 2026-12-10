// Guesses the visitor's system. On /download it shows that system's block
// in place of the Linux one; the table of every build stays as it is. On
// the home page it names Linux on the Download bar, the only system with a
// build so far.
(() => {
  const data = navigator.userAgentData;
  const platform = (data && data.platform) || navigator.platform || "";
  const both = `${navigator.userAgent || ""} ${platform}`;

  const os = (() => {
    // Android reports a Linux platform, and iPads report a Mac one.
    if ((data && data.mobile) || /Android|iPhone|iPad|iPod/i.test(both)) return "mobile";
    if (/^Mac|macOS/i.test(platform)) return navigator.maxTouchPoints > 1 ? "mobile" : "macos";
    if (/^Win/i.test(platform)) return "windows";
    if (/CrOS|Chrome OS/i.test(both)) return null;
    if (/Linux/i.test(platform)) return "linux";
    return null;
  })();

  if (os === "linux") {
    for (const label of document.querySelectorAll("[data-download-label]")) {
      label.textContent = "Download for Linux";
    }
    return;
  }
  const block = os && document.querySelector(`[data-os="${os}"]`);
  if (!block) return;
  for (const other of document.querySelectorAll("[data-os]")) other.hidden = other !== block;
})();
