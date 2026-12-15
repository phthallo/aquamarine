// Obsidian's image size: `|300` or `|300x200` after the alt text of
// `![a dog|300](x.png)`, or the alias of `![[x.png|300]]`, which may be the
// size alone (`bare`). A bar escaped for a table cell counts as a bar.
const SIZE = /^(?:([\s\S]*?)\\?\|)?[ \t]*(\d{1,5})(?:x(\d{1,5}))?[ \t]*$/;

export interface ImageSize { alt: string; width: number; height: number | null }

export function imageSize(text: string, bare: boolean): ImageSize | null {
  const m = SIZE.exec(text);
  if (!m || (m[1] == null && !bare) || !Number(m[2])) return null;
  return { alt: m[1] ?? "", width: Number(m[2]), height: m[3] ? Number(m[3]) : null };
}

export const sizeText = (width: number, height: number | null) => `${width}${height ? `x${height}` : ""}`;

// The embed `raw`, such as `![[photo.png|a dog|300]]`, with its size set to
// `width`, or taken away for null. A bar escaped for a table cell stays
// escaped.
export function embedWithWidth(raw: string, width: number | null) {
  const m = /^!\[\[([\s\S]*)\]\]$/.exec(raw);
  if (!m) return raw;
  const bar = m[1].includes("\\|") ? "\\|" : "|";
  const parts = m[1].split(/\\?\|/);
  if (parts.length > 1 && imageSize(parts[parts.length - 1], true)) parts.pop();
  if (width) parts.push(String(width));
  return `![[${parts.join(bar)}]]`;
}
