// Guesses the visitor's system. On /download it shows that system's block
// in place of the Linux one; the table of every build stays as it is. On
// the home page the download button is rendered for Linux: on Linux it
// links the AppImage, on Android the APK when the release has one, and on
// macOS, Windows and other phones it opens the web app. Unknown systems
// keep the Linux form.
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
  const missing = { macos: "No Mac app yet", windows: "No Windows app yet", mobile: "No phone app yet" };
  for (const cta of document.querySelectorAll("[data-download-cta]")) {
    const bar = cta.querySelector("[data-download-bar]");
    if (os === "linux") {
      bar.href = cta.dataset.appimage;
    } else if (android && cta.dataset.apk) {
      bar.href = cta.dataset.apk;
      cta.querySelector("[data-download-label]").textContent = "Download for Android";
    } else if (missing[os]) {
      bar.href = cta.dataset.webHref;
      cta.querySelector("[data-download-label]").textContent = cta.dataset.webLabel;
      cta.querySelector("[data-download-meta]").textContent = missing[os];
      if (os === "mobile") cta.querySelector("[data-download-other]").remove();
    }
  }

  if (os === "linux") return;
  const block = (android && document.querySelector('[data-os="android"]')) || (os && document.querySelector(`[data-os="${os}"]`));
  if (!block) return;
  for (const other of document.querySelectorAll("[data-os]")) other.hidden = other !== block;
})();
