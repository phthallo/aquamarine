interface ImportMetaEnv {
  // The hosted server the first screen offers. Release builds of the desktop
  // app set it; the web build is opened from its own server and leaves it out.
  readonly VITE_DEFAULT_SERVER?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
