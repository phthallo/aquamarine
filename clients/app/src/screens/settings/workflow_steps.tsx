import { For, Index, Show } from "solid-js";
import type { WorkflowStep, WorkflowTool } from "../../types";
import { ToolFields, toolArguments, toolValues, type ToolValues } from "./tool_fields";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { ChevronDown, ChevronUp, Plus, X } from "lucide-solid";
import { NEEDS_AI } from "./row";

// The server's limit on a workflow's steps.
export const MAX_STEPS = 8;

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
export function readMore(more: MoreStep[], tools: WorkflowTool[] | null): { steps: WorkflowStep[]; servers: string[] } | { error: string } {
  const steps: WorkflowStep[] = [];
  const servers: string[] = [];
  for (const [i, s] of more.entries()) {
    const n = i + 2;
    if (s.kind === "ai") {
      if (!s.instructions.trim()) return { error: `Step ${n} needs instructions.` };
      steps.push({ kind: "ai", instructions: s.instructions.trim() });
      continue;
    }
    const tool = tools?.find((t) => t.name === s.tool);
    if (!tool) return { error: `Step ${n}: choose a tool.` };
    const read = toolArguments(tool, s.values);
    if ("error" in read) return { error: `Step ${n}: ${read.error}` };
    steps.push({ kind: "tool", tool: tool.name, arguments: read.arguments });
    if (tool.server_id && !servers.includes(tool.server_id)) servers.push(tool.server_id);
  }
  return { steps, servers };
}

// The steps after the first, each instructions or one tool, and the button
// that adds one.
export function MoreSteps(props: {
  steps: MoreStep[];
  setSteps: (steps: MoreStep[]) => void;
  tools: WorkflowTool[] | null;
  aiOff: boolean;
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
        return (
          <div class="workflow-step" role="group" aria-labelledby={`workflow-step-${n}`}>
            <div class="workflow-step-head">
              <span class="label" id={`workflow-step-${n}`}>Step {n}</span>
              <IconButton label={`Move step ${n} up`} size="sm" disabled={i === 0} onClick={() => move(i, -1)}><ChevronUp size={16} aria-hidden="true" /></IconButton>
              <IconButton label={`Move step ${n} down`} size="sm" disabled={i === props.steps.length - 1} onClick={() => move(i, 1)}><ChevronDown size={16} aria-hidden="true" /></IconButton>
              <IconButton label={`Remove step ${n}`} size="sm" onClick={() => props.setSteps(props.steps.filter((_, j) => j !== i))}><X size={16} aria-hidden="true" /></IconButton>
            </div>
            <div class="checks" role="radiogroup" aria-label={`Step ${n} kind`}>
              <label class="check" title={props.aiOff ? NEEDS_AI : undefined}>
                <input type="radio" name={`workflow-step-${n}`} checked={step().kind === "ai"} disabled={props.aiOff && step().kind !== "ai"} onChange={() => kindOf(i, "ai")} />Instructions
              </label>
              <label class="check"><input type="radio" name={`workflow-step-${n}`} checked={step().kind === "tool"} onChange={() => kindOf(i, "tool")} />Tool</label>
            </div>
            <Show when={step().kind === "tool"} fallback={
              <textarea class="instructions" aria-label={`Step ${n} instructions`} rows={3} maxLength={4000} value={(step() as { instructions: string }).instructions ?? ""} onInput={(e) => set(i, { kind: "ai", instructions: e.currentTarget.value })} />
            }>
              <select aria-label={`Step ${n} tool`} value={(step() as { tool: string }).tool} onChange={(e) => chooseTool(i, e.currentTarget.value)}>
                <option value="" />
                <For each={props.tools ?? []}>{(t) => <option value={t.name} selected={t.name === (step() as { tool: string }).tool}>{t.server ? `${t.label} (${t.server})` : t.label}</option>}</For>
              </select>
              <Show when={tool()}>{(t) => (
                <ToolFields tool={t()} ids={`workflow-step-${n}-argument`} values={(step() as { values: ToolValues }).values} onChange={(key, value) => {
                  const s = step() as { tool: string; values: ToolValues };
                  set(i, { kind: "tool", tool: s.tool, values: { ...s.values, [key]: value } });
                }} />
              )}</Show>
            </Show>
          </div>
        );
      }}</Index>
      <Show when={props.steps.length}>
        <div class="hint">{"Write {{step 1}} to use what step 1 gave."}</div>
      </Show>
      <Show when={props.steps.length + 1 < MAX_STEPS}>
        <div>
          <Button variant="ghost" size="sm" onClick={() => props.setSteps([...props.steps, props.aiOff ? { kind: "tool", tool: "", values: {} } : { kind: "ai", instructions: "" }])}>
            <Plus size={14} aria-hidden="true" />Add step
          </Button>
        </div>
      </Show>
    </>
  );
}
