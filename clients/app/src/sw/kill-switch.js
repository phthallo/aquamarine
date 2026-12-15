// A service worker that retires the web app's own (sw.ts): copied over
// dist/sw.js after a build, it deletes the kept files and unregisters. Not
// built or registered by anything; see docs/server-routes.md.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith("aquamarine-shell-")) await caches.delete(name);
    await self.registration.unregister();
  })());
});
