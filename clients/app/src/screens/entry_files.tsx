import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { Bookmark, Image, X } from "lucide-solid";
import { inMemory, type Attachment } from "../attachments";
import { kindOf } from "../capture_kinds";
import { savesFiles } from "../extensions/hosts";
import { fileSize, namesImage } from "../markdown";
import { attempt } from "../notify";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { Button } from "../ui/button";
import { canFrame, FileFrame, KindIcon } from "../ui/file_frame";
import { IconButton } from "../ui/icon-button";
import { Progress } from "../ui/progress";
import "../styles/entry_files.css";

type Props = { store: Store; nav: Pick<Nav, "page"> };

const open = (props: Props, name: string) => void import("./file_view").then((m) => m.openFile(props.store, name, props.nav));

// What an iPhone's camera makes, which the app shows nowhere.
const isHeic = ({ name, content_type }: Attachment) => /\.heic$/i.test(name) || content_type === "image/heic";

// The files of a journal entry: photos in a row, then the others and the ones
// still going up, one on each line.
export function EntryFiles(props: Props & { names: string[] }) {
  const store = useStore(props.store);
  const [broken, setBroken] = createSignal<string[]>([]);
  const isPhoto = (name: string) => {
    const { attachments } = store();
    return namesImage(name) && !broken().includes(name) && !attachments.uploading(name) && (!attachments.loaded || !!attachments.find(name));
  };
  const photos = () => props.names.filter(isPhoto);
  const lines = () => props.names.filter((n) => !isPhoto(n));
  return (
    <div class="entry-files">
      <Show when={photos().length}>
        <div class="entry-photos">
          <For each={photos()}>{(name) => (
            <button type="button" class="entry-photo" aria-label={`Open ${name}`} title={name} onClick={() => open(props, name)}>
              <Show when={store().attachments.lookup(name)?.url} fallback={<Image size={16} aria-hidden="true" />}>
                {(url) => <img src={url()} alt="" onError={() => setBroken((list) => [...list, name])} />}
              </Show>
            </button>
          )}</For>
        </div>
      </Show>
      <For each={lines()}>{(name) => <Line store={props.store} nav={props.nav} name={name} />}</For>
    </div>
  );
}

function Line(props: Props & { name: string }) {
  const store = useStore(props.store);
  // The same object while its fields change, so read it again on each use.
  const upload = () => store().attachments.uploading(props.name);
  const stored = () => store().attachments.find(props.name);
  const file = createMemo(() => upload()?.file);
  const state = createMemo(() => {
    const u = upload();
    if (!u) return stored() || !store().attachments.loaded ? "stored" : "missing";
    if (u.error == null) return u.waiting ? "waiting" : "sending";
    return u.unsentAt == null ? "failed" : "offline";
  });
  const kind = createMemo(() => kindOf(upload()?.type ?? stored()?.content_type ?? "", props.name));
  const suffix = () => inMemory([upload()].filter((u) => u != null));
  const part = () => upload()?.progress[0]() ?? 0;
  const icon = () => <span class="entry-icon"><KindIcon kind={kind()} /></span>;
  const remove = (e: MouseEvent) => {
    const box = (e.currentTarget as HTMLElement).closest(".today-tray")?.querySelector("textarea");
    const u = upload();
    if (u) props.store.captureChat.removeFile(u);
    // The button is removed, so the keyboard goes on from the write box.
    if (e.detail === 0) box?.focus();
  };
  return (
    <div class="entry-file" data-state={state()}>
      <Show when={canFrame(kind()) && file()} keyed fallback={icon()}>
        {(f) => <FileFrame file={f} kind={kind()} alt="" fallback={icon()} />}
      </Show>
      <span class="entry-file-text">
        <Show when={stored()} fallback={<span class="entry-file-name">{props.name}</span>}>
          <Button variant="link" class="entry-file-name h-auto p-0" onClick={() => open(props, props.name)}>{props.name}</Button>
        </Show>
        <Switch>
          <Match when={state() === "stored"}><Show when={stored()}>{(a) => <span class="entry-file-note">{isHeic(a()) ? "Can't preview HEIC" : fileSize(a().size)}</span>}</Show></Match>
          <Match when={state() === "missing"}><span class="entry-file-note">{store().attachments.complete ? "Not uploaded yet" : "Can't open on this device"}</span></Match>
          <Match when={state() === "waiting"}><span class="entry-file-note">Waiting{suffix()}</span></Match>
          <Match when={state() === "sending"}><span class="entry-file-note">{fileSize(upload()?.size ?? 0)}{suffix()}</span></Match>
          <Match when={state() === "offline"}><span class="entry-file-note">Uploads when online{suffix()}</span></Match>
          <Match when={state() === "failed"}><span class="entry-file-note error">Not uploaded: {upload()?.error}{suffix()}</span></Match>
        </Switch>
      </span>
      <Show when={state() === "sending"}><Progress label={`Uploading ${props.name}`} value={Math.round(part() * 100)} max={100} /></Show>
      <Switch>
        <Match when={state() === "failed"}>
          <span class="entry-file-actions">
            <Show when={!upload()?.refused}><Button variant="link" size="sm" class="h-auto p-0" onClick={() => { const u = upload(); if (u) props.store.attachments.retry(u.id); }}>Try again</Button></Show>
            <Button variant="link" size="sm" class="h-auto p-0" aria-label={`Remove ${props.name}`} onClick={remove}>Remove</Button>
          </span>
        </Match>
        <Match when={stored() && savesFiles(props.store)}>
          <IconButton label={`Add ${props.name} to Saved`} onClick={() => void attempt(async () => (await import("../saved_files")).saveFile(props.store, props.name))}><Bookmark size={16} aria-hidden="true" /></IconButton>
        </Match>
        <Match when={upload()}><IconButton size="sm" label={`Remove ${props.name}`} onClick={remove}><X size={16} aria-hidden="true" /></IconButton></Match>
      </Switch>
    </div>
  );
}
