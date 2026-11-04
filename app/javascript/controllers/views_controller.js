import { Controller } from "@hotwired/stimulus"
import { renderTaskView, planMove } from "views/task_views"
import { normalizeFilter, filterTasks, filterBar, tagNames, redrawKeepingSearch } from "views/task_filters"

// Renders one of the shared task views from the tasks the page carries and
// writes changes through the JSON API with the browser session. The filter
// is the workspace's global one, saved as a preference.
export default class extends Controller {
  static values = {
    view: String, tasks: Array, projects: Array, today: String, timezone: String, weekStart: String, timeFormat: String,
    account: String, taskUrl: String, filter: Object
  }

  connect() {
    this.tasks = new Map(this.tasksValue.map((t) => [t.id, t]))
    this.anchor = null
    this.filter = normalizeFilter(this.filterValue)
    this.draw()
  }

  draw() {
    const tasks = [...this.tasks.values()]
    const bar = filterBar(this.filter, {
      projects: this.projectsValue,
      tags: tagNames(tasks),
      onChange: (next) => {
        this.filter = next
        this.draw()
        clearTimeout(this.saveTimer)
        this.saveTimer = setTimeout(() => this.api("PATCH", "/api/v1/me", { preferences: { task_filter: next } }).catch(console.error), 400)
      }
    })
    const node = renderTaskView(this.viewValue, filterTasks(tasks, this.filter, this.timezoneValue), {
      today: this.todayValue,
      timezone: this.timezoneValue,
      anchor: this.anchor,
      projects: this.projectsValue,
      weekStart: this.weekStartValue,
      timeFormat: this.timeFormatValue,
      onOpen: (task) => window.Turbo.visit(this.taskUrlValue.replace("TASK_ID", task.id)),
      onToggle: (task) => this.run([[task.status === "done" ? "reopen" : "complete"]], task),
      onMove: (task, patch) => this.run(planMove(task, patch), task),
      onAdd: (patch) => this.add(patch),
      onNavigate: (anchor) => { this.anchor = anchor; this.draw() }
    })
    redrawKeepingSearch(this.element, () => this.element.replaceChildren(bar, node))
  }

  // The desktop client has the full editor; here one line is enough, parsed
  // by the server like a capture, placed where the click was.
  async add(patch) {
    const title = window.prompt("New task")?.trim()
    if (!title) return
    try {
      const parsed = await this.api("POST", "/api/v1/parse", { text: title })
      const attrs = { ...patch, ...Object.fromEntries(Object.entries(parsed).filter(([, v]) => v != null && v !== 0 && !(Array.isArray(v) && !v.length))) }
      const task = await this.api("POST", "/api/v1/tasks", attrs)
      this.tasks.set(task.id, task)
    } catch (e) {
      console.error(e)
    }
    this.draw()
  }

  async run(steps, task) {
    try {
      for (const [action, patch] of steps) {
        const updated = action === "update"
          ? await this.api("PATCH", `/api/v1/tasks/${task.id}`, patch)
          : await this.api("POST", `/api/v1/tasks/${task.id}/${action}`)
        this.tasks.set(updated.id, updated)
      }
    } catch (e) {
      console.error(e)
    }
    this.draw()
  }

  async api(method, path, body) {
    const response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "Accept": "application/json", "X-Aquamarine-Account": this.accountValue },
      body: body ? JSON.stringify(body) : undefined
    })
    if (!response.ok) throw new Error(`${method} ${path} failed (${response.status})`)
    return response.json()
  }
}
