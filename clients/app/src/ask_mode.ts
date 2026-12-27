import { createSignal } from "solid-js";

// Set by Ctrl+J: the composer it focuses reads its words as a question for
// the AI until they are sent, Escape is pressed, or the answer is closed.
export const [askMode, setAskMode] = createSignal(false);

// Set by the shell on a wide window with the AI on: answers show beside
// what they are about (ai_anchored.tsx). Only a question from Today's write box
// is answered above that box, as on a narrow window.
export const [anchoredAsk, setAnchoredAsk] = createSignal(false);

// Set as a conversation opens in the AI chat widget, which then focuses its
// box once and clears this.
export const [chatFocus, setChatFocus] = createSignal(false);