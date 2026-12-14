import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "../src/api";
import { capture, sendWaiting, watchCrashes } from "../src/crash_report";
import { crashReports, keepWaiting, type CrashReport } from "../src/crash_queue";

// The scrub's rules are tested where they live, in
// crates/aquamarine-core/src/api/crash.rs. These check what this device
// keeps and when it lets go of it.
let consent: "granted" | "declined" | null = "granted";
watchCrashes({ consent: () => consent, pagesSealed: () => true });

const PLANTED = "Diary of Sam Example";

function waiting(id: string): CrashReport {
  return {
    id, error_name: "TypeError", message: "x is undefined", frames: [], screen: "today", breadcrumbs: [],
    app_version: "0.1.0", app_commit: "abc1234", platform: "web", os: "Linux", browser: "Firefox 140", pages_sealed: false
  };
}

beforeEach(() => {
  localStorage.clear();
  consent = "granted";
});

describe("capture", () => {
  it("keeps nothing until the person agrees", () => {
    for (const answer of [null, "declined"] as const) {
      consent = answer;
      capture(new TypeError("x is undefined"));
    }
    expect(crashReports().waiting).toEqual([]);
  });

  it("keeps the report as it will be sent, without planted text", () => {
    capture(new Error(`could not save "${PLANTED}"`));
    capture(new TypeError(`"${PLANTED}" is not a function`));
    const kept = crashReports().waiting;
    expect(kept.map((r) => [r.error_name, r.message])).toEqual([["Error", null], ["TypeError", expect.stringContaining("is not a function")]]);
    expect(JSON.stringify(kept)).not.toContain(PLANTED);
    expect(kept.every((r) => r.pages_sealed)).toBe(true);
  });
});

describe("sendWaiting", () => {
  it("sends only what earlier runs kept, and keeps what could not reach the server", async () => {
    for (const id of ["a", "b", "c", "later"]) keepWaiting(waiting(id));
    const answers: Record<string, Error | null> = { a: null, b: new ApiError(503, "down"), c: new ApiError(422, "shape") };
    const sent: string[] = [];
    await sendWaiting(async (r) => {
      sent.push(r.id);
      if (answers[r.id]) throw answers[r.id];
    }, new Set(["a", "b", "c"]));
    expect(sent).toEqual(["a", "b", "c"]);
    expect(crashReports().waiting.map((r) => r.id)).toEqual(["b", "later"]);
    expect(crashReports().sent.map((r) => r.id)).toEqual(["a"]);
  });

  it("drops everything waiting when the server says reports are off", async () => {
    for (const id of ["a", "b"]) keepWaiting(waiting(id));
    const sent: string[] = [];
    await sendWaiting(async (r) => { sent.push(r.id); throw new ApiError(403, "crash reports are off for this person"); }, new Set(["a", "b"]));
    expect(sent).toEqual(["a"]);
    expect(crashReports().waiting).toEqual([]);
  });

  it("sends nothing once the person turns reports off", async () => {
    keepWaiting(waiting("a"));
    consent = "declined";
    const sent: string[] = [];
    await sendWaiting(async (r) => { sent.push(r.id); }, new Set(["a"]));
    expect(sent).toEqual([]);
  });
});
