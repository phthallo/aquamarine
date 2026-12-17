import { describe, expect, it } from "vitest";
import { canvasProblem, parseCanvas, serializeCanvas } from "../src/canvas/model";

const node = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "text", text: id, x: 0, y: 0, width: 200, height: 100, ...extra });
const body = (value: unknown) => JSON.stringify(value);

describe("canvas model", () => {
  it("reads back an Obsidian-saved canvas as the same text, with node types and fields it does not know kept", () => {
    // As Obsidian 1.15.1 writes a file: tabs, and an object or array of only
    // plain values on one line.
    const file = [
      "{",
      '\t"nodes":[',
      '\t\t{"id":"a","type":"text","text":"Hello\\nthere","x":-40,"y":0,"width":250,"height":60,"color":"4","x_plugin":true},',
      '\t\t{"id":"b","type":"file","file":"Work/Plan.md","subpath":"#Goals","x":300,"y":0,"width":400,"height":400},',
      "\t\t{",
      '\t\t\t"id":"g",',
      '\t\t\t"type":"group",',
      '\t\t\t"x":-60,',
      '\t\t\t"meta":{"by":"plugin"},',
      '\t\t\t"y":-20,',
      '\t\t\t"width":800,',
      '\t\t\t"height":500',
      "\t\t},",
      '\t\t{"id":"s","type":"sticker","emoji":"star","x":0,"y":0,"width":40,"height":40}',
      "\t],",
      '\t"edges":[',
      '\t\t{"id":"e","fromNode":"a","fromSide":"right","toNode":"b","toSide":"left","label":"see"}',
      "\t],",
      '\t"x_aquamarine_ink":[',
      "\t\t{",
      '\t\t\t"id":"s1",',
      '\t\t\t"points":[0,0,0.5,1.5]',
      "\t\t}",
      "\t],",
      '\t"metadata":{',
      '\t\t"version":"1.0-1.0",',
      '\t\t"frontmatter":{}',
      "\t}",
      "}"
    ].join("\n");
    const canvas = parseCanvas(file)!;
    expect(canvas.nodes[2].meta).toEqual({ by: "plugin" });
    expect(canvas.nodes[3]).toMatchObject({ type: "sticker", emoji: "star" });
    expect(serializeCanvas(canvas)).toBe(file);
  });

  it("reads an empty body as an empty canvas", () => {
    expect(canvasProblem("")).toBeNull();
    expect(parseCanvas("")).toEqual({ nodes: [], edges: [] });
    expect(parseCanvas("{}")).toEqual({ nodes: [], edges: [] });
  });

  // The server's refusals (routes/pages/canvas.rs), word for word, so a
  // file from the folder that the server would refuse never leaves the device.
  it.each([
    ["not JSON", "{", "is not a JSON object"],
    ["a list", "[]", "is not a JSON object"],
    ["a NUL in a value", body({ nodes: [node("a", { text: "x\0" })] }), "holds a NUL character"],
    ["a NUL after a backslash", body({ nodes: [node("a", { text: "x\\\0" })] }), "holds a NUL character"],
    ["nodes not a list", body({ nodes: {} }), "has nodes that is not a list"],
    ["edges not a list", body({ edges: "x" }), "has edges that is not a list"],
    ["too many nodes", body({ nodes: Array.from({ length: 5001 }, (_, i) => node(`n${i}`)) }), "has more than 5000 nodes"],
    ["a node that is not an object", body({ nodes: [1] }), "node 1 is not an object"],
    ["a node with no id", body({ nodes: [node("")] }), "node 1 has no id"],
    ["two nodes with one id", body({ nodes: [node("a"), node("a")] }), 'node 2 repeats the id "a"'],
    ["a node with no type", body({ nodes: [node("a", { type: "" })] }), "node 1 has no type"],
    ["a plugin's node with no width", body({ nodes: [{ id: "a", type: "sticker", x: 0, y: 0, height: 5 }] }), "node 1 has no whole-number width"],
    ["a fractional x", body({ nodes: [node("a", { x: 1.5 })] }), "node 1 has no whole-number x"],
    ["no height", body({ nodes: [node("a", { height: null })] }), "node 1 has no whole-number height"],
    ["a text card with no text", body({ nodes: [node("a", { text: 3 })] }), "node 1 has no text"],
    ["a file card with no file", body({ nodes: [node("a", { type: "file" })] }), "node 1 has no file"],
    ["a link card with no url", body({ nodes: [node("a", { type: "link" })] }), "node 1 has no url"],
    ["an edge with a node's id", body({ nodes: [node("a")], edges: [{ id: "a", fromNode: "a", toNode: "a" }] }), 'edge 1 repeats the id "a"'],
    ["an edge to a missing node", body({ nodes: [node("a")], edges: [{ id: "e", fromNode: "a", toNode: "b" }] }), "edge 1 has a toNode that names no node"],
    ["an unknown side", body({ nodes: [node("a")], edges: [{ id: "e", fromNode: "a", toNode: "a", fromSide: "middle" }] }), "edge 1 has an unknown fromSide"],
    ["an unknown end", body({ nodes: [node("a")], edges: [{ id: "e", fromNode: "a", toNode: "a", toEnd: null }] }), "edge 1 has an unknown toEnd"],
    ["free arrows that are not a list", body({ nodes: [node("a")], x_aquamarine_arrows: {} }), "has x_aquamarine_arrows that is not a list"],
    ["a free arrow with an edge's id", body({ nodes: [node("a")], edges: [{ id: "e", fromNode: "a", toNode: "a" }], x_aquamarine_arrows: [{ id: "e", fromNode: "a", to: [0, 0] }] }), 'free arrow 1 repeats the id "e"'],
    ["a free arrow to a missing node", body({ nodes: [node("a")], x_aquamarine_arrows: [{ id: "f", fromNode: "z", to: [0, 0] }] }), "free arrow 1 has a fromNode that names no node"],
    ["a free arrow to a fractional point", body({ nodes: [node("a")], x_aquamarine_arrows: [{ id: "f", fromNode: "a", to: [0.5, 0] }] }), "free arrow 1 has a to that is not a whole-number point"],
    ["a free arrow end that is both a card and a point", body({ nodes: [node("a")], x_aquamarine_arrows: [{ id: "f", fromNode: "a", from: [0, 0], to: [1, 1] }] }), "free arrow 1 needs one of fromNode and from"],
    ["a free arrow end that is neither", body({ nodes: [node("a")], x_aquamarine_arrows: [{ id: "f", fromNode: "a" }] }), "free arrow 1 needs one of toNode and to"]
  ])("refuses %s as the server does", (_, text, problem) => {
    expect(canvasProblem(text)).toBe(problem);
    expect(parseCanvas(text)).toBeNull();
  });

  it("keeps free arrows through a read and write, as Obsidian keeps the field", () => {
    const text = body({ nodes: [node("a")], edges: [], x_aquamarine_arrows: [{ id: "f", fromNode: "a", to: [40, -12], label: "next" }] });
    const canvas = parseCanvas(text)!;
    expect(JSON.parse(serializeCanvas(canvas)).x_aquamarine_arrows).toEqual([{ id: "f", fromNode: "a", to: [40, -12], label: "next" }]);
  });

  it("takes the typed text \\u0000 as text, not a NUL", () => {
    const typed = body({ nodes: [node("a", { text: "write \\u0000 for NUL" })] });
    expect(canvasProblem(typed)).toBeNull();
    expect((parseCanvas(typed)!.nodes[0] as { text: string }).text).toBe("write \\u0000 for NUL");
  });

  it("counts the 2 MB limit in bytes and takes 1.0 as a whole number", () => {
    const wide = body({ nodes: [node("a", { text: "é".repeat(1024 * 1024) })] });
    expect(wide.length).toBeLessThan(2 * 1024 * 1024);
    expect(canvasProblem(wide)).toBe("is too long (maximum is 2 MB)");
    expect(canvasProblem('{"nodes":[{"id":"a","type":"group","x":1.0,"y":0,"width":10,"height":10}]}')).toBeNull();
  });
});
