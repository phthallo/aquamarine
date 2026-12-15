import { afterEach, describe, expect, it, vi } from "vitest";
import { bugReportUrl, clearFailures, diagnosticsReport, recordError, recordRequestFailure, recentFailures } from "../src/diagnostics";

const context = {
  platform: "web", userAgent: "Mozilla/5.0", server: null, workspaceId: "0b7c3a52-5e1f-4d7e-9a43-2f0c1e8d6b90",
  online: true, syncing: false, syncedAt: null, pending: 0
};

afterEach(clearFailures);

describe("the diagnostics report", () => {
  it("leaves out tokens in paths, query strings and email addresses in errors", () => {
    const token = "Zx8qL2mN4vB7cR1tY6uI9oP3aS5dF0gH";
    recordRequestFailure("GET", `https://aquamarine.test/api/v1/invitations/${token}/accept?code=482913&state=abc`, 404, "req-7f3a", 41.6);
    recordRequestFailure("POST", "https://aquamarine.test/api/v1/session/github/web/token", 0, null, 20000);
    const error = new Error("Invite for orpheus@hackclub.com failed");
    error.stack = [
      "Error: Invite for orpheus@hackclub.com failed",
      "    at invite (https://aquamarine.test/client/assets/index-Ab12Cd.js:10:5)",
      `    at send (https://aquamarine.test/client/assets/index-Ab12Cd.js:20:7?token=${token})`,
      "accept@https://aquamarine.test/client/assets/index-Ab12Cd.js:30:9"
    ].join("\n");
    recordError(error);

    const report = diagnosticsReport(context, recentFailures());

    for (const secret of [token, "orpheus", "hackclub.com", "482913", "state=", "code="]) expect(report).not.toContain(secret);
    expect(report).toContain("GET /api/v1/invitations/:redacted/accept -> 404 in 42 ms, request req-7f3a");
    expect(report).toContain("POST /api/v1/session/github/web/token -> no answer");
    expect(report).toContain("at invite (https://aquamarine.test/client/assets/index-Ab12Cd.js:10:5)");
    expect(report).toContain("accept@https://aquamarine.test/client/assets/index-Ab12Cd.js:30:9");
    expect(report).toContain(`Workspace: ${context.workspaceId}`);
  });

  it("links the bug form with only the version and platform filled in", () => {
    recordError(new Error("Sync failed for note 4f1c"));

    const url = bugReportUrl({ version: "0.2.0", commit: "3e5a9c1d0b7f" });

    expect(url).toBe("https://github.com/phthallo/aquamarine/issues/new?template=bug.yml&version=v0.2.0%20(3e5a9c1)&platform=web");
  });

  it.each([
    ["Mozilla/5.0 (X11; Linux x86_64)", "desktop"],
    ["Mozilla/5.0 (Linux; Android 15; Pixel 8)", "android"]
  ])("names the app's platform in the bug form inside Tauri on %s", (agent, platform) => {
    vi.stubGlobal("navigator", { ...navigator, userAgent: agent });
    window.__TAURI_INTERNALS__ = {};
    try {
      expect(bugReportUrl({ version: "0.2.0", commit: "3e5a9c1d0b7f" })).toMatch(new RegExp(`&platform=${platform}$`));
    } finally {
      delete window.__TAURI_INTERNALS__;
      vi.unstubAllGlobals();
    }
  });

  it("keeps the last 50 failures", () => {
    for (let i = 0; i < 60; i++) recordRequestFailure("GET", `/api/v1/tasks/${i}`, 500, null, 1);
    expect(recentFailures()).toHaveLength(50);
    expect(recentFailures()[0]).toMatchObject({ path: "/api/v1/tasks/10" });
  });
});
