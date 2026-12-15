// The files the service worker keeps at install, read from Vite's build
// manifest (dist/.vite/manifest.json): the entry's script, every chunk it
// imports now or loads later, and their CSS, WebAssembly and other files.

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
  return [...files].sort();
}
