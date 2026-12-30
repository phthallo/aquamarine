// The menu at the start of the write box that adds a file to it. The file
// pickers stay outside the menu, which unmounts when it closes.
import { createEffect, For, on, onCleanup, onMount, Show, type Setter } from "solid-js";
import { AudioLines, Camera, ImagePlus, Paperclip, Plus, Square, Video } from "lucide-solid";
import { setAskMode } from "../ask_mode";
import { newPiece, type Piece } from "../capture_kinds";
import { canRecordSound, createRecorder } from "../record_sound";
import { Button } from "../ui/button";
import { loadPieces } from "../ui/composer";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { mediaLength } from "../ui/file_frame";
import { IconButton } from "../ui/icon-button";

const RECORD_SOUND = "Record sound";

// `keep` adds to the files of the box now open. A recording goes to the box it
// was started in.
export default function FileTools(props: { keep: Setter<Piece[]>; focusBox: () => void }) {
  const tools = [
    { label: "Take photo", icon: Camera, accept: "image/*", capture: "environment" as const },
    // Only phones have `capture`. Elsewhere this would open a list of files.
    ...("capture" in HTMLInputElement.prototype ? [{ label: "Record video", icon: Video, accept: "video/*", capture: "environment" as const }] : []),
    { label: "Choose photo", icon: ImagePlus, accept: "image/*" },
    ...(canRecordSound() ? [{ label: RECORD_SOUND, icon: AudioLines }] : []),
    { label: "Add file", icon: Paperclip }
  ];
  const pickers = new Map<string, HTMLInputElement>();
  const { seconds, start, stop } = createRecorder();
  const add = (keep: Setter<Piece[]>, files: File[]) => {
    setAskMode(false);
    keep((list) => [...list, ...files.map(newPiece)]);
  };
  const record = () => {
    const { keep } = props;
    void start((file) => add(keep, [file]));
  };
  // The person left the box: nothing may listen any more.
  createEffect(on(() => props.keep, stop, { defer: true }));
  const hidden = () => { if (document.hidden) stop(); };
  document.addEventListener("visibilitychange", hidden);
  onCleanup(() => {
    document.removeEventListener("visibilitychange", hidden);
    stop();
  });
  return (<>
    <Show when={seconds() != null} fallback={
      <DropdownMenu onOpenChange={(open) => { if (open) loadPieces(); }}>
        <DropdownMenuTrigger as={IconButton} label="Attach" class="composer-tool"><Plus size={16} aria-hidden="true" /></DropdownMenuTrigger>
        <DropdownMenuContent>
          <For each={tools}>{(t) => (
            <DropdownMenuItem onSelect={() => (t.label === RECORD_SOUND ? record() : pickers.get(t.label)?.click())}><t.icon size={16} aria-hidden="true" />{t.label}</DropdownMenuItem>
          )}</For>
        </DropdownMenuContent>
      </DropdownMenu>
    }>
      <Stop seconds={seconds() ?? 0} onStop={() => { stop(); props.focusBox(); }} />
    </Show>
    <span class="sr-only" role="status">{seconds() != null ? "Recording" : ""}</span>
    <For each={tools.filter((t) => t.label !== RECORD_SOUND)}>{(t) => (
      <input ref={(el) => pickers.set(t.label, el)} type="file" hidden accept={t.accept} capture={t.capture} multiple={!t.capture} aria-label={t.label}
        onChange={(e) => { const files = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; if (files.length) add(props.keep, files); props.focusBox(); }} />
    )}</For>
  </>);
}

function Stop(props: { seconds: number; onStop: () => void }) {
  let button!: HTMLButtonElement;
  // The menu's button, which had the focus, has just gone.
  onMount(() => { if (document.activeElement === document.body) button.focus(); });
  return (
    <span class="record-stop">
      <Button ref={button} size="sm" variant="ghost" aria-label="Stop recording" onClick={() => props.onStop()}><Square size={16} fill="currentColor" aria-hidden="true" />Stop</Button>
      <span>{mediaLength(props.seconds)}</span>
    </span>
  );
}
