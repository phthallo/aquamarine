# Agents

Standing agents a member can install from the Agents screen. Each one is a JSON file in `standing/`:

```json
{
  "slug": "deadline-watcher",
  "name": "Deadline watcher",
  "kind": "tasks",
  "description": "Tasks due in the next 3 days",
  "tier": "ask",
  "workflows": []
}
```

- `slug`: the file's name without `.json`, and its key in `index.json`.
- `kind`: one of `notes`, `tasks`, `research`, `people` or `team`. The Agents screen groups by it when a workspace has more than 8 agents.
- `description`: one line of about 60 characters, shown as what the agent watches.
- `tier`: what it starts on. Standing agents start on `ask`, except the Reviewer, which starts on `auto`: it only holds other agents' changes back, each with Undo, and asking first would put its own holds in Needs you (`docs/behaviour/ai/reviewer.md`).
- `workflows`: workflows in the workflow export format (`clients/app/src/workflow_export.ts`).

An agent is installed by `POST /settings/agents` with its `name` and `slug`, which adds no workflow of its own, then one `POST /workflows` per entry with the agent's id as `agent_id`, then `PUT /agents/{id}/tiers` with its `tier`. A member has at most one agent of each slug.

`index.json` lists every agent with its `slug`, `name`, `kind` and `path`. Add a line there when you add a file.
