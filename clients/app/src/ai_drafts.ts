import { createSignal, type Signal } from "solid-js";

// What is typed to each AI conversation and not sent, by thread. Its card and
// the AI chat widget share it, so it moves with the conversation and is kept
// while the widget is closed.
const drafts = new Map<string, Signal<string>>();

export function draftOf(id: string) {
  if (!drafts.has(id)) drafts.set(id, createSignal(""));
  return drafts.get(id)!;
}
export const hasDraft = (id: string) => !!drafts.get(id)?.[0]().trim();
export const dropDraft = (id: string) => void drafts.delete(id);
export const clearDrafts = () => drafts.clear();
