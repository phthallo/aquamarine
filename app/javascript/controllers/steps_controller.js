import { Controller } from "@hotwired/stimulus"

// Nested step rows for the routine form.
export default class extends Controller {
  static targets = ["list", "template", "row", "destroy"]

  add() {
    const html = this.templateTarget.innerHTML.replace(/NEW_INDEX/g, Date.now().toString())
    this.listTarget.insertAdjacentHTML("beforeend", html)
    this.listTarget.lastElementChild.querySelector("input[type=text]:not([style])")?.focus()
  }

  remove(event) {
    const row = event.target.closest("[data-steps-target=row]")
    const destroy = row.querySelector("[data-steps-target=destroy]")
    if (destroy && row.querySelector("input[name$='[id]']")) {
      destroy.value = "1"
      row.hidden = true
    } else {
      row.remove()
    }
  }
}
