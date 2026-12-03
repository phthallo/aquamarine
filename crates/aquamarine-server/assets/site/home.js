// The home page demos: a copy of the app window whose screens share one set
// of tasks, the AI bar's example questions, quick add, and the two sides of
// the Markdown sheet. Everything is sample data in this page; nothing is sent
// anywhere. After two changes the next one asks the visitor to sign in.

// The app window's own date: Wednesday 2 December, in the week it shows.
const TODAY = new Date(2026, 11, 2)
const WEEK_START = new Date(2026, 10, 30)
const FREE_CHANGES = 2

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
const formatClock = (c) => `${String(c[0]).padStart(2, "0")}:${String(c[1]).padStart(2, "0")}`
const REPEAT_LABELS = { daily: "Every day", weekdays: "Weekdays", weekly: "Every week", monthly: "Every month" }

function rows(r, today) {
  const out = [["Title", r.title]]
  if (r.due || r.clock) out.push(["Due", formatDay(r.due || today, today)])
  if (r.clock) out.push(["Time", formatClock(r.clock)])
  if (r.minutes) out.push(["Duration", formatMinutes(r.minutes)])
  if (r.priority) out.push(["Priority", ["", "Low", "Medium", "High"][r.priority]])
  if (r.tags.length) out.push(["Tags", r.tags.map((t) => `#${t}`).join(" ")])
  if (r.repeat) out.push(["Repeats", REPEAT_LABELS[r.repeat]])
  if (r.place) out.push(["Place", r.place])
  return out
}

const el = (tag, className, text) => {
  const e = document.createElement(tag)
  if (className) e.className = className
  if (text !== undefined) e.textContent = text
  return e
}
const toggle = (b) => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"))

// The sign-in prompt that replaces a demo control once the free changes are used.
let changes = 0
function signUpPrompt() {
  const box = el("div", "home-signup")
  box.append(el("p", "", "Sign in to keep going with your own notes, tasks and calendar."))
  const bars = document.querySelector(".home-hero .home-bars")
  if (bars) box.append(bars.cloneNode(true))
  return box
}
// Runs `change` if the visitor has changes left; otherwise puts the prompt
// in place of `control` and returns false.
function spend(control, change) {
  if (changes >= FREE_CHANGES) {
    if (!control.nextElementSibling?.classList.contains("home-signup")) control.after(signUpPrompt())
    control.hidden = true
    return false
  }
  changes++
  change()
  return true
}

