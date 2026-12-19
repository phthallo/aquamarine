// Meetings: the command sets up the workflow that makes tasks from action
// items, as adding the "Meeting notes" blueprint does, then opens it in
// Settings, Workflows.
const WORKFLOW = "action_items";

aquamarine.commands.register({
  id: "action-items",
  name: "Make tasks from meeting notes",
  async run() {
    await aquamarine.workflows.ensure(WORKFLOW);
    await aquamarine.workflows.open(WORKFLOW);
  }
});
