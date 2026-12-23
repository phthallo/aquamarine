// Sets --android-top, -right, -bottom and -left on the root element to what
// the phone's own bars cover of the page's edges, for the --safe-* values in
// styles/app/shell.css. MainActivity.kt `Host.insets` measures them in CSS
// pixels and sends the event when they change.
export const INSETS_EVENT = "aquamarine-insets";
const SIDES = ["top", "right", "bottom", "left"] as const;

export function watchAndroidInsets() {
  const update = () => {
    const covered: Partial<Record<(typeof SIDES)[number], number>> = JSON.parse(window.aquamarineAndroid?.insets?.() ?? "{}");
    for (const side of SIDES) document.documentElement.style.setProperty(`--android-${side}`, `${covered[side] ?? 0}px`);
  };
  window.addEventListener(INSETS_EVENT, update);
  update();
}
