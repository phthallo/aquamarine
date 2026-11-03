import { Controller } from "@hotwired/stimulus"

// Week grid: drag a task block or an unscheduled task onto a day column to
// schedule it at the dropped hour. Drag an event block to move it.
export default class extends Controller {
  static targets = ["col"]
  static values = { hourHeight: Number, firstHour: Number, account: String }

  connect() {
    this.element.querySelectorAll("[draggable=true]").forEach((block) => {
      block.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData("text/plain", JSON.stringify(block.dataset))
        block.classList.add("dragging")
      })
      block.addEventListener("dragend", () => block.classList.remove("dragging"))
    })
    this.colTargets.forEach((col) => {
      col.addEventListener("dragover", (e) => { e.preventDefault(); col.classList.add("over") })
      col.addEventListener("dragleave", () => col.classList.remove("over"))
      col.addEventListener("drop", (e) => this.drop(e, col))
    })
  }

  async drop(event, col) {
    event.preventDefault()
    col.classList.remove("over")
    let data
    try { data = JSON.parse(event.dataTransfer.getData("text/plain")) } catch (_) { return }
    const rect = col.getBoundingClientRect()
    const minutes = Math.round(((event.clientY - rect.top) / this.hourHeightValue) * 60 / 15) * 15
    const hour = this.firstHourValue + Math.floor(minutes / 60)
    const minute = minutes % 60
    const at = `${col.dataset.date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`
    const csrf = document.querySelector("meta[name=csrf-token]")?.content
    const headers = { "Content-Type": "application/json", "X-CSRF-Token": csrf }

    if (data.taskId) {
      await fetch(`/${this.accountValue}/tasks/${data.taskId}`, { method: "PATCH", headers, body: JSON.stringify({ task: { scheduled_at: at } }) })
    } else if (data.eventId) {
      const duration = Number(data.duration || 60)
      const start = new Date(at)
      const end = new Date(start.getTime() + duration * 60000)
      await fetch(`/${this.accountValue}/calendar_events/${data.eventId}`, { method: "PATCH", headers,
        body: JSON.stringify({ calendar_event: { starts_at: this.local(start), ends_at: this.local(end) } }) })
    }
    window.Turbo.visit(window.location.href, { action: "replace" })
  }

  local(date) {
    const p = (n) => String(n).padStart(2, "0")
    return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`
  }
}
