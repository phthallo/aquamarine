// An extension's main.js as a function of its `aquamarine` (vite.config.ts).
declare module "*?extension" {
  const run: (aquamarine: unknown) => void;
  export default run;
}

interface ImportMetaEnv {
  // The hosted server the first screen offers. Release builds of the desktop
  // app set it; the web build is opened from its own server and leaves it out.
  readonly VITE_DEFAULT_SERVER?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
