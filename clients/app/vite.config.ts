import { build as viteBuild, defineConfig } from "vite";
import solid from "vite-plugin-solid";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { Plugin } from "vite";
import { baseStylesFirst, startChunks } from "./start_chunks";
import { precacheList } from "./src/sw/precache";
import { NO_COLOR_MIX, colorMixFallback } from "./src/color_mix_fallback";

const repo = fileURLToPath(new URL("../..", import.meta.url));
const src = fileURLToPath(new URL("./src/", import.meta.url));
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

// The Image workflow and the Dockerfile pass the commit; a checkout asks git.
function gitCommit() {
  if (process.env.AQUAMARINE_GIT_SHA) return process.env.AQUAMARINE_GIT_SHA;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || "dev";
  } catch {
    return "dev";
  }
}
const build = { version, commit: gitCommit().slice(0, 7), built_at: process.env.AQUAMARINE_BUILT_AT || new Date().toISOString() };

// dist/version.json: the server's GET /version reports the build it serves.
function versionFile(): Plugin {
  return {
    name: "version-file",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify(build) });
    }
  };
}

// bin/dev rebuilds without emptying dist, so the running app never loses its
// files mid-build. Assets of the build before last are removed afterwards;
// those of the last one stay for pages still open on it.
function removeStaleAssets(folder = "assets"): Plugin {
  let previous = new Set<string>();
  return {
    name: "remove-stale-assets",
    apply: "build",
    writeBundle(options, bundle) {
      const current = new Set(Object.keys(bundle));
      const dir = join(options.dir!, folder);
      for (const name of readdirSync(dir)) {
        const path = `${folder}/${name}`;
        if (!current.has(path) && !previous.has(path)) rmSync(join(dir, name));
      }
      previous = current;
    }
  };
}

// dist/sw.js, the web app's service worker (src/sw/sw.ts), with the files
// it keeps for offline use, read from the build manifest.
function serviceWorker(): Plugin {
  return {
    name: "service-worker",
    apply: "build",
    writeBundle(options) {
      const dir = options.dir!;
      const manifest = JSON.parse(readFileSync(join(dir, ".vite/manifest.json"), "utf8"));
      const path = join(dir, "sw.js");
      const code = readFileSync(path, "utf8");
      if (!code.includes("__PRECACHE__")) throw new Error("sw.js does not name __PRECACHE__.");
      writeFileSync(path, code.replaceAll("__PRECACHE__", JSON.stringify(precacheList(manifest))));
    }
  };
}

// The app's WebAssembly (src/wasm.ts) is otherwise fetched only once the
// scripts have loaded and run.
function preloadWasm(): Plugin {
  return {
    name: "preload-wasm",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const wasm = Object.keys(ctx.bundle ?? {}).find((f) => /aquamarine_wasm_bg[^/]*\.wasm$/.test(f));
        if (!ctx.filename.endsWith("/index.html") || !wasm) return;
        return [{ tag: "link", attrs: { rel: "preload", href: `./${wasm}`, as: "fetch", type: "application/wasm", crossorigin: "" }, injectTo: "head" }];
      }
    }
  };
}

// A touch leaves :hover on whatever it tapped, so the stylesheets' :hover
// rules only apply where a pointer can hover, as Tailwind's hover: variant
// already does. A selector list is split so its other selectors still apply.
// postcss is Vite's own copy, not a dependency, hence the untyped nodes.
function hoverOnlyWithPointer() {
  return {
    postcssPlugin: "hover-only-with-pointer",
    Once(root: any, { postcss }: any) {
      root.walkRules((rule: any) => {
        if (!rule.selector.includes(":hover")) return;
        for (let p = rule.parent; p; p = p.parent) {
          if (p.type === "atrule" && (p.name === "keyframes" || /\bhover\b/.test(p.params || ""))) return;
        }
        const hover = rule.selectors.filter((s: string) => s.includes(":hover"));
        const media = postcss.atRule({ name: "media", params: "(hover: hover)" });
        if (hover.length === rule.selectors.length) {
          rule.replaceWith(media);
          media.append(rule);
        } else {
          media.append(rule.clone({ selectors: hover }));
          rule.selectors = rule.selectors.filter((s: string) => !s.includes(":hover"));
          rule.after(media);
        }
      });
    }
  };
}
hoverOnlyWithPointer.postcss = true;

