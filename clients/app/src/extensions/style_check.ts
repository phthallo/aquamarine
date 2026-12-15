// Checks the CSS an extension passes to `ui.style` before its frames get it.
// Every selector names one of the extension's own classes, so toolkit and
// app classes change only inside its own markup. The sheet may not load
// anything, and may read the app's tokens but not set them.

export const STYLE_LIMIT = 32 * 1024;
const GROUPS = /^@(media|supports|container)\b/;

// The class prefixes an extension owns: its id, and its id without a final
// "s", so recipes owns recipe-*.
export function stylePrefixes(id: string) {
  return [...new Set([id, id.replace(/s$/, "")])].map((p) => `${p}-`);
}

// Splits at top-level occurrences of `at`, leaving (…) and […] whole.
function splitTop(text: string, at: RegExp) {
  const out: string[] = [];
  let depth = 0, part = "";
  for (const c of text) {
    if (c === "(" || c === "[") depth++;
    if (c === ")" || c === "]") depth--;
    if (depth === 0 && at.test(c)) { out.push(part); part = ""; } else part += c;
  }
  return [...out, part].map((s) => s.trim()).filter(Boolean);
}

function checkSelector(selector: string, own: RegExp) {
  if (/:root\b|(^|[\s>+~(,])(html|body)\b/i.test(selector)) throw new Error(`ui.style may not style the page itself: ${selector}`);
  if (!own.test(selector)) throw new Error(`ui.style rules must name one of the extension's own classes: ${selector}`);
}

function checkDeclarations(body: string, prefixes: string[]) {
  for (const declaration of body.split(";")) {
    const property = declaration.split(":")[0].trim();
    if (property.startsWith("--") && !prefixes.some((p) => property.startsWith(`--${p}`))) {
      throw new Error(`ui.style may read the app's tokens but not set them: ${property}`);
    }
  }
}

export function extensionStyle(id: string, css: unknown): string {
  if (typeof css !== "string") throw new Error("ui.style needs CSS text");
  if (css.length > STYLE_LIMIT) throw new Error(`ui.style takes at most ${STYLE_LIMIT / 1024} KB of CSS`);
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  if (/@import|@font-face|@namespace|url\s*\(|image-set\s*\(|\\/i.test(text)) {
    throw new Error("ui.style refuses @import, @font-face, url() and escapes, so a sheet cannot load anything");
  }
  const prefixes = stylePrefixes(id);
  const own = new RegExp(`\\.(${prefixes.map((p) => p.replace(/[-]/g, "\\-")).join("|")})[\\w-]+`);
  // Walks the blocks: a prelude before `{` is a group at-rule or a selector
  // list; a selector's block holds declarations and no further blocks.
  let depth = 0, inRule = false, chunk = "";
  for (const c of text) {
    if (c === "{") {
      const prelude = chunk.trim();
      chunk = "";
      if (inRule) throw new Error("ui.style does not take nested rules");
      if (prelude.startsWith("@")) {
        if (!GROUPS.test(prelude)) throw new Error(`ui.style takes only @media, @supports and @container: ${prelude}`);
      } else {
        for (const selector of splitTop(prelude, /,/)) checkSelector(selector, own);
        inRule = true;
      }
      depth++;
    } else if (c === "}") {
      if (depth === 0) throw new Error("ui.style has an unmatched }");
      if (inRule) checkDeclarations(chunk, prefixes);
      else if (chunk.trim()) throw new Error("ui.style has declarations outside a rule");
      inRule = false;
      chunk = "";
      depth--;
    } else chunk += c;
  }
  if (depth !== 0) throw new Error("ui.style has an unclosed {");
  if (chunk.trim()) throw new Error("ui.style has text outside a rule");
  return text;
}
