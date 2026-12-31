// The home page: tab lists for the sections that switch between copies of
// the app, the audience heading that cycles through its tabs, and the hero's
// app window, which the buttons over it hand to a sample agent. The copies
// themselves are drawn by the client's site script (src/home_preview.tsx);
// everything in them is sample data. The one thing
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
    // A scene of the day starts again when it is picked.
    if (byUser) document.getElementById(tab.getAttribute("aria-controls")).querySelector(".home-day [data-replica]")?.dispatchEvent(new Event("home-reset"))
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
  // Today's pane holds the timeline, or a Needs you page in its place.
  const showToday = (name) => app.querySelectorAll("[data-today]").forEach((el) => { el.hidden = el.dataset.today !== name })
  const showTab = tablist(tabs, (tab) => {
    showToday("")
    $("[data-tab-name]").textContent = tab.textContent
  })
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

  // The buttons over the window. Each shows an agent's session beside it and
  // what the agent left in it: a Needs you page, a note, or an edit waiting
  // in a note. The scenes say what was decided with "home-decided"
  // (clients/app/src/home_replicas/scenes.tsx).
  const agent = document.querySelector("[data-agent]")
  const after = agent.querySelector("[data-after]")
  const runs = [...document.querySelectorAll("[data-run]")]
  const edit = $("[data-edit]")
  const deckLine = $("[data-deck-line]")
  const showEdit = (on) => { edit.hidden = !on; deckLine.hidden = on }
  const scene = (slot) => {
    slot.dispatchEvent(new Event("home-reset"))
    return slot
  }
  const needs = (name) => {
    byId("home-t-today")
    scene($(`[data-today="${name}"]`))
    showToday(name)
  }
  const open = (id) => {
    byId("home-t-notes")
    openDoc(id)
  }
  const RUNS = {
    away: () => needs("sorted"),
    ask: () => open("priya"),
    tasks: () => needs("tasks"),
    edit: () => {
      open("deck")
      scene(edit)
      showEdit(true)
    }
  }
  const run = (button) => {
    runs.forEach((b) => b.setAttribute("aria-pressed", String(b === button)))
    agent.querySelectorAll("[data-log]").forEach((log) => { log.hidden = log.dataset.log !== button.dataset.run })
    after.textContent = ""
    showEdit(false)
    RUNS[button.dataset.run]()
  }
  runs.forEach((b) => b.addEventListener("click", () => run(b)))
  agent.querySelectorAll("[data-again]").forEach((b) => b.addEventListener("click", () => run(runs.find((r) => r.dataset.run === b.closest("[data-log]").dataset.log))))

  // Puts what was accepted into Lists, once: new rows show, moved ones get
  // their project.
  const fill = (ids) => {
    for (const id of ids) {
      const row = $(`[data-task="${id}"]`)
      row.hidden = false
      if (row.dataset.to && !row.querySelector("[data-project]")) {
        const project = document.createElement("em")
        project.dataset.project = ""
        project.textContent = row.dataset.to
        row.querySelector("small").prepend(project)
      }
    }
    app.querySelectorAll("[data-group]").forEach((group) => {
      const count = group.querySelectorAll(".home-trow:not([hidden])").length
      group.hidden = count === 0
      group.querySelector(".home-app-label > span").textContent = count
    })
    $(`[data-task="${ids[0]}"]`).scrollIntoView?.({ block: "nearest", inline: "nearest" })
  }
  app.addEventListener("home-decided", (e) => {
    const { accepted, focused } = e.detail
    const n = accepted.length
    if (e.target === edit) {
      showEdit(false)
      $("[data-deck-where]").textContent = n ? "at the end" : "after the problem slide"
      after.textContent = n ? "Accepted. Launch deck is up to date." : "Dismissed. The note stayed as it was."
      if (focused) $('[data-doc="deck"] .home-app-h1').focus({ preventScroll: true })
      return
    }
    const moved = e.target.dataset.today === "sorted"
    if (!n) {
      after.textContent = moved ? "Dismissed. Nothing changed." : "Dismissed. Nothing was added."
      return
    }
    byId("home-t-lists")
    fill(accepted)
    after.textContent = `${moved ? "Moved" : "Added"} ${n}. ${n === 1 ? "It’s" : "They’re"} in Lists.`
    if (focused) $("#home-t-lists").focus({ preventScroll: true })
  })
  app.inert = false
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
