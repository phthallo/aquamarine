import { afterEach, describe, expect, it, vi } from "vitest";
import { annotateImage, annotationCanvas } from "../src/canvas/annotate";
import { serializeCanvas } from "../src/canvas/model";
import type { Store } from "../src/store";
import type { Attachment } from "../src/attachments";

const photo = { id: "att-1", name: "Photo.png", content_type: "image/png", size: 10 } as Attachment;
const canvasPage = (id: string, file: string, extra: Record<string, unknown> = {}) =>
  [id, { id, kind: "canvas", title: "Anything", body: serializeCanvas(annotationCanvas(file, 800, 600)), ...extra }] as const;

function store(pages: (readonly [string, object])[]) {
  let made = 0;
  const createPage = vi.fn(() => ({ id: `new-${++made}` }));
  const s = { pages: new Map(pages), attachments: { bytes: async () => new Uint8Array([1]) }, createPage } as unknown as Store;
  return { s, createPage };
}

afterEach(() => vi.unstubAllGlobals());

describe("annotate an image", () => {
  it("reopens the canvas already drawn over the image, whatever its title, before making a new one", async () => {
    vi.stubGlobal("createImageBitmap", async () => ({ width: 800, height: 600, close() {} }));
    const { s, createPage } = store([
      canvasPage("other", "Other.png"),
      canvasPage("old", "photo.png", { archived_at: "2026-12-01T00:00:00Z" }),
      canvasPage("mine", "Photo.png"),
      ["note", { id: "note", kind: "page", title: "Photo annotated", body: "text" }]
    ]);
    expect(await annotateImage(s, photo)).toBe("mine");
    expect(createPage).not.toHaveBeenCalled();
  });

  it("makes one canvas when none is drawn over the image", async () => {
    vi.stubGlobal("createImageBitmap", async () => ({ width: 800, height: 600, close() {} }));
    const { s, createPage } = store([canvasPage("other", "Other.png"), canvasPage("old", "Photo.png", { archived_at: "2026-12-01T00:00:00Z" })]);
    expect(await annotateImage(s, photo)).toBe("new-1");
    expect(createPage).toHaveBeenCalledWith("Photo annotated", expect.stringContaining('"file":"Photo.png"'), null, "canvas");
  });
});
