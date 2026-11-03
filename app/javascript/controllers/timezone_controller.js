import { Controller } from "@hotwired/stimulus"

// Preselects the browser's timezone in a select that still shows UTC.
export default class extends Controller {
  connect() {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (!tz || this.element.dataset.chosen === "true") return
    const option = [...this.element.options].find((o) => o.value === tz)
    if (option && this.element.value === "UTC") this.element.value = tz
  }
}
