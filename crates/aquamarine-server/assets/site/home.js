// The home page demos: the app window's tabs and Today view, the AI bar's
// example questions, quick add, and the two sides of the Markdown sheet.
// Everything here is sample data; nothing is saved.

const toggle = (el) => el.setAttribute("aria-pressed", String(el.getAttribute("aria-pressed") !== "true"))

// App window: the sidebar is a tab list, with arrow keys between tabs.
const app = document.querySelector("[data-app]")
if (app) {
  const tabs = [...app.querySelectorAll("[role=tab]")]
  const select = (tab) => {
    for (const t of tabs) {
      const on = t === tab
      t.setAttribute("aria-selected", String(on))
      t.tabIndex = on ? 0 : -1
      document.getElementById(t.getAttribute("aria-controls")).hidden = !on
    }
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => select(tab))
    tab.addEventListener("keydown", (e) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]
      if (!step) return
      e.preventDefault()
      const next = tabs[(i + step + tabs.length) % tabs.length]
      select(next)
      next.focus()
    })
  })

  // Today: Done moves the current task into Earlier and starts the next.
  let done = 2
  const queue = [["Return library books", "15 min", "14:05"], ["Call Mum back", "15 min", "14:20"]]
  app.querySelector("[data-done]")?.addEventListener("click", () => {
    done = Math.min(5, done + 1)
    app.querySelector("[data-prog-bar]").style.width = `${(done / 5) * 100}%`
    app.querySelector("[data-prog-text]").textContent = `${done} of 5 done`
    app.querySelector("[data-earlier]").textContent = `Earlier · ${done} done`
    const next = queue.shift()
    if (!next) {
      app.querySelector("[data-now-row]").remove()
      return
    }
    app.querySelector("[data-now-title]").textContent = next[0]
    app.querySelector("[data-now-meta]").textContent = `Now · ${next[1]} · done by ${next[2]}`
    ;[...app.querySelectorAll("[data-gap-task]")].find((b) => b.textContent.includes(next[0]))?.remove()
  })
  app.querySelectorAll("[data-gap-task], .home-trow button").forEach((b) => b.addEventListener("click", () => toggle(b)))

  const undo = app.querySelector("[data-undo-all]")
  undo?.addEventListener("click", () => {
    const undoing = undo.textContent === "Undo all"
    app.querySelectorAll("[data-added-row]").forEach((e) => { e.textContent = undoing ? "Undone" : "Added ›" })
    app.querySelector("[data-added]").textContent = undoing ? "· undone" : "· 2 added"
    undo.textContent = undoing ? "Redo" : "Undo all"
  })

  // The composer adds the line to today's note, and a date or time to the calendar.
  const composer = app.querySelector("[data-composer]")
  composer?.addEventListener("submit", (e) => {
    e.preventDefault()
    const input = composer.querySelector("input")
    const text = input.value.trim()
    if (!text) return
    const entry = document.createElement("p")
    entry.className = "home-entry"
    const time = document.createElement("time")
    time.textContent = "13:12"
    const span = document.createElement("span")
    span.textContent = text
    entry.append(time, span)
    const result = document.createElement("p")
    result.className = "home-prow"
    result.textContent = /\d/.test(text) ? "Added to Calendar" : "Added to today’s note"
    app.querySelector("[data-log]").append(entry, result)
    input.value = ""
  })

  // People
  const people = [...app.querySelectorAll("[data-person]")]
  people.forEach((b) => b.addEventListener("click", () => {
    for (const p of people) p.setAttribute("aria-pressed", String(p === b))
    app.querySelectorAll("[data-person-card]").forEach((card) => { card.hidden = card.dataset.personCard !== b.dataset.person })
  }))
}