// App window
const app = document.querySelector("[data-app]")
let addTask = () => ({ places: [], remove() {} })
let showTab = () => {}
if (app) {
  const $ = (s) => app.querySelector(s)
  const tabs = [...app.querySelectorAll("[role=tab]")]
  showTab = (id) => {
    for (const t of tabs) {
      const on = t.id === id
      t.setAttribute("aria-selected", String(on))
      t.tabIndex = on ? 0 : -1
      document.getElementById(t.getAttribute("aria-controls")).hidden = !on
      if (on) $("[data-tab-name]").textContent = t.textContent
    }
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => showTab(tab.id))
    tab.addEventListener("keydown", (e) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]
      if (!step) return
      e.preventDefault()
      const next = tabs[(i + step + tabs.length) % tabs.length]
      showTab(next.id)
      next.focus()
    })
  })

  // The Notes screen lists the notes; the tree and the list open one.
  const openDoc = (id) => {
    app.querySelectorAll("[data-doc]").forEach((d) => { d.hidden = d.dataset.doc !== id })
    app.querySelectorAll(".home-tree [data-open-doc]").forEach((b) => b.setAttribute("aria-current", String(b.dataset.openDoc === id)))
    $("[data-tab-name]").textContent = id === "index" ? "Notes" : app.querySelector(`.home-tree [data-open-doc="${id}"]`).textContent
  }
  app.querySelectorAll("[data-open-doc]").forEach((b) => b.addEventListener("click", () => {
    showTab("home-t-notes")
    openDoc(b.dataset.openDoc)
  }))
  $("#home-t-notes").addEventListener("click", () => openDoc("index"))

  // Today: Done moves the current task into Earlier and starts the next.
  let done = 2, total = 5
  const progress = () => {
    $("[data-prog-bar]").style.width = `${(done / total) * 100}%`
    $("[data-prog-text]").textContent = `${done} of ${total} done`
    $("[data-earlier]").textContent = `Earlier · ${done} done`
  }
  const queue = [["Return library books", "15 min", "14:05"], ["Call Mum back", "15 min", "14:20"]]
  $("[data-done]").addEventListener("click", () => {
    done = Math.min(total, done + 1)
    progress()
    const next = queue.shift()
    if (!next) {
      $("[data-now-row]").remove()
      return
    }
    $("[data-now-title]").textContent = next[0]
    $("[data-now-meta]").textContent = `Now · ${next[1]} · done by ${next[2]}`
    ;[...app.querySelectorAll("[data-gap-task]")].find((b) => b.textContent.includes(next[0]))?.remove()
  })
  app.addEventListener("click", (e) => {
    const b = e.target.closest("[data-gap-task], .home-trow > button")
    if (b) toggle(b)
  })

  const undoAll = $("[data-undo-all]")
  undoAll.addEventListener("click", () => {
    const undoing = undoAll.textContent === "Undo all"
    app.querySelectorAll("[data-added-row]").forEach((e) => { e.textContent = undoing ? "Undone" : "Added ›" })
    $("[data-added]").textContent = undoing ? "· undone" : "· 2 added"
    undoAll.textContent = undoing ? "Redo" : "Undo all"
  })

  // People
  const people = [...app.querySelectorAll("[data-person]")]
  const showPerson = (i) => {
    people.forEach((p, j) => p.setAttribute("aria-pressed", String(j === i)))
    app.querySelectorAll("[data-person-card]").forEach((card) => { card.hidden = card.dataset.personCard !== String(i) })
  }
  people.forEach((b, i) => b.addEventListener("click", () => showPerson(i)))

  // One task, added to every screen it belongs on. Returns where it went, as
  // [label, show] pairs, and a function that takes it off them all again.
  const cal = $("[data-cal]")
  const rowOf = (e) => Number(e.style.gridRowStart)
  const spanOf = (e) => Number((e.style.gridRowEnd.match(/span (\d+)/) || [0, 1])[1])
  const busy = (col, row) => [...cal.querySelectorAll(".home-ev")].some((e) =>
    Number(e.style.gridColumnStart) === col && row >= rowOf(e) && row < rowOf(e) + spanOf(e))

  addTask = ({ title, due, clock, minutes }) => {
    const undo = []
    const places = []
    // Laid out as the app's task cards: the day and time, then the length.
    const dayName = due && !sameDay(due, TODAY) ? formatDay(due, TODAY) : due || clock ? "Today" : ""
    const meta = [[dayName, clock && formatClock(clock)].filter(Boolean).join(" "), minutes && formatMinutes(minutes)].filter(Boolean)
    const when = meta.join(" · ")

    // Lists
    const groupName = !due || sameDay(due, TODAY) ? (due || clock ? "today" : "nodate") : "upcoming"
    const group = $(`[data-group="${groupName}"]`)
    const row = el("div", "home-trow is-added")
    const check = el("button")
    check.type = "button"
    check.setAttribute("aria-pressed", "false")
    check.setAttribute("aria-label", "Done")
    const small = el("small")
    small.append(...meta.map((m) => el("em", "", m)))
    const body = el("div")
    body.append(el("span", "", title), small)
    row.append(check, body)
    group.append(row)
    group.hidden = false
    const count = group.querySelector("[data-count]")
    if (count) count.textContent = String(Number(count.textContent) + 1)
    undo.push(() => {
      row.remove()
      if (count) count.textContent = String(Number(count.textContent) - 1)
      if (groupName === "upcoming" && count.textContent === "0") group.hidden = true
    })
    places.push(["Lists", () => showTab("home-t-lists")])

    // Calendar: at its time, or in the day's first free hour as Autoplan would.
    const day = due ? Math.round((due - WEEK_START) / 86400000) : clock ? 2 : -1
    if (day >= 0 && day < 7) {
      const col = day + 2
      const span = Math.max(1, Math.ceil((minutes || 60) / 60))
      let start = clock ? clock[0] - 7 : 0
      if (!clock) for (let r = 3; r <= 9 && !start; r++) if (!busy(col, r)) start = r
      if (start >= 2 && start <= 9) {
        const ev = el("span", `home-ev is-added${clock ? "" : " is-task"}${col >= 5 ? " is-wide" : ""}`, title)
        ev.style.gridArea = `${start} / ${col} / span ${Math.min(span, 10 - start)}`
        cal.append(ev)
        undo.push(() => ev.remove())
        places.push(["Calendar", () => showTab("home-t-cal")])
      }
    }

    // Today
    if (due ? sameDay(due, TODAY) : clock) {
      total++
      progress()
      undo.push(() => { total--; progress() })
      if (clock) {
        const time = formatClock(clock)
        const line = el("div", "home-tl is-added")
        line.append(el("time", "", time), el("span", "home-dot"), el("span", "", title), el("small", "", "task"))
        const later = [...$("[data-timeline]").children].find((r) => r.querySelector("time")?.textContent > time)
        $("[data-timeline]").insertBefore(line, later || null)
        undo.push(() => line.remove())
      } else {
        const item = el("button", "home-chk is-added")
        item.type = "button"
        item.setAttribute("aria-pressed", "false")
        item.setAttribute("data-gap-task", "")
        item.append(el("i"), el("span", "", title), el("em", "", minutes ? formatMinutes(minutes) : ""))
        $("[data-gap]").append(item)
        undo.push(() => item.remove())
      }
      places.push(["Today", () => showTab("home-t-today")])
    }

    // People named in the title
    app.querySelectorAll("[data-person-card]").forEach((card) => {
      if (!new RegExp(`\\b${card.dataset.name}\\b`, "i").test(title)) return
      const list = card.querySelector("[data-upcoming]")
      const item = el("p", "home-upcoming-row", [title, when].filter(Boolean).join(", "))
      list.append(item)
      list.hidden = false
      undo.push(() => { item.remove(); list.hidden = list.children.length < 2 })
      places.push([card.dataset.name, () => { showTab("home-t-people"); showPerson(Number(card.dataset.personCard)) }])
    })

    return { places, remove: () => undo.forEach((f) => f()) }
  }

  // Links to each screen a task went to, with an Undo.
  const result = (added) => {
    const p = el("p", "home-result")
    p.append("Added to ")
    added.places.forEach(([label, go], i) => {
      const b = el("button", "home-result-link", label)
      b.type = "button"
      b.addEventListener("click", go)
      p.append(b)
      if (i < added.places.length - 1) p.append(" ")
    })
    const undo = el("button", "home-result-undo", "Undo")
    undo.type = "button"
    undo.addEventListener("click", () => { added.remove(); p.textContent = "Undone" })
    p.append(undo)
    return p
  }

  // The composer: the line goes into today's note, and a line with a date,
  // time or duration becomes a task.
  const composer = $("[data-composer]")
  const body = $("[data-note-body]")
  let minute = 12
  composer.addEventListener("submit", (e) => {
    e.preventDefault()
    const input = composer.querySelector("input")
    const text = input.value.trim()
    if (!text) return
    spend(composer, () => {
      const entry = el("p", "home-entry")
      entry.append(el("time", "", `13:${String(minute++).padStart(2, "0")}`), el("span", "", text))
      body.append(entry)
      const r = parse(text, TODAY)
      if (r.due || r.clock || r.minutes) body.append(result(addTask(r)))
      input.value = ""
      body.scrollTop = body.scrollHeight
    })
  })
}

