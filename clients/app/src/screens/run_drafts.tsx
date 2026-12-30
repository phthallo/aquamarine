// Draft notes under an AI answer, and on a draft note itself (plan U5).
// Loaded only when a run made a draft or a draft note is open.
import { For } from "solid-js";
import type { Store } from "../store";
import type { AiRun, Page } from "../types";
import type { Nav } from "./shell";
import { useStore } from "../solid";
import { plainText } from "../markdown";
import { undoNote } from "../notify";
import { DraftCard } from "../ui/draft-card";

// The notes a run made that are still drafts, oldest first.
function draftsOf(store: Store, run: AiRun): Page[] {
  return store.ai.draftIds(run).map((id) => store.pages.get(store.serverId(id))).filter((p): p is Page => !!p?.draft && !p.archived_at);
}

// Keeps a draft as an ordinary note.
async function keepDraftNote(store: Store, page: Page) {
  await store.updatePage(page.id, { draft: false });
  undoNote(`Kept ${page.title || "Untitled"}`, () => store.updatePage(page.id, { draft: true }), () => store.updatePage(page.id, { draft: false }));
}

// Archives a draft; Undo brings it back as a draft.
async function discardDraftNote(store: Store, page: Page) {
  await store.archivePage(page.id);
  undoNote(`Discarded ${page.title || "Untitled"}`, () => store.restorePage(page.id), () => store.archivePage(page.id));
}

function preview(page: Page) {
  return (page.body ?? "").split("\n").map(plainText).filter(Boolean).slice(0, 2).join("\u2003");
}

export function RunDrafts(props: { store: Store; nav: Pick<Nav, "go">; run: AiRun }) {
  const store = useStore(props.store);
  const drafts = () => draftsOf(store(), props.run);
  return (
    <div class="ai-drafts">
      <For each={drafts()}>{(page) => (
        <DraftCard
          title={page.title}
          preview={preview(page)}
          onOpen={() => props.nav.go(`page/${page.id}`)}
          onKeep={() => void keepDraftNote(props.store, page)}
          onDiscard={() => void discardDraftNote(props.store, page)}
        />
      )}</For>
    </div>
  );
}

export function NoteDraft(props: { store: Store; page: Page; onDiscarded: () => void }) {
  return (
    <DraftCard
      bare
      class="note-draft"
      title={props.page.title}
      onKeep={() => void keepDraftNote(props.store, props.page)}
      onDiscard={() => void discardDraftNote(props.store, props.page).then(props.onDiscarded)}
    />
  );
}
