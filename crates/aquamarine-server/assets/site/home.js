// The home page: tab lists for the sections that switch between copies of
// the app, the audience heading that cycles through its tabs, and the hero's
// app window. The copies themselves are drawn by the client's site script
// (src/home_preview.tsx); everything in them is sample data. The one thing
// sent anywhere is the launch list's "Notify me" form, at the end.

const still = matchMedia("(prefers-reduced-motion: reduce)")

// A tablist with roving tabindex: arrow keys, Home and End move between the
// shown tabs and select as they go. `onPick` runs for every selection, with
// `byUser` false when the page picked.
function tablist(tabs, onPick = () => {}) {
  const select = (tab, byUser) => {
    for (const t of tabs) {
      const on = t === tab
      t.setAttribute("aria-selected", String(on))
      t.tabIndex = on ? 0 : -1
      document.getElementById(t.getAttribute("aria-controls")).hidden = !on
    }
    onPick(tab, byUser)
  }
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => select(tab, true))
    tab.addEventListener("keydown", (e) => {
      const shown = tabs.filter((t) => t.offsetParent)
      const i = shown.indexOf(tab)
      const to = { ArrowDown: i + 1, ArrowRight: i + 1, ArrowUp: i - 1, ArrowLeft: i - 1, Home: 0, End: shown.length - 1 }[e.key]
      if (to === undefined) return
      e.preventDefault()
      const next = shown[(to + shown.length) % shown.length]
      select(next, true)
      next.focus()
    })
  })
  return select
}

for (const section of document.querySelectorAll("[data-tabs]")) {
  const tabs = [...section.querySelectorAll("[role=tab]")]
  const words = [...section.querySelectorAll(".home-words > span")]
  let stopped = false
  const select = tablist(tabs, (tab, byUser) => {
    const i = tabs.indexOf(tab)
    words.forEach((w, k) => w.classList.toggle("is-on", k === i))
    // Once a visitor picks an audience it stays picked.
    if (byUser) stopped = true
  })
  if (!section.hasAttribute("data-cycle")) continue

  // The heading's last word and the copy beside it move to the next
  // audience every few seconds, while the section is on screen and nothing
  // in it is hovered or focused. Never with reduced motion.
  let onScreen = false
  let hovered = false
  let focused = false
  let timer = 0
  const run = () => {
    clearInterval(timer)
    if (stopped || still.matches || !onScreen || hovered || focused) return
    timer = setInterval(() => {
      if (document.hidden) return
      const i = tabs.findIndex((t) => t.getAttribute("aria-selected") === "true")
      select(tabs[(i + 1) % tabs.length], false)
    }, 4000)
  }
  section.addEventListener("pointerenter", () => { hovered = true; run() })
  section.addEventListener("pointerleave", () => { hovered = false; run() })
  section.addEventListener("focusin", () => { focused = true; run() })
  section.addEventListener("focusout", (e) => { if (!section.contains(e.relatedTarget)) { focused = false; run() } })
  still.addEventListener("change", run)
  tabs.forEach((t) => t.addEventListener("click", run))
  new IntersectionObserver((entries) => { onScreen = entries.some((e) => e.isIntersecting); run() }).observe(section)
}

// The hero's app window: the screens in its sidebar, the note tree, and the
// People pages. Today is the app's own screen, drawn by the site script.
const app = document.querySelector("[data-app]")
if (app) {
  const $ = (s) => app.querySelector(s)
  const tabs = [...app.querySelectorAll("[role=tab]")]
  const showTab = tablist(tabs, (tab) => { $("[data-tab-name]").textContent = tab.textContent })
  const byId = (id) => showTab(document.getElementById(id), true)

  // The Notes screen lists the notes; the tree and the list open one.
  const openDoc = (id) => {
    app.querySelectorAll("[data-doc]").forEach((d) => { d.hidden = d.dataset.doc !== id })
    app.querySelectorAll(".home-tree [data-open-doc]").forEach((b) => b.setAttribute("aria-current", String(b.dataset.openDoc === id)))
    $("[data-tab-name]").textContent = id === "index" ? "Notes" : app.querySelector(`.home-tree [data-open-doc="${id}"]`).textContent
  }
  app.querySelectorAll("[data-open-doc]").forEach((b) => b.addEventListener("click", () => {
    byId("home-t-notes")
    openDoc(b.dataset.openDoc)
  }))
  $("#home-t-notes").addEventListener("click", () => openDoc("index"))

  app.addEventListener("click", (e) => {
    const b = e.target.closest(".home-trow > button")
    if (b) b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"))
  })

  // People: the list, or one person's page in its place. null shows the list.
  const peopleList = $("[data-people-list]")
  const showPerson = (i) => {
    peopleList.hidden = i !== null
    app.querySelectorAll("[data-person-card]").forEach((card) => { card.hidden = card.dataset.personCard !== String(i) })
    if (i !== null) app.querySelector(`[data-person-card="${i}"] [data-people-back]`).focus()
  }
  app.querySelectorAll("[data-person]").forEach((b) => b.addEventListener("click", () => showPerson(Number(b.dataset.person))))
  app.querySelectorAll("[data-people-back]").forEach((b) => b.addEventListener("click", () => {
    const from = b.closest("[data-person-card]").dataset.personCard
    showPerson(null)
    peopleList.querySelector(`[data-person="${from}"]`).focus()
  }))
}

// The launch list's forms. Without this script they post as usual and the
// server sends the page back with the answer in place.
document.querySelectorAll(".notify").forEach((box) => {
  const form = box.querySelector("form")
  const input = form.querySelector('input[type="email"]')
  const error = form.querySelector(".notify-error")
  const done = box.querySelector(".notify-done")
  const button = form.querySelector('button[type="submit"]')
  form.noValidate = true
  const fail = (text) => {
    error.textContent = text
    error.hidden = false
    input.setAttribute("aria-invalid", "true")
    input.focus()
  }
  input.addEventListener("input", () => {
    error.hidden = true
    input.removeAttribute("aria-invalid")
  })
  form.addEventListener("submit", async (e) => {
    e.preventDefault()
    if (!input.value.trim() || !input.checkValidity()) return fail(error.dataset.invalid)
    button.disabled = true
    try {
      const r = await fetch(form.action, { method: "POST", headers: { Accept: "application/json" }, body: new URLSearchParams(new FormData(form)) })
      if (r.ok) {
        form.hidden = true
        done.textContent = done.dataset.thanks
      } else fail(r.status === 422 ? error.dataset.invalid : error.dataset.busy)
    } catch {
      fail(error.dataset.busy)
    } finally {
      button.disabled = false
    }
  })
})
