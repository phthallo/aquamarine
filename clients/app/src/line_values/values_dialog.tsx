import { Show, createSignal } from "solid-js";
import { Dialog, DialogContent, DialogTitle, DialogDescription, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { TextField, TextFieldInput, TextFieldLabel } from "~/ui/text-field";
import type { ValuesSpec } from "./ai_values";

// The server's limits.
const MAX_PROMPT = 200;
const MAX_GOAL = 100;

// "Custom…" and "Goal…" in the note's menu: what each line's value is, in
// one line, and an optional goal. Resolves null when dismissed.
export function askValuesSpec(current: ValuesSpec | null, goalOnly: boolean): Promise<ValuesSpec | null> {
  return openDialog<ValuesSpec | null>((close) => {
    const [prompt, setPrompt] = createSignal(current?.preset === "custom" ? current.prompt ?? "" : "");
    const [goal, setGoal] = createSignal(current?.goal ?? "");
    const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
    const ready = () => goalOnly || !!oneLine(prompt());
    const save = () => {
      if (!ready()) return;
      const g = oneLine(goal()) || null;
      close(goalOnly && current ? { ...current, goal: g } : { preset: "custom", prompt: oneLine(prompt()), goal: g });
    };
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(null); }}>
        <DialogContent class="confirm" closeButton={false}>
          <DialogTitle>{goalOnly ? "Goal for this note" : "Values on each line"}</DialogTitle>
          <DialogDescription>The AI estimates a value for each line. Values you confirm are added up.</DialogDescription>
          <form class="stack" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <Show when={!goalOnly}>
              <TextField class="field" value={prompt()} onChange={setPrompt}>
                <TextFieldLabel>What to estimate</TextFieldLabel>
                <TextFieldInput autocomplete="off" maxLength={MAX_PROMPT} placeholder="caffeine in mg" autofocus />
              </TextField>
            </Show>
            <TextField class="field" value={goal()} onChange={setGoal}>
              <TextFieldLabel>Goal (optional)</TextFieldLabel>
              <TextFieldInput autocomplete="off" maxLength={MAX_GOAL} placeholder="400 mg a day" autofocus={goalOnly} />
            </TextField>
            <div class="form-actions">
              <Button type="submit" disabled={!ready()}>Save</Button>
              <Button variant="outline" onClick={() => close(null)}>Cancel</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    );
  });
}
