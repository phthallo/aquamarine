import { describe, it, expect } from "vitest";
import { validateManifest } from "../src/extensions/manifest";
import { exportFile, importFile } from "../src/workflow_export";
import type { Workflow, WorkflowStep } from "../src/types";

const workflow = (over: Partial<Workflow>): Workflow => ({
  id: "w1", name: "Weekly review", instructions: "List what I finished.", tool: null, tool_arguments: null,
  level: "auto", fetches: true, remote_server_ids: ["srv-1"], enabled: true, failures: 0, last_run: null,
  starts: [{ id: "s1", kind: "schedule", days: "FR", run_at: "16:00", every_hours: null, on_record: null, on_action: null }],
  conditions: null, runs_on: "server", ...over
} as Workflow);

describe("workflow files", () => {
  it("writes entries a manifest's workflows list accepts", () => {
    const file = JSON.parse(exportFile([
      workflow({}),
      workflow({ id: "w2", name: "Weekly review", starts: [] }),
      workflow({ id: "w3", name: "2026 plans: tidy!" })
    ]));
    const manifest = validateManifest({ id: "probe", name: "Probe", version: "1.0.0", minAppVersion: "0.1.0", scopes: [], main: "main.js", workflows: file.workflows });
    expect(manifest.workflows.map((w) => [w.id, w.trigger])).toEqual([["weekly_review", "schedule"], ["weekly_review_2", "manual"], ["plans_tidy", "schedule"]]);
    expect(file.workflows[0]).not.toHaveProperty("remote_server_ids");
  });

  it("reads a file back as workflows on Off that ask once they are resumed", () => {
    const [read] = importFile(exportFile([workflow({})]));
    expect(read).toMatchObject({ name: "Weekly review", instructions: "List what I finished.", level: "off", fetches: false, remote_server_ids: [] });
    expect(read).not.toHaveProperty("saves");
    expect(read.starts).toEqual([{ kind: "schedule", days: "FR", run_at: "16:00", every_hours: null, on_record: null, on_action: null }]);
  });

  it("reads an extension manifest's trigger as the start", () => {
    const [read] = importFile(JSON.stringify({ workflows: [{ id: "x", name: "Hourly", purpose: "p", instructions: "Check.", trigger: "interval", every_hours: 2 }] }));
    expect(read.starts).toEqual([{ kind: "interval", days: null, run_at: null, every_hours: 2, on_record: null, on_action: null }]);
  });

  it("keeps a relative start and a workflow's steps through a file", () => {
    const steps: WorkflowStep[] = [{ kind: "tool", tool: "tasks_list", arguments: {} }, { kind: "ai", instructions: "Sum up {{step 1}}" }];
    const due = { id: "s2", kind: "relative", anchor: "task_due", offset_minutes: -60, days: null, run_at: null, every_hours: null, on_record: null, on_action: null } as const;
    const file = exportFile([workflow({ instructions: null, steps, starts: [due] })]);
    expect(JSON.parse(file).workflows[0]).toMatchObject({ trigger: "relative", anchor: "task_due", offset_minutes: -60 });
    const [read] = importFile(file);
    expect(read).toMatchObject({ instructions: null, tool: null, steps });
    expect(read.starts).toEqual([{ kind: "relative", anchor: "task_due", offset_minutes: -60, days: null, run_at: null, every_hours: null, on_record: null, on_action: null }]);
    const [fromTrigger] = importFile(JSON.stringify({ workflows: [{ id: "x", name: "Nudge", purpose: "p", instructions: "Nudge.", trigger: "relative", anchor: "event_start", offset_minutes: -15 }] }));
    expect(fromTrigger.starts[0]).toMatchObject({ kind: "relative", anchor: "event_start", offset_minutes: -15 });
  });

  it.each([
    ["not json", "This file is not JSON."],
    [JSON.stringify({ workflows: [] }), "This file has no workflows."],
    [JSON.stringify([{ name: "Empty" }]), "“Empty” has neither instructions nor a tool."]
  ])("refuses %s", (raw, message) => {
    expect(() => importFile(raw)).toThrow(message);
  });
});