// AI bar: each question shows its answer; Accept or Skip settles the proposal.
const asks = document.querySelector("[data-asks]")
if (asks) {
  const buttons = [...asks.querySelectorAll("button")]
  const answers = [...document.querySelectorAll("[data-answer]")]
  buttons.forEach((b, i) => b.addEventListener("click", () => {
    buttons.forEach((x) => x.setAttribute("aria-pressed", String(x === b)))
    answers.forEach((a) => { a.hidden = a.dataset.answer !== String(i) })
  }))
  for (const card of document.querySelectorAll("[data-proposal]")) {
    const actions = card.querySelector(".home-ai-actions")
    const status = document.createElement("span")
    status.className = "home-ai-status"
    status.hidden = true
    const undoBtn = document.createElement("button")
    undoBtn.type = "button"
    undoBtn.className = "home-sbtn"
    undoBtn.textContent = "Undo"
    undoBtn.hidden = true
    card.append(status, undoBtn)
    const settle = (label) => {
      actions.hidden = Boolean(label)
      status.hidden = undoBtn.hidden = !label
      status.textContent = label || ""
    }
    card.querySelector("[data-accept]").addEventListener("click", () => settle("Added"))
    card.querySelector("[data-skip]").addEventListener("click", () => settle("Skipped"))
    undoBtn.addEventListener("click", () => settle(""))
  }
}

// Quick add. A copy of CaptureParser (app/models/capture_parser.rb) without
// project lookup: every #word is a tag here.
const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
const PRIORITY_WORDS = { low: 1, med: 2, medium: 2, high: 3 }
const REPEATS = { day: "daily", daily: "daily", weekday: "weekdays", weekdays: "weekdays", week: "weekly", weekly: "weekly", month: "monthly", monthly: "monthly" }
const mod = (n, m) => ((n % m) + m) % m
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)

function nextWeekday(name, today) {
  let offset = mod(WEEKDAYS.indexOf(name) - mod(today.getDay() - 1, 7), 7)
  if (offset === 0) offset = 7
  return addDays(today, offset)
}

function dayOfMonth(day, today) {
  const candidate = new Date(today.getFullYear(), today.getMonth(), Math.min(day, 28))
  return candidate < today ? new Date(today.getFullYear(), today.getMonth() + 1, Math.min(day, 28)) : candidate
}

function parse(line, today) {
  const r = { due: null, clock: null, minutes: null, priority: 0, tags: [], repeat: null, place: null }
  const days = WEEKDAYS.join("|")
  let t = line
  t = t.replace(new RegExp(`\\bevery\\s+(${days})s?\\b`, "gi"), (_, d) => { r.repeat = "weekly"; r.due = nextWeekday(d.toLowerCase(), today); return "" })
  t = t.replace(/\b(?:every\s+(day|weekday|week|month)|(daily|weekdays|weekly|monthly))\b/gi, (_, a, b) => { r.repeat = REPEATS[(a || b).toLowerCase()]; return "" })
  t = t.replace(/\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s?(am|pm)\b/gi, (_, h, m, ap) => { r.clock = [(Number(h) % 12) + (ap.toLowerCase() === "pm" ? 12 : 0), Number(m || 0)]; return "" })
  t = t.replace(/\bat\s+(\d{1,2}):(\d{2})\b/gi, (_, h, m) => { r.clock = [Number(h), Number(m)]; return "" })
  t = t.replace(/(?:^|\s)(\d{1,3})\s?(m|min|mins|minutes?)\b/gi, (_, n) => { r.minutes = Number(n); return "" })
  t = t.replace(/(?:^|\s)(\d{1,2}(?:\.\d)?)\s?(h|hr|hrs|hours?)\b/gi, (_, n) => { r.minutes = Math.round(Number(n) * 60); return "" })
  t = t.replace(new RegExp(`(?:^|\\s)!(${Object.keys(PRIORITY_WORDS).join("|")})\\b`, "gi"), (_, w) => { r.priority = PRIORITY_WORDS[w.toLowerCase()]; return "" })
  t = t.replace(/(?:^|\s)(!{1,3})(?=\s|$)/g, (_, b) => { r.priority = b.length; return "" })
  t = t.replace(/(?:^|\s)#([\w-]+)/g, (_, w) => { r.tags.push(w); return "" })
  t = t.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_, y, m, d) => { r.due = new Date(Number(y), Number(m) - 1, Number(d)); return "" })
  t = t.replace(/\b(today|tomorrow|tmr|tmrw)\b/gi, (_, w) => { r.due = w.toLowerCase() === "today" ? today : addDays(today, 1); return "" })
  t = t.replace(new RegExp(`\\b(?:on\\s+|next\\s+)?(${days})\\b`, "gi"), (_, d) => { r.due = nextWeekday(d.toLowerCase(), today); return "" })
  t = t.replace(/\bnext week\b/gi, () => { r.due = addDays(today, 7 - mod(today.getDay() - 1, 7)); return "" })
  t = t.replace(/\b(?:by|due)\s+(\d{1,2})(?:st|nd|rd|th)?\b/gi, (_, d) => { r.due = dayOfMonth(Number(d), today); return "" })
  t = t.replace(/(?:^|\s)@\s?([^,]+)/g, (_, p) => { r.place = p.trim(); return "" })
  r.title = t.replace(/ +/g, " ").trim() || line.trim()
  return r
}

