// "Record sound" in the write box: the microphone into a file, with the
// browser's own MediaRecorder.
import { createSignal } from "solid-js";
import { LIMITS } from "./capture_kinds";
import { notice } from "./notify";

// The first one plays in the most browsers.
const TYPES = [
  { type: "audio/mp4;codecs=mp4a.40.2", ending: "m4a" },
  { type: "audio/webm;codecs=opus", ending: "webm" },
  { type: "audio/ogg;codecs=opus", ending: "ogg" }
];
// How far under the limit of a file it stops, for what the recorder still holds.
const ROOM = 256 * 1024;

const format = () => (typeof MediaRecorder === "undefined" ? undefined : TYPES.find((t) => MediaRecorder.isTypeSupported(t.type)));

export const canRecordSound = () => !!navigator.mediaDevices?.getUserMedia && !!format();

const pad = (n: number) => String(n).padStart(2, "0");

export function createRecorder() {
  // How long it has recorded; null while it doesn't.
  const [seconds, setSeconds] = createSignal<number | null>(null);
  let stopNow: (() => void) | null = null;

  // `save` gets what was recorded, whatever ended it. `recordings` lists it
  // until then.
  async function start(save: (file: File) => void, recordings: Set<string>) {
    if (stopNow) return;
    let left = false;
    stopNow = () => { left = true; };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      stopNow = null;
      const why = (e as DOMException).name;
      if (!left) notice({ kind: "failed", text: why === "NotAllowedError" ? "Microphone access is off" : why === "NotFoundError" ? "No microphone found" : "Couldn't record. Try again." });
      return;
    }
    const release = () => { for (const track of stream.getTracks()) track.stop(); };
    if (left) {
      stopNow = null;
      return release();
    }
    const { type, ending } = format()!;
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, { mimeType: type });
      recorder.start(1000);
    } catch {
      stopNow = null;
      release();
      return notice({ kind: "failed", text: "Couldn't record. Try again." });
    }
    const id = crypto.randomUUID();
    recordings.add(id);
    const parts: Blob[] = [];
    let size = 0;
    const now = new Date();
    const began = performance.now();
    const timer = setInterval(() => setSeconds((performance.now() - began) / 1000), 1000);
    const stop = () => {
      if (recorder.state !== "inactive") recorder.stop();
      release();
    };
    recorder.ondataavailable = ({ data }) => {
      if (!data.size) return;
      parts.push(data);
      size += data.size;
      if (size >= LIMITS.each - ROOM) stop();
    };
    // Also after an error, and when the microphone is unplugged.
    recorder.onstop = () => {
      clearInterval(timer);
      release();
      setSeconds(null);
      stopNow = null;
      const stamp = `${now.getFullYear()}${[now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join("")}`;
      if (parts.length) save(new File(parts, `Recording ${stamp}.${ending}`, { type: type.split(";")[0]! }));
      recordings.delete(id);
    };
    stopNow = stop;
    setSeconds(0);
  }

  return { seconds, start, stop: () => stopNow?.() };
}
