import { Controller } from "@hotwired/stimulus"

// Drag and drop between kanban columns or within a list. Each column is a
// [data-sortable-target="list"] with data-column; items carry data-id.
export default class extends Controller {
  static targets = ["list"]
  static values = { url: String }

  connect() {
    this.element.querySelectorAll("[draggable=true]").forEach((item) => {
      item.addEventListener("dragstart", (e) => this.dragStart(e, item))
      item.addEventListener("dragend", () => item.classList.remove("dragging"))
    })
    this.listTargets.forEach((list) => {
      list.addEventListener("dragover", (e) => this.dragOver(e, list))
      list.addEventListener("dragleave", () => list.parentElement.classList.remove("over"))
      list.addEventListener("drop", (e) => this.drop(e, list))
    })
  }

  dragStart(event, item) {
    this.dragged = item
    item.classList.add("dragging")
    event.dataTransfer.effectAllowed = "move"
    event.dataTransfer.setData("text/plain", item.dataset.id)
  }

  dragOver(event, list) {
    event.preventDefault()
    list.parentElement.classList.add("over")
    const after = this.afterElement(list, event.clientY)
    if (after == null) list.appendChild(this.dragged)
    else list.insertBefore(this.dragged, after)
  }

  afterElement(list, y) {
    const items = [...list.querySelectorAll("[draggable=true]:not(.dragging)")]
    return items.reduce((closest, child) => {
      const box = child.getBoundingClientRect()
      const offset = y - box.top - box.height / 2
      return offset < 0 && offset > closest.offset ? { offset, element: child } : closest
    }, { offset: Number.NEGATIVE_INFINITY }).element
  }

  async drop(event, list) {
    event.preventDefault()
    list.parentElement.classList.remove("over")
    const ids = [...list.querySelectorAll("[draggable=true]")].map((el) => el.dataset.id)
    const body = { ids }
    if (list.dataset.column !== undefined) body.board_column = Number(list.dataset.column)
    await fetch(this.urlValue, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": document.querySelector("meta[name=csrf-token]")?.content },
      body: JSON.stringify(body)
    })
    const count = list.closest(".column")?.querySelector("[data-count]")
    if (count) count.textContent = ids.length
    if (list.dataset.column === "3") this.dragged?.classList.add("done")
    else this.dragged?.classList.remove("done")
  }
}