// After each rule that uses color-mix(), the same rule with plain colours
// for browsers without it (src/color_mix_fallback.ts). Keyframes can't hold
// @supports, so their flashes go without a colour there. Tailwind writes its
// own fallback rule before an @supports (color: color-mix()) block, taking
// the first colour, which for a 6% ink tint (ui/button.tsx) is solid ink;
// that rule gets the same plain colour instead.
function colorMixFallbacks() {
  return {
    postcssPlugin: "color-mix-fallbacks",
    OnceExit(root: any, { postcss }: any) {
      root.walkRules((rule: any) => {
        const mixed = rule.nodes.filter((n: any) => n.type === "decl" && /color-mix\(/i.test(n.value));
        if (!mixed.length) return;
        const parent = rule.parent;
        if (parent.type === "atrule" && parent.name === "supports" && /^\(color:\s*color-mix/.test(parent.params)) {
          const before = parent.prev();
          if (before?.type !== "rule" || before.selector !== rule.selector) return;
          for (const d of mixed) before.walkDecls(d.prop, (f: any) => { f.value = colorMixFallback(d.prop, d.value); });
          return;
        }
        for (let p = parent; p; p = p.parent) {
          if (p.type === "atrule" && (/keyframes$/.test(p.name) || (p.name === "supports" && p.params.includes("color-mix")))) return;
        }
        const copy = rule.clone({ nodes: [] });
        for (const d of mixed) copy.append(d.clone({ value: colorMixFallback(d.prop, d.value) }));
        rule.after(postcss.atRule({ name: "supports", params: NO_COLOR_MIX }).append(copy));
      });
    }
  };
}
colorMixFallbacks.postcss = true;

// /demo (demo.html, src/demo/) is built after the app by a second build
// into dist/demo-assets. Built together, the two entries would share chunks,
// splitting the app's startup files into more requests.
const DEMO_BUILD = "AQUAMARINE_DEMO_BUILD";
function demoBuild(): Plugin {
  let outDir = "dist";
  return {
    name: "demo-build",
    apply: "build",
    configResolved(config) {
      outDir = config.build.outDir;
    },
    async closeBundle() {
      if (process.env[DEMO_BUILD]) return;
      process.env[DEMO_BUILD] = "1";
      try {
        await viteBuild({ configFile: fileURLToPath(import.meta.url), logLevel: "warn", build: { outDir } });
      } finally {
        delete process.env[DEMO_BUILD];
      }
    }
  };
}

// `main.js?extension`: an extension's classic script as a module whose default
// export runs it, for the demo, whose policy allows no code from text.
function extensionModules(): Plugin {
  const query = "?extension";
  return {
    name: "extension-modules",
    enforce: "pre",
    load(id) {
      if (!id.endsWith(query)) return null;
      const file = id.slice(0, -query.length);
      this.addWatchFile(file);
      return `export default (aquamarine) => {\n${readFileSync(file, "utf8")}\n};`;
    }
  };
}

// lucide-solid's index loads every icon, about 2,300 modules, in each test
// file and dev server page. Imports of named icons go to each icon's own
// module instead, so start_chunks.ts sees which icons startup needs. The
// React keys in the icons' data would end up as attributes on their shapes.
function iconModules(): Plugin {
  const files = new Map<string, string>();
  return {
    name: "icon-modules",
    enforce: "pre",
    buildStart() {
      const index = readFileSync(new URL("./node_modules/lucide-solid/dist/esm/lucide-solid.mjs", import.meta.url), "utf8");
      for (const [, names, file] of index.matchAll(/^export \{(.*)\} from '\.\/icons\/(.+)\.mjs';$/gm)) {
        for (const [, name] of names!.matchAll(/default as (\w+)/g)) files.set(name!, file!);
      }
    },
    transform(code, id) {
      if (/\/lucide-solid\/dist\/source\/icons\//.test(id)) return { code: code.replace(/,\s*key: "\w+"(?=\s*\})/g, ""), map: null };
      if (id.includes("/node_modules/") || !code.includes('"lucide-solid"')) return null;
      return {
        code: code.replace(/^import \{([^}/]*)\} from "lucide-solid"/gm, (whole, list: string) => {
          const names = list.split(",").map((n) => n.trim()).filter((n) => n && !n.startsWith("type "));
          const icons = names.map((n) => n.split(/\s+as\s+/) as [string, string?]);
          if (!icons.every(([name]) => files.has(name))) return whole;
          const lines = "\n".repeat(whole.split("\n").length - 1);
          return icons.map(([name, local = name]) => `import ${local} from "lucide-solid/icons/${files.get(name)}"`).join("; ") + lines;
        }),
        map: null
      };
    }
  };
}

const demo = !!process.env[DEMO_BUILD];
const demoBuildOptions = {
  target: ["es2022", "safari16"],
  outDir: "dist",
  emptyOutDir: false,
  assetsDir: "demo-assets",
  rollupOptions: { input: { demo: fileURLToPath(new URL("./demo.html", import.meta.url)) } }
};

// Tauri serves the built files from dist and runs the dev server on 1420.
export default defineConfig({
  plugins: demo
    ? [extensionModules(), solid(), tailwindcss(), removeStaleAssets("demo-assets")]
    : [extensionModules(), iconModules(), solid(), tailwindcss(), removeStaleAssets(), versionFile(), baseStylesFirst(), preloadWasm(), serviceWorker(), demoBuild()],
  css: { postcss: { plugins: [hoverOnlyWithPointer(), colorMixFallbacks()] } },
  clearScreen: false,
  // Extensions compare their minAppVersion against __APP_VERSION__.
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __APP_COMMIT__: JSON.stringify(build.commit),
    __APP_BUILT_AT__: JSON.stringify(build.built_at)
  },
  // Relative asset paths let one build serve Tauri and the server's web app.
  base: "./",
  resolve: { alias: [{ find: /^~\//, replacement: src }] },
  // `tauri android dev` on a phone sets TAURI_DEV_HOST to this computer's
  // network address, which the phone loads the dev server from.
  server: {
    port: 1420,
    strictPort: true,
    host: process.env.TAURI_DEV_HOST || false,
    ...(process.env.TAURI_DEV_HOST ? { hmr: { protocol: "ws", host: process.env.TAURI_DEV_HOST, port: 1421 } } : {}),
    fs: { allow: [repo] }
  },
  // site.html carries the script tags of the home and docs pages;
  // recovery.html is the desktop's recovery code window. The service worker
  // keeps a fixed name, which the browser checks for a new build.
  build: demo ? demoBuildOptions : {
    target: ["es2022", "safari16"],
    manifest: true,
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL("./index.html", import.meta.url)),
        site: fileURLToPath(new URL("./site.html", import.meta.url)),
        recovery: fileURLToPath(new URL("./recovery.html", import.meta.url)),
        sw: fileURLToPath(new URL("./src/sw/sw.ts", import.meta.url))
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === "sw" ? "sw.js" : "assets/[name]-[hash].js"),
        // Screens load on first visit, which leaves many tiny shared chunks
        // (icons, helpers), each one more request at startup. Rollup merges
        // chunks under this size into others without running code an entry
        // didn't run before. Larger values merge app code into site.html.
        experimentalMinChunkSize: 5_000,
        // dnd.ts loads the touch layer with import(); left to the merge
        // above, it lands in a chunk loaded at startup. Vite's import()
        // helper needs its own chunk, or it joins haptics.ts in "touch". The
        // pen modules that the ink screens share are kept out the same way;
        // solid-js gets its own chunk so it isn't pulled into "pen", and
        // solid-js/store, which only lazy screens use, one apart from it so
        // the merge above doesn't put it in a chunk loaded at startup. The
        // code that merges two canvases is kept out of startup, with the
        // model that startup does load in a chunk of its own. The workflow
        // access lists, which only lazy screens use, are kept out too, and so
        // are the crash reports and the note about extensions that turned on.
        manualChunks: startChunks((id) => /\/src\/ui\/(press|haptics)\.ts$/.test(id) ? "touch" : id.includes("vite/preload-helper") ? "preload"
          : /\/src\/workflow_(access|levels)\.ts$/.test(id) ? "workflow-access"
          : /\/src\/(crash_report|extensions\/auto_enable)\.ts$/.test(id) ? "after-start"
          : /\/src\/canvas\/(merge|arrows)\.ts$/.test(id) ? "canvas-merge" : /\/src\/canvas\/model\.ts$/.test(id) ? "canvas-model"
          : /\/src\/canvas\/(pen_crosshair\.tsx|pen_log\.ts|firmware_ink\.ts)$|\/src\/ink\/pen_input\.ts$/.test(id) ? "pen"
          : /\/node_modules\/.*\/solid-js\/store\/dist\//.test(id) ? "solid-store" : /\/node_modules\/.*\/solid-js\/(web\/)?dist\//.test(id) ? "solid" : undefined)
      }
    }
  },
  test: { include: ["test/**/*.test.{js,ts,tsx}"], environment: "jsdom", setupFiles: ["test/setup.ts"], testTimeout: 15_000 }
});
