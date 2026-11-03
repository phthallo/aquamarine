import { Controller } from "@hotwired/stimulus"

// Global keys: "/" search, "c" capture, "f" focus, "g" then a letter to
// navigate, "?" for the list. Ignored while typing in a field.
export default class extends Controller {
  static targets = ["palette", "help", "sidebar"]
  static values = { account: String }

  connect() {
    this.pending = null
    this.onKey = this.onKey.bind(this)
    document.addEventListener("keydown", this.onKey)
  }

  disconnect() {
    document.removeEventListener("keydown", this.onKey)
  }

  toggleSidebar() {
    if (!this.hasSidebarTarget) return
    this.sidebarTarget.dataset.open = this.sidebarTarget.dataset.open === "true" ? "false" : "true"
  }

  onKey(event) {
    if (!this.accountValue) return
    const tag = event.target.tagName
    if (event.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const base = `/${this.accountValue}`

    if (this.pending === "g") {
      this.pending = null
      const map = { t: "/today", i: "/inbox", c: "/calendar", p: "/pages", r: "/routines", s: "/settings", j: "/projects" }
      if (map[event.key]) { event.preventDefault(); window.Turbo.visit(base + map[event.key]) }
      return
    }

    switch (event.key) {
      case "/":
        event.preventDefault()
        if (this.hasPaletteTarget) { this.paletteTarget.showModal(); this.paletteTarget.querySelector("input").select() }
        break
      case "c":
        event.preventDefault()
        window.Turbo.visit(`${base}/captures/new`)
        break
      case "f":
        event.preventDefault()
        window.Turbo.visit(`${base}/focus_sessions/new`)
        break
      case "g":
        this.pending = "g"
        clearTimeout(this.timer)
        this.timer = setTimeout(() => { this.pending = null }, 1500)
        break
      case "?":
        event.preventDefault()
        if (this.hasHelpTarget) this.helpTarget.showModal()
        break
      case "Escape":
        if (this.hasSidebarTarget) this.sidebarTarget.dataset.open = "false"
        break
    }
  }
}
