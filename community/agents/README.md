# Agents

Standing agents a member can add from the "Ready-made" tab of "Workflows and agents". Each one is a JSON file in `standing/`:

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
- `kind`: one of `notes`, `tasks`, `research`, `people` or `team`. The tab groups the agents by it.
- `description`: one line of about 60 characters, shown under the agent's name.
- `tier`: the level its workflows start on. Standing agents start on `ask`, except the Reviewer, which starts on `auto`: it only holds other agents' changes back, each with Undo, and asking first would put its own holds in Needs you (`docs/behaviour/ai/reviewer.md`).
- `askable`: `false` for an agent whose instructions the server runs itself, such as the Reviewer and Self-tuning, or that needs more than a selection, such as the Goal keeper, so ask in place (`POST /agents/{id}/asks`) does not offer it. Left out, it is `true`. The index line says the same.
- `workflows`: workflows in the workflow export format (`clients/app/src/workflow_export.ts`).

An agent is installed by `POST /settings/agents` with its `name`, its `slug` and `free_name: true`, with which the server picks another name when that one is taken. That adds no workflow of its own. One `POST /workflows` per entry follows, with the agent's id as `agent_id` and the pack's `tier` as `level`. A member has at most one agent of each slug. The app reads each entry as it reads an imported workflow file, so its own `saves` is ignored and `fetches` starts off whatever the file says.

`index.json` lists every agent with its `slug`, `name`, `kind`, `path` and `description`, the same as in its file. Add a line there when you add a file. The app and the server build it in: `GET /agents` answers an installed agent's `kind` and `description` from it, by the agent's slug.
