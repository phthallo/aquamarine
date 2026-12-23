// Whether to load the write box's microphone (ui/voice.tsx). Apart from it,
// so that the start-up scripts hold only this check.
let on = false;

// The web app's entry calls this. The demo and the desktop and Android apps
// don't, so they show no microphone.
export function startVoice() {
  on = "SpeechRecognition" in window || "webkitSpeechRecognition" in window;
}

export const voiceOn = () => on;
