import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
// The store imports this late; loaded here, its slow first compile falls in
// collection instead of the test's time limit.
import "../src/task_lines";

describe("checklist lines that link a task", () => {
  it("tick when the task is completed and clear when it is reopened, leaving other lines alone", async () => {
    const body = [
      "- [ ] [Fix the ending](aquamarine:aquamarine/task-t1)",
      "**09:00** - [ ] [Fix the ending](aquamarine:aquamarine/task-t1)",
      "- [ ] [Other](aquamarine:aquamarine/task-t12)",
      "- [ ] fix the ending",
      "```",
      "- [ ] [Fix the ending](aquamarine:aquamarine/task-t1)",
      "```"
    ].join("\n");
    const server = fakeServer({
      pages: [{ id: "p1", title: "Novel", body, updated_at: "2026-12-01T10:00:00Z" }],
      tasks: [{ id: "t1", title: "Fix the ending", status: "inbox", tags: [] }, { id: "t12", title: "Other", status: "inbox", tags: [] }]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();

    const sent = (expected: string) => vi.waitFor(async () => {
      await store.flush();
      expect(server.state.pages[0].body).toBe(expected);
    });

    await store.completeTask("t1");
    await sent(body.replace("- [ ] [Fix the ending]", "- [x] [Fix the ending]").replace("** - [ ]", "** - [x]"));

    await store.reopenTask("t1");
    await sent(body);
  });
});