// AI bar: each question shows its answer; Accept adds the proposed task to
// the app window.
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
    const status = el("span", "home-ai-status")
    const undo = el("button", "home-sbtn", "Undo")
    undo.type = "button"
    status.hidden = undo.hidden = true
    card.append(status, undo)
    let added = null
    const settle = (label) => {
      actions.hidden = Boolean(label)
      status.hidden = undo.hidden = !label
      status.textContent = label || ""
    }
    card.querySelector("[data-accept]").addEventListener("click", () => {
      spend(card, () => {
        const [y, m, d] = card.dataset.due.split("-").map(Number)
        added = addTask({ title: card.dataset.title, due: new Date(y, m - 1, d) })
        settle("Added")
      })
    })
    card.querySelector("[data-skip]").addEventListener("click", () => settle("Skipped"))
    undo.addEventListener("click", () => { added?.remove(); added = null; settle("") })
  }
}

// Quick add, live, with the app window's date. Add task puts it in the app.
const capture = document.querySelector("[data-capture]")
if (capture) {
  const input = capture.querySelector("[data-capture-input]")
  const out = capture.querySelector("[data-capture-out]")
  const add = capture.querySelector("[data-capture-add]")
  const status = capture.querySelector("[data-capture-status]")
  let last = new Map()
  const render = () => {
    const next = new Map(rows(parse(input.value, TODAY), TODAY))
    out.replaceChildren(...[...next].map(([label, value]) => {
      const row = el("div", last.size && last.get(label) !== value ? "is-new" : "")
      row.append(el("dt", "", label), el("dd", "", value))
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
  add?.addEventListener("click", () => {
    if (!input.value.trim()) return
    spend(add.parentElement, () => {
      const added = addTask(parse(input.value, TODAY))
      status.textContent = `Added to ${added.places.map(([label]) => label).join(", ")} in the app above`
    })
  })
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
