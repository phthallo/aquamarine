// Measuring only: a stand-in for Anthropic's Messages API on 127.0.0.1. It
// answers POST /v1/messages as an event stream, DELAY_MS (800) after the
// whole request arrived. GET /last answers what the last request held.
import { createServer } from "node:http";
const now = () => Math.round((performance.timeOrigin + performance.now()) * 1000);
const DELAY = Number(process.env.DELAY_MS ?? 800);
let last = null;
createServer((req, res) => {
  if (req.method === "GET") return res.end(JSON.stringify(last));
  const headers = now();
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const received = now();
    const body = Buffer.concat(chunks).toString();
    const record = { headers, received, bytes: Buffer.byteLength(body), body };
    last = record;
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    setTimeout(() => {
      res.writeHead(200, { "content-type": "text/event-stream", "request-id": "req_measure" });
      record.first = now();
      send("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "measure", content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } });
      send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      let i = 0;
      const word = () => {
        if (i < 20) {
          send("content_block_delta", { index: 0, delta: { type: "text_delta", text: `word${i++} ` } });
          return setTimeout(word, 20);
        }
        send("content_block_stop", { index: 0 });
        send("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 20 } });
        send("message_stop", {});
        res.end();
      };
      word();
    }, DELAY);
  });
}).listen(Number(process.env.PROVIDER_PORT ?? 3972), "127.0.0.1", () => console.log("provider up"));
