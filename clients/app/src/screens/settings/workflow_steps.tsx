import { For, Index, Show } from "solid-js";
import type { Store } from "../../store";
import type { WorkflowStep, WorkflowTool } from "../../types";
import { ToolFields, toolArguments, toolValues, type ToolValues } from "./tool_fields";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { ChevronDown, ChevronUp, Plus, X } from "lucide-solid";
import { NEEDS_AI } from "./row";
import { CHECK_WATCHES, type SourcesProblem } from "./workflow_sources";

// The server's limit on a workflow's steps.
export const MAX_STEPS = 8;

// What the last save refused about a step, shown at that step until the next
// edit, or at the tool's argument `key`.
export type StepProblem = SourcesProblem & { step: number; key?: string };

// The step a server's refusal names, or null.
export const refusedStep = (message: string) => Number(/^Step (\d+)\b/.exec(message)?.[1] ?? (message.includes("“What's new”") ? 1 : 0)) || null;

export const StepError = (props: { step: number; text: string | null | undefined }) => (
  <Show when={props.text}><p class="form-error" role="alert" id={`workflow-step-${props.step}-error`}>{props.text}</p></Show>
);

const NOT_AFTER_NEWS = "Can't be used with What's new.";

// A step after the first, as the form holds it.
export type MoreStep = { kind: "ai"; instructions: string } | { kind: "tool"; tool: string; values: ToolValues };

// The form's steps after the first, read from a saved workflow's.
export function moreOf(steps: WorkflowStep[] | null | undefined, tools: WorkflowTool[] | null): MoreStep[] {
  return (steps ?? []).slice(1).map((s) => {
    if (s.kind === "ai") return { kind: "ai", instructions: s.instructions };
    const tool = tools?.find((t) => t.name === s.tool);
    // Until the tools arrive the arguments wait as they were saved.
    return { kind: "tool", tool: s.tool, values: tool ? toolValues(tool, s.arguments) : savedValues(s.arguments) };
  });
}

const savedValues = (args: Record<string, unknown>): ToolValues =>
  Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === "boolean" ? v : typeof v === "string" ? v : JSON.stringify(v)]));

// The steps to send after the first, with the remote servers their tools
// belong to, or what is wrong with the first one that can't be read.
// `afterNews`: step 1 is "What's new".
export function readMore(more: MoreStep[], tools: WorkflowTool[] | null, afterNews: boolean): { steps: WorkflowStep[]; servers: string[] } | { problem: StepProblem } {
  const steps: WorkflowStep[] = [];
  const servers: string[] = [];
  for (const [i, s] of more.entries()) {
    const n = i + 2;
    if (s.kind === "ai") {
      if (!s.instructions.trim()) return { problem: { step: n, text: "Write the instructions." } };
      steps.push({ kind: "ai", instructions: s.instructions.trim() });
      continue;
    }
    const tool = tools?.find((t) => t.name === s.tool);
    if (!tool) return { problem: { step: n, text: "Choose a tool." } };
    if (afterNews && tool.name === CHECK_WATCHES) return { problem: { step: n, text: NOT_AFTER_NEWS } };
    const read = toolArguments(tool, s.values);
    if ("error" in read) return { problem: { step: n, text: read.error, ...(read.key && { key: read.key }) } };
    steps.push({ kind: "tool", tool: tool.name, arguments: read.arguments });
    if (tool.server_id && !servers.includes(tool.server_id)) servers.push(tool.server_id);
  }
  return { steps, servers };
}

