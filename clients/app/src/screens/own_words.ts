// A name in a line of the app's own words, which may come from an agent: in
// quotes, on one line and not too long.
export function quoted(text: string) {
  const line = [...text.trim().replace(/\s+/g, " ")];
  return `“${line.length > 60 ? `${line.slice(0, 57).join("")}...` : line.join("")}”`;
}
