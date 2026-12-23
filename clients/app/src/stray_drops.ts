// A file dropped where nothing takes it would open in the app's place. An
// editor takes a drop without cancelling the drag over it, so there only the
// pointer's "not here" is left out. A file field takes its own.
export function catchStrayDrops() {
  const caught = (e: DragEvent) => {
    const at = e.target instanceof Element ? e.target : null;
    if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files") || at?.closest('input[type="file"]')) return;
    e.preventDefault();
    if (e.type === "dragover" && !at?.closest('[contenteditable="true"]')) e.dataTransfer.dropEffect = "none";
  };
  window.addEventListener("dragover", caught);
  window.addEventListener("drop", caught);
}
