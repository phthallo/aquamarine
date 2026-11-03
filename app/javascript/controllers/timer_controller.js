import { Controller } from "@hotwired/stimulus"

// Countdown for a focus session or a routine step. Counts past zero instead
// of stopping; the bar empties, then the clock turns amber and counts up.
// Fires the halfway cue once and the end cue once.
export default class extends Controller {
  static targets = ["clock", "bar", "fill", "doneBy", "behind"]
  static values = {
    startedAt: String, totalSeconds: Number, cues: { type: Boolean, default: true },
    targetAt: String, remainingAfter: { type: Number, default: 0 }
  }

  connect() {
    this.start = new Date(this.startedAtValue).getTime()
    this.halfwayDone = false
    this.endDone = false
    this.tick()
    this.interval = setInterval(() => this.tick(), 1000)
    this.title = document.title
  }

  disconnect() {
    clearInterval(this.interval)
    document.title = this.title
  }

  tick() {
    const now = Date.now()
    const elapsed = Math.max(0, Math.floor((now - this.start) / 1000))
    const remaining = this.totalSecondsValue - elapsed
    const over = remaining < 0
    this.clockTarget.textContent = this.format(Math.abs(remaining))
    this.clockTarget.classList.toggle("over", over)
    if (this.hasFillTarget) {
      const ratio = Math.max(0, Math.min(1, remaining / this.totalSecondsValue))
      this.fillTarget.style.transform = `scaleX(${ratio})`
      this.barTarget.classList.toggle("over", over)
    }
    document.title = `${over ? "+" : ""}${this.format(Math.abs(remaining))} · ${this.title}`

    if (this.hasDoneByTarget) {
      const finish = now + Math.max(remaining, 0) * 1000 + this.remainingAfterValue * 1000
      this.doneByTarget.textContent = this.time(new Date(finish))
      if (this.targetAtValue && this.hasBehindTarget) {
        const diff = Math.round((finish - new Date(this.targetAtValue).getTime()) / 60000)
        this.behindTarget.textContent = diff > 0 ? `${diff} min late` : diff < 0 ? `${-diff} min early` : "on time"
        this.behindTarget.parentElement.classList.toggle("behind", diff > 0)
        this.behindTarget.parentElement.classList.toggle("ahead", diff < 0)
      }
    }

    if (this.cuesValue) {
      if (!this.halfwayDone && elapsed >= this.totalSecondsValue / 2 && !over) { this.halfwayDone = true; this.beep(1) }
      if (!this.endDone && over) { this.endDone = true; this.beep(2) }
    }
  }

  format(seconds) {
    const m = Math.floor(seconds / 60)
    const s = seconds % 60
    return `${m}:${String(s).padStart(2, "0")}`
  }

  time(date) {
    const h24 = this.element.dataset.timeFormat !== "12h"
    return date.toLocaleTimeString([], { hour: h24 ? "2-digit" : "numeric", minute: "2-digit", hour12: !h24 })
  }

  beep(times) {
    try {
      const ctx = this.ctx || (this.ctx = new (window.AudioContext || window.webkitAudioContext)())
      for (let i = 0; i < times; i++) {
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.frequency.value = 660
        gain.gain.value = 0.08
        osc.connect(gain).connect(ctx.destination)
        osc.start(ctx.currentTime + i * 0.25)
        osc.stop(ctx.currentTime + i * 0.25 + 0.15)
      }
    } catch (_) {
      // No audio available; the colour change is the cue.
    }
    if (navigator.vibrate) navigator.vibrate(times === 1 ? 100 : [100, 60, 100])
  }
}
