import { Controller } from "@hotwired/stimulus"

// Saves the page form as JSON a moment after typing stops.
export default class extends Controller {
  static targets = ["state"]

  connect() {
    this.dirty = false
    this.beforeUnload = (e) => { if (this.dirty) { e.preventDefault(); e.returnValue = "" } }
    window.addEventListener("beforeunload", this.beforeUnload)
  }

  disconnect() {
    window.removeEventListener("beforeunload", this.beforeUnload)
  }

  changed() {
    this.dirty = true
    this.stateTarget.textContent = "Editing"
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.save(), 800)
  }

  async save() {
    const form = this.element
    const data = new FormData(form)
    const payload = {}
    for (const [key, value] of data.entries()) {
      const m = key.match(/^page\[(\w+)\]$/)
      if (m) payload[m[1]] = value
    }
    try {
      const response = await fetch(form.action, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Accept: "application/json", "X-CSRF-Token": document.querySelector("meta[name=csrf-token]")?.content },
        body: JSON.stringify({ page: payload })
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error || "Save failed")
      this.dirty = false
      this.stateTarget.textContent = "Saved"
    } catch (error) {
      this.stateTarget.textContent = `Not saved: ${error.message}`
    }
  }

  keydown(event) {
    if ((event.metaKey || event.ctrlKey) && event.key === "s") {
      event.preventDefault()
      clearTimeout(this.timer)
      this.save()
    }
  }
}
