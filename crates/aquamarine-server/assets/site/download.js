// Guesses the visitor's system. On /download it shows that system's block
// in place of the Linux one; the table of every build stays as it is.
// Unknown systems keep the Linux block.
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

  const android = os === "mobile" && /Android/i.test(both);
  if (os === "linux") return;
  const block = (android && document.querySelector('[data-os="android"]')) || (os && document.querySelector(`[data-os="${os}"]`));
  if (!block) return;
  for (const other of document.querySelectorAll("[data-os]")) other.hidden = other !== block;
})();
