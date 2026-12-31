// Whether to load the write box's microphone (ui/voice.tsx). Apart from it,
// so that the start-up scripts hold only this check.
import { inTauri } from "./platform";

let on = false;

// The entry of the web app and of the desktop app on Linux, which has its own
// recognition, calls this. The demo and the other apps don't, so they show no
// microphone.
export function startVoice() {
  on = inTauri() || "SpeechRecognition" in window || "webkitSpeechRecognition" in window;
}

export const voiceOn = () => on;
