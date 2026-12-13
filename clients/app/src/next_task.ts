// The browser dispatches the click that follows a pointerup or mouseup as a
// separate task, so this runs after it. queueMicrotask would run before it.
export function nextTask(run: () => void): void {
  setTimeout(run, 0);
}
