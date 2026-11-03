import { Controller } from "@hotwired/stimulus"

export default class extends Controller {
  static targets = ["input", "results"]
  static values = { url: String }

  search() {
    clearTimeout(this.timer)
    const q = this.inputTarget.value.trim()
    if (!q) { this.resultsTarget.innerHTML = ""; return }
    this.timer = setTimeout(async () => {
      const response = await fetch(`${this.urlValue}?q=${encodeURIComponent(q)}`, { headers: { Accept: "application/json" } })
      if (!response.ok) return
      const data = await response.json()
      this.render(data.results || [])
    }, 120)
  }

  render(results) {
    this.index = 0
    this.resultsTarget.innerHTML = results.map((r, i) =>
      `<li><a href="${r.path}" ${i === 0 ? 'aria-selected="true"' : ""}><span>${this.escape(r.title)}</span><span class="kind">${this.escape(r.kind)}</span></a></li>`
    ).join("")
  }

  keydown(event) {
    const links = [...this.resultsTarget.querySelectorAll("a")]
    if (!links.length) return
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      links[this.index]?.removeAttribute("aria-selected")
      this.index = (this.index + (event.key === "ArrowDown" ? 1 : links.length - 1)) % links.length
      links[this.index].setAttribute("aria-selected", "true")
      links[this.index].scrollIntoView({ block: "nearest" })
    } else if (event.key === "Enter") {
      event.preventDefault()
      this.element.close()
      window.Turbo.visit(links[this.index].getAttribute("href"))
    }
  }

  escape(text) {
    return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
  }
}
