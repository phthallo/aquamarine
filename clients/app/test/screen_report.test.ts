import { describe, it, expect } from "vitest";
import { screenReport } from "../src/screen_report";
import { extensionViewsFrom } from "../src/ext_routes";

const ID = "0b6f7c2e-3a41-4c55-9d2e-7f1a2b3c4d5e";
const serverIds: Record<string, string> = { "local-1": ID };
const serverId = (id: string) => serverIds[id] ?? id;

describe("screenReport", () => {
  it("sends the route's first word and a record's server id, never names or search words", () => {
    const cases: [string, ReturnType<typeof screenReport>][] = [
      ["page/local-1", { screen: "page", record: `Page:${ID}` }],
      [`project/${ID}`, { screen: "project", record: `Project:${ID}` }],
      [`routines/${ID}`, { screen: "routines", record: `Routine:${ID}` }],
      ["page/new", { screen: "page" }],
      ["tasks/list?filter=salary", { screen: "tasks" }],
      ["tag/salary review", { screen: "tag" }],
      ["search?q=salary", { screen: "search" }],
      ["ext/people/list/9f2c", { screen: "ext/people/list" }],
      // A record in the main view's short address is not a view.
      ["ext/people/9f2c", { screen: "ext/people/people" }],
    ];
    extensionViewsFrom((id) => (id === "people" ? ["people", "list"] : []));
    for (const [route, want] of cases) expect(screenReport(route, serverId), route).toEqual(want);
  });
});
