import { createSignal } from "solid-js";

// Set by Ctrl+J: the composer it focuses reads its words as a question for
// the AI until they are sent, Escape is pressed, or the answer is closed.
export const [askMode, setAskMode] = createSignal(false);