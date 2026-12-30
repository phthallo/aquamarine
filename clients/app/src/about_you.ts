// What the card of a question about the member does (screens/needs_you.tsx),
// loaded once there is one to answer.
import { ApiError } from "./api";
import type { Nav } from "./screens/shell";
import { dropRemoteQuestion, refreshNeeds, typedReplies, type AskedAbout, type Saved, type Unsaved } from "./needs";
import { openRecord } from "./screens/open_reference";
import type { Store } from "./store";

export async function answerAbout(store: Store, id: string, text: string): Promise<Saved | Unsaved> {
  const path = `/member_questions/${id}/answer`;
  try {
    const { saved_to } = await store.api.post<{ saved_to: string | null }>(path, { text });
    dropRemoteQuestion(id);
    return { text: saved_to ? `Saved to ${saved_to}` : "Saved", undo: async () => { await store.api.delete<null>(path); await refreshNeeds(store); } };
  } catch (e) {
    if (e instanceof ApiError && e.data?.code === "no_room") return { text, why: e.data.error, page: e.data.page };
    // Answered on another device, or what it was about was deleted.
    if (e instanceof ApiError && !e.unreachable) {
      const typed = typedReplies.get(id);
      if (typed && e.status === 409) typed.why = e.message;
      void refreshNeeds(store);
    }
    throw e;
  }
}

export function openAbout(store: Store, nav: Pick<Nav, "go">, { ref }: AskedAbout) {
  const slash = ref.indexOf("/");
  openRecord(store, nav, ref.slice(0, slash), ref.slice(slash + 1));
}
