// The home page: mounts the scroll engine, keeps the chapter folio current,
// runs the quick-add demo and links the two sides of the Markdown sheet.

ScrollCraft.mount(document.body)

// Folio
const folio = new Map([...document.querySelectorAll("[data-folio]")].map((a) => [a.dataset.folio, a]))
const title = document.querySelector(".home-title")
if (folio.size && "IntersectionObserver" in window) {
  const seen = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      document.body.dataset.chapter = entry.target.id
      for (const [id, link] of folio) link.setAttribute("aria-current", id === entry.target.id ? "true" : "false")
    }
  }, { rootMargin: "-45% 0px -45% 0px" })
  folio.forEach((_, id) => { const el = document.getElementById(id); if (el) seen.observe(el) })
  new IntersectionObserver(([entry]) => {
    document.body.classList.toggle("home-past-title", !entry.isIntersecting)
  }).observe(title)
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

// The brand texture beside the title: the dusk gradient with seeded digits
// that rise from top to bottom. clients/app/src/ui/dusk_field.tsx draws the
// same field in the app.
const dusk = document.querySelector(".home-dusk")
if (dusk) {
  const STOPS = [[0, "#0a1633"], [0.45, "#1e3d6e"], [0.68, "#8294a8"], [0.84, "#ebae7e"], [1, "#e66c27"]]
  const BANDS = ["1347", "12347", "12345", "2569", "0689", "0689"]
  const CREAM = [244, 237, 228]
  const CELL = 16
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  const colorAt = (t) => {
    const i = Math.max(1, STOPS.findIndex(([at]) => at >= t))
    const [a, ca] = STOPS[i - 1]
    const [b, cb] = STOPS[i]
    const p = b === a ? 0 : (t - a) / (b - a)
    return rgb(ca).map((v, k) => v + (rgb(cb)[k] - v) * p)
  }
  const noise = (col, row) => {
    let h = Math.imul(col + 1, 0x9e3779b1) ^ Math.imul(row + 1, 0x85ebca6b)
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
    h ^= h >>> 12
    return (h >>> 0) / 4294967296
  }
  const draw = () => {
    const { width, height } = dusk.getBoundingClientRect()
    if (!width || !height) return
    const scale = window.devicePixelRatio || 1
    dusk.width = Math.round(width * scale)
    dusk.height = Math.round(height * scale)
    const ctx = dusk.getContext("2d")
    if (!ctx) return
    ctx.scale(scale, scale)
    const fill = ctx.createLinearGradient(0, 0, 0, height)
    for (const [at, hex] of STOPS) fill.addColorStop(at, hex)
    ctx.fillStyle = fill
    ctx.fillRect(0, 0, width, height)
    ctx.font = `500 ${CELL * 0.8}px ${getComputedStyle(dusk).getPropertyValue("--font-mono") || "monospace"}`
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    const cols = Math.ceil(width / CELL)
    const rows = Math.ceil(height / CELL)
    for (let row = 0; row < rows; row++) {
      const t = (row + 0.5) / rows
      const glyph = colorAt(t).map((v, k) => Math.round(v + (CREAM[k] - v) * 0.6))
      const edge = Math.min(1, (row + 1) / 6, (rows - row) / 6)
      ctx.fillStyle = `rgba(${glyph.join(",")},${(0.18 + 0.3 * t) * edge})`
      for (let col = 0; col < cols; col++) {
        const band = BANDS[Math.min(BANDS.length - 1, Math.max(0, Math.floor(t * (BANDS.length - 1) + (noise(col, row) - 0.5) * 1.2)))]
        ctx.fillText(band[Math.floor(noise(row, col) * band.length)], col * CELL + CELL / 2, row * CELL + CELL / 2)
      }
    }
  }
  // Geist Mono loads after the script runs; draw again once it is in.
  document.fonts?.ready.then(draw)
  if ("ResizeObserver" in window) new ResizeObserver(draw).observe(dusk)
  else draw()
}

// The Markdown sheet: a checkbox on the rendered side and its `- [ ]` on the
// source side are one task.
const sheet = document.querySelector("[data-sheet]")
if (sheet) {
  const boxes = sheet.querySelectorAll("input[data-task]")
  const marks = sheet.querySelectorAll("button[data-task]")
  const devices = sheet.querySelectorAll(".home-sheet-sync li")
  const flash = (el) => {
    el.classList.remove("is-flash")
    void el.offsetWidth
    el.classList.add("is-flash")
  }
  const sync = (i) => {
    marks[i].textContent = boxes[i].checked ? "- [x]" : "- [ ]"
    flash(marks[i])
    devices.forEach(flash)
  }
  boxes.forEach((box, i) => box.addEventListener("change", () => sync(i)))
  marks.forEach((mark, i) => mark.addEventListener("click", () => {
    boxes[i].checked = !boxes[i].checked
    sync(i)
  }))
}
