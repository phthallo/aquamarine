import { Controller } from "@hotwired/stimulus"

// Shows "finish by" for a routine start form as start time plus duration.
export default class extends Controller {
  static targets = ["finish", "out"]
  static values = { seconds: Number }

  connect() { this.update() }

  update() {
    const now = new Date()
    const end = new Date(now.getTime() + this.secondsValue * 1000)
    this.outTarget.textContent = end.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  }
}
