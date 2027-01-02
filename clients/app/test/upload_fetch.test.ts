import { describe, it, expect, afterEach, onTestFinished, vi } from "vitest";
import { ApiError } from "../src/api";
import { Store } from "../src/store";
import { memoryStorage } from "./fake_server.js";

// The browser's side of an upload, answered by the test.
class FakeRequest {
  static last: FakeRequest;
  upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
  headers: Record<string, string> = {};
  status = 0;
  statusText = "";
  responseType = "";
  response: ArrayBuffer | null = null;
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  onloadend?: () => void;
  method = "";
  url = "";
  constructor() { FakeRequest.last = this; }
  open(method: string, url: string) { this.method = method; this.url = url; }
  setRequestHeader(name: string, value: string) { this.headers[name.toLowerCase()] = value; }
  getAllResponseHeaders() { return "content-type: application/json\r\nx-request-id: r1\r\n"; }
  send() {}
  abort() { this.onabort?.(); this.onloadend?.(); }
  answer(status: number, body: unknown) {
    this.status = status;
    this.response = new TextEncoder().encode(JSON.stringify(body)).buffer as ArrayBuffer;
    this.onload?.();
    this.onloadend?.();
  }
  lose() { this.onerror?.(); this.onloadend?.(); }
}

afterEach(() => vi.unstubAllGlobals());

// Through a store without a fetch of its own, as the app runs.
function upload(watch: { progress?: (part: number) => void; signal?: AbortSignal }) {
  vi.stubGlobal("XMLHttpRequest", FakeRequest);
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }));
  const sent = store.api.uploadAttachment("f1", { name: "a.png" }, new Uint8Array([1, 2]), "image/png", watch);
  return { sent, request: FakeRequest.last };
}

describe("an upload that reports its progress", () => {
  it("sends what fetch would, reports the part sent and answers the record", async () => {
    const parts: number[] = [];
    const { sent, request } = upload({ progress: (part) => parts.push(part) });
    expect([request.method, request.url]).toEqual(["POST", "https://s/api/v1/attachments?id=f1&name=a.png"]);
    expect(request.headers).toMatchObject({ authorization: "Bearer tok", "content-type": "image/png" });
    request.upload.onprogress!({ lengthComputable: true, loaded: 1, total: 2 });
    request.answer(201, { id: "f1", name: "a.png" });
    expect(await sent).toEqual({ id: "f1", name: "a.png" });
    expect(parts).toEqual([0.5]);
  });

  it("fails with the server's reason and status when it refuses", async () => {
    const { sent, request } = upload({ progress: () => {} });
    request.answer(413, { error: "Files can be at most 25 MB" });
    const error = await sent.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 413, message: "Files can be at most 25 MB", unreachable: false });
  });

  it("counts as unreachable when the network fails", async () => {
    const { sent, request } = upload({ progress: () => {} });
    request.lose();
    await expect(sent).rejects.toMatchObject({ unreachable: true });
  });

  it("stops the request when it is called off", async () => {
    const stop = new AbortController();
    const { sent, request } = upload({ progress: () => {}, signal: stop.signal });
    const aborted = vi.spyOn(request, "abort");
    stop.abort();
    await expect(sent).rejects.toBeInstanceOf(ApiError);
    expect(aborted).toHaveBeenCalledOnce();
  });

  it("goes on for as long as the file moves, and stops once it has stood still", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { sent, request } = upload({});
    const ended = vi.fn();
    sent.catch(ended);
    for (let loaded = 1; loaded <= 5; loaded++) {
      await vi.advanceTimersByTimeAsync(200_000);
      request.upload.onprogress!({ lengthComputable: true, loaded, total: 10 });
    }
    expect(ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(ended).toHaveBeenCalledOnce();
  });
});