// The steps after the first, each instructions or one tool, and the button
// that adds one.
export function MoreSteps(props: {
  store: Store;
  steps: MoreStep[];
  setSteps: (steps: MoreStep[]) => void;
  tools: WorkflowTool[] | null;
  aiOff: boolean;
  // Step 1 is "What's new", which needs a step after it and reads no web pages.
  afterNews: boolean;
  problem: StepProblem | null;
}) {
  const set = (i: number, step: MoreStep) => props.setSteps(props.steps.map((s, j) => (j === i ? step : s)));
  // Among the steps after the first; step 1 is the form's own field.
  const move = (i: number, by: -1 | 1) => {
    const list = [...props.steps];
    [list[i], list[i + by]] = [list[i + by], list[i]];
    props.setSteps(list);
  };
  const kindOf = (i: number, kind: MoreStep["kind"]) => set(i, kind === "ai" ? { kind: "ai", instructions: "" } : { kind: "tool", tool: "", values: {} });
  const chooseTool = (i: number, name: string) => {
    const tool = props.tools?.find((t) => t.name === name);
    set(i, { kind: "tool", tool: name, values: tool ? toolValues(tool, null) : {} });
  };
  return (
    <>
      <Index each={props.steps}>{(step, i) => {
        const n = i + 2;
        const tool = () => {
          const s = step();
          return s.kind === "tool" ? props.tools?.find((t) => t.name === s.tool) : undefined;
        };
        const refused = () => (props.problem?.step === n ? props.problem : null);
        const error = () => (refused() ? (refused()!.key ? null : refused()!.text) : props.afterNews && tool()?.name === CHECK_WATCHES ? NOT_AFTER_NEWS : null);
        const invalid = () => (error() ? { "aria-invalid": "true" as const, "aria-describedby": `workflow-step-${n}-error` } : {});
        const needed = () => props.afterNews && props.steps.length === 1;
        return (
          <div class="workflow-step" role="group" aria-labelledby={`workflow-step-${n}`}>
            <div class="workflow-step-head">
              <span class="label" id={`workflow-step-${n}`}>Step {n}</span>
              <IconButton label={`Move step ${n} up`} size="sm" disabled={i === 0} onClick={() => move(i, -1)}><ChevronUp size={16} aria-hidden="true" /></IconButton>
              <IconButton label={`Move step ${n} down`} size="sm" disabled={i === props.steps.length - 1} onClick={() => move(i, 1)}><ChevronDown size={16} aria-hidden="true" /></IconButton>
              <IconButton label={`Remove step ${n}`} size="sm" disabled={needed()} title={needed() ? "What's new needs a step after it" : undefined} onClick={() => props.setSteps(props.steps.filter((_, j) => j !== i))}><X size={16} aria-hidden="true" /></IconButton>
            </div>
            <div class="checks" role="radiogroup" aria-label={`Step ${n} kind`}>
              <label class="check" title={props.aiOff ? NEEDS_AI : undefined}>
                <input type="radio" name={`workflow-step-${n}`} checked={step().kind === "ai"} disabled={props.aiOff && step().kind !== "ai"} onChange={() => kindOf(i, "ai")} />Instructions
              </label>
              <label class="check"><input type="radio" name={`workflow-step-${n}`} checked={step().kind === "tool"} onChange={() => kindOf(i, "tool")} />Tool</label>
            </div>
            <Show when={step().kind === "tool"} fallback={
              <textarea class="instructions" aria-label={`Step ${n} instructions`} rows={3} maxLength={4000} value={(step() as { instructions: string }).instructions ?? ""} {...invalid()} onInput={(e) => set(i, { kind: "ai", instructions: e.currentTarget.value })} />
            }>
              <select aria-label={`Step ${n} tool`} value={(step() as { tool: string }).tool} {...invalid()} onChange={(e) => chooseTool(i, e.currentTarget.value)}>
                <option value="" />
                <For each={props.tools ?? []}>{(t) => <option value={t.name} selected={t.name === (step() as { tool: string }).tool} disabled={props.afterNews && t.name === CHECK_WATCHES}>{t.server ? `${t.label} (${t.server})` : t.label}</option>}</For>
              </select>
              <Show when={tool()}>{(t) => (
                <ToolFields store={props.store} step={n} problem={refused()?.key ? { key: refused()!.key!, text: refused()!.text } : null} tool={t()} ids={`workflow-step-${n}-argument`} values={(step() as { values: ToolValues }).values} onChange={(key, value) => {
                  const s = step() as { tool: string; values: ToolValues };
                  set(i, { kind: "tool", tool: s.tool, values: { ...s.values, [key]: value } });
                }} />
              )}</Show>
            </Show>
            <StepError step={n} text={error()} />
          </div>
        );
      }}</Index>
      <Show when={props.steps.length}>
        <div class="hint">{"Write {{step 1}} to use what step 1 gave."}</div>
      </Show>
      <Show when={props.steps.length + 1 < MAX_STEPS}>
        <div>
          <Button variant="ghost" size="sm" onClick={() => props.setSteps([...props.steps, props.aiOff ? { kind: "tool", tool: "", values: {} } : { kind: "ai", instructions: "" }])}>
            <Plus size={16} aria-hidden="true" />Add step
          </Button>
        </div>
      </Show>
    </>
  );
}
