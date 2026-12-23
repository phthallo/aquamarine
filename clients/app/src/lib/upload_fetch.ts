export interface UploadInit extends RequestInit { progress?: ((part: number) => void) | undefined }

// `fetch` for a request that reports how much of its body is sent, from 0 to
// 1, which only XMLHttpRequest can. It rejects where `fetch` does.
export function uploadFetch(url: string, { method = "GET", headers, body, signal, progress }: UploadInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    const aborted = () => new DOMException("The upload was stopped.", "AbortError");
    if (signal?.aborted) return reject(aborted());
    const request = new XMLHttpRequest();
    const stop = () => request.abort();
    request.open(method, url);
    new Headers(headers).forEach((value, name) => request.setRequestHeader(name, value));
    request.responseType = "arraybuffer";
    request.upload.onprogress = (e) => { if (e.lengthComputable && e.total) progress?.(e.loaded / e.total); };
    request.onload = () => {
      const answered = new Headers();
      for (const line of request.getAllResponseHeaders().trim().split(/\r?\n/)) {
        const colon = line.indexOf(":");
        if (colon > 0) answered.append(line.slice(0, colon), line.slice(colon + 1).trim());
      }
      // Response refuses even an empty body for these.
      const bare = [204, 205, 304].includes(request.status);
      resolve(new Response(bare ? null : request.response as ArrayBuffer, { status: request.status, statusText: request.statusText, headers: answered }));
    };
    request.onerror = () => reject(new TypeError("Failed to fetch"));
    request.onabort = () => reject(aborted());
    request.onloadend = () => signal?.removeEventListener("abort", stop);
    signal?.addEventListener("abort", stop);
    request.send(body as XMLHttpRequestBodyInit);
  });
}
