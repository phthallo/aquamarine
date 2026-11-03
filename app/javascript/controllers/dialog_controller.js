import { Controller } from "@hotwired/stimulus"

export default class extends Controller {
  static targets = ["dialog"]

  open(event) {
    event.preventDefault()
    this.dialogTarget.showModal()
    this.dialogTarget.querySelector("input, textarea, select")?.focus()
  }

  close() {
    this.dialogTarget.close()
  }
}
