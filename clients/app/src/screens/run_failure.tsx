// Why a run failed: one line, the one thing that helps, and the technical
// details for whoever looks into it, closed at first.
import { createResource, createSignal, For, Show } from "solid-js";
import type { AiRun } from "../types";
import type { Store } from "../store";
import { useStore } from "../solid";
import { fmtFullDate, fmtTime, localDay } from "../format";
import { dayOf } from "../zone";
import { fixOf, mayRetry, needsEdit, withoutOutputs, withoutPage } from "../run_result";
import { attempt, notice } from "../notify";
import { Button } from "~/ui/button";

const words = (tool: string) => { const text = tool.replaceAll("_", " "); return text.charAt(0).toUpperCase() + text.slice(1); };

interface Row { label: string; value: string; href?: string | undefined }

// `retry` runs it again; it is offered only where that can help and repeats
// no change. `chat`: the run answers a message in a chat. `workflow` is the
// id of the workflow the run is of. `edit` goes to its form where that is on
// the screen.
export function RunFailure(props: { run: AiRun; store?: Store | undefined; retry?: (() => void) | undefined; edit?: (() => void) | undefined; chat?: boolean; workflow?: string | undefined }) {
  const session = props.store && useStore(props.store);
  const failure = () => props.run.failure;
  const fix = () => fixOf(props.run, props.workflow);
  const error = () => { const said = withoutOutputs(props.run.error ?? ""); return fix() ? withoutPage(said) : said; };
  const actions = () => props.run.actions.map((a) => session?.().ai.latest(a) ?? a);
  const retry = () => (mayRetry(props.run, actions(), props.chat) ? props.retry : undefined);

  // The names of the tools are read once the details are opened.
  const [opened, setOpened] = createSignal(false);
  const [tools] = createResource(() => opened() && !!failure()?.tool && props.store, (store) => store.api.workflowTools().catch(() => []));
  const toolName = (tool: string) => tools()?.find((t) => t.name === tool)?.label ?? words(tool);

  const rows = (): Row[] => {
    const f = failure();
    const at = f?.at ?? props.run.created_at;
    const row = (label: string, value: string | number | null | undefined, href?: string) => (value ? [{ label, value: String(value), href }] : []);
    return [
      ...row("Step", f?.step && (f.steps ? `${f.step} of ${f.steps}` : f.step)),
      ...row("Last tool", f?.tool && toolName(f.tool)),
      ...row("Service", f?.provider),
      ...row("Model", f?.model),
      ...row("HTTP status", f?.status),
      ...row("Error code", f?.kind),
      ...row("Time", `${fmtFullDate(localDay(dayOf(new Date(at), props.store?.timezone)))} ${fmtTime(at, props.store?.timeFormat, props.store?.timezone)}`),
      ...row("Request ID", f?.request_id),
      ...row("Run ID", props.run.id),
      ...row("Started by", props.run.started_by?.name),
      ...row("Tried again after", props.run.retry_of, props.workflow && `#/workflows?workflow=${props.workflow}&run=${props.run.retry_of}`)
    ];
  };
  const copy = () => attempt(async () => {
    await navigator.clipboard.writeText(rows().map((r) => `${r.label}: ${r.value}`).join("\n"));
    notice({ text: "Details copied" });
  });

  return (
    <div class="run-failure">
      {/* The error is left out where one of the run's changes shows it. */}
      <Show when={error() || fix() || retry()}>
        <p class={error() ? "ai-error" : "ai-fix"} role={error() ? "alert" : undefined}>
          {error()}
          <Show when={fix()}>{(page) => <>{error() && " "}<Show when={needsEdit(props.run) && props.edit} fallback={<a class="link ai-link" href={page().href}>{page().label}</a>}>{(edit) => <button type="button" class="link ai-link" onClick={() => edit()()}>{page().label}</button>}</Show></>}</Show>
          <Show when={retry()}>{(again) => <>{(error() || fix()) && " "}<button type="button" class="link ai-link" onClick={() => again()()}>Try again</button></>}</Show>
        </p>
      </Show>
      <Show when={!props.run.retry_of && props.run.went_on_from}>{(step) => <p class="hint">A later run went on from step {step()}.</p>}</Show>
      <details class="ai-args" open={failure()?.cause === "refused"} onToggle={(e) => setOpened(e.currentTarget.open)}>
        <summary>Details</summary>
        <dl>
          <For each={rows()}>{(r) => (
            <>
              <dt>{r.label}</dt>
              <dd><Show when={r.href} fallback={r.value}>{(href) => <a class="link" href={href()}>{r.value}</a>}</Show></dd>
            </>
          )}</For>
        </dl>
        <Button variant="ghost" size="sm" onClick={() => void copy()}>Copy</Button>
      </details>
    </div>
  );
}