const sameDay = (a, b) => a.toDateString() === b.toDateString()
function formatDay(d, today) {
  if (sameDay(d, today)) return "Today"
  if (sameDay(d, addDays(today, 1))) return "Tomorrow"
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })
}
function formatMinutes(n) {
  const h = Math.floor(n / 60), m = n % 60
  return [h && `${h} h`, m && `${m} min`].filter(Boolean).join(" ") || "0 min"
}
const REPEAT_LABELS = { daily: "Every day", weekdays: "Weekdays", weekly: "Every week", monthly: "Every month" }

function rows(r, today) {
  const out = [["Title", r.title]]
  if (r.due || r.clock) out.push(["Due", formatDay(r.due || today, today)])
  if (r.clock) out.push(["Time", `${String(r.clock[0]).padStart(2, "0")}:${String(r.clock[1]).padStart(2, "0")}`])
  if (r.minutes) out.push(["Duration", formatMinutes(r.minutes)])
  if (r.priority) out.push(["Priority", ["", "Low", "Medium", "High"][r.priority]])
  if (r.tags.length) out.push(["Tags", r.tags.map((t) => `#${t}`).join(" ")])
  if (r.repeat) out.push(["Repeats", REPEAT_LABELS[r.repeat]])
  if (r.place) out.push(["Place", r.place])
  return out
}

const capture = document.querySelector("[data-capture]")
if (capture) {
  const input = capture.querySelector("[data-capture-input]")
  const out = capture.querySelector("[data-capture-out]")
  let last = new Map()
  const render = () => {
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const next = new Map(rows(parse(input.value, today), today))
    out.replaceChildren(...[...next].map(([label, value]) => {
      const row = document.createElement("div")
      if (last.size && last.get(label) !== value) row.className = "is-new"
      const dt = document.createElement("dt"), dd = document.createElement("dd")
      dt.textContent = label
      dd.textContent = value
      row.append(dt, dd)
      return row
    }))
    last = next
  }
  input.addEventListener("input", render)
  capture.querySelectorAll("[data-capture-example]").forEach((b) => b.addEventListener("click", () => {
    input.value = b.textContent
    render()
    input.focus()
  }))
  render()
}

// The Markdown sheet: a checkbox on the rendered side and its `- [ ]` on the
// source side are one task.
const sheet = document.querySelector("[data-sheet]")
if (sheet) {
  const boxes = sheet.querySelectorAll("input[data-task]")
  const marks = sheet.querySelectorAll("button[data-task]")
  const sync = (i) => {
    marks[i].textContent = boxes[i].checked ? "- [x]" : "- [ ]"
  }
  boxes.forEach((box, i) => box.addEventListener("change", () => sync(i)))
  marks.forEach((mark, i) => mark.addEventListener("click", () => {
    boxes[i].checked = !boxes[i].checked
    sync(i)
  }))
}
