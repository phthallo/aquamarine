// Model answers kept on the device by paragraph hash, so a note opened
// again shows what was found without asking the model again. Never used for
// an encrypted workspace: the answers quote the note's text.
import type { AiCheck, AiSuggestion } from "./types";

// A paragraph's answer; `checks` is absent until it was checked for mistakes.
export interface Kept { items: AiSuggestion[]; checks?: AiCheck[] }

export interface AnswerStore {
  // `since` (in ms) leaves out answers kept before it.
  get(hashes: string[], since?: number): Promise<Map<string, Kept>>;
  put(answers: [string, Kept][]): void;
}

// The server's rules for whom to propose as a new person. Rules 1 proposed
// public figures too, and their answers have no number in the key.
export const PERSON_RULES = 2;
