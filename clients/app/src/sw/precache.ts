// The files the service worker keeps at install, read from Vite's build
// manifest (dist/.vite/manifest.json): the entry's script, every chunk it
// imports now or loads later, and their CSS, WebAssembly and other files.
// pdf.js and its worker (1.8 MB) are left out, and so is the interpreter of
// simulations (0.5 MB): the worker's fetch handler keeps them once a PDF or a
// simulation first opens, and from then on offline too.

const FIRST_USE = /^assets\/(?:pdf\.(?:worker\.)?min-[^/]+\.m?js|emscripten-module-[^/]+\.wasm)$/;

export interface ManifestChunk {
  file: string;
  imports?: string[];
  dynamicImports?: string[];
  css?: string[];
  assets?: string[];
}

export function precacheList(manifest: Record<string, ManifestChunk>, entry = "index.html"): string[] {
  const files = new Set<string>();
  const seen = new Set<string>();
  const visit = (key: string) => {
    const chunk = manifest[key];
    if (seen.has(key) || !chunk) return;
    seen.add(key);
    files.add(chunk.file);
    for (const file of [...(chunk.css ?? []), ...(chunk.assets ?? [])]) files.add(file);
    for (const next of [...(chunk.imports ?? []), ...(chunk.dynamicImports ?? [])]) visit(next);
  };
  if (!manifest[entry]) throw new Error(`The build manifest has no ${entry}.`);
  visit(entry);
  return [...files].filter((f) => !FIRST_USE.test(f)).sort();
}
