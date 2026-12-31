import { createSignal } from "solid-js";

// The text size setting's factor, as --text-scale in application.css, for
// code that compares sizes in pixels with text. app.tsx sets it with the look.
const [textScale, setScale] = createSignal(1);
export { textScale };
export const setTextScale = (size: unknown) => setScale(size === "larger" ? 1.3 : size === "large" ? 1.15 : 1);
