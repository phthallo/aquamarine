// Behaviour for the sign-in pages and the public home and docs pages.

// Tabs: a [data-tabs] block holds a hidden tablist and the panels it names.
// Without this script the tablist stays hidden and every panel shows.
document.querySelectorAll("[data-tabs]").forEach((root) => {
  const list = root.querySelector("[role=tablist]")
  const tabs = [...list.querySelectorAll("[role=tab]")]
  const select = (tab) => {
    for (const t of tabs) {
      const on = t === tab
      t.setAttribute("aria-selected", String(on))
      t.tabIndex = on ? 0 : -1
      document.getElementById(t.getAttribute("aria-controls")).hidden = !on
    }
  }
  select(tabs.find((t) => t.getAttribute("aria-selected") === "true") || tabs[0])
  list.hidden = false
  root.classList.add("is-tabbed")
  list.addEventListener("click", (event) => {
    const tab = event.target.closest("[role=tab]")
    if (tab) select(tab)
  })
  list.addEventListener("keydown", (event) => {
    const i = tabs.indexOf(event.target)
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[event.key]
    if (i < 0 || next === undefined) return
    event.preventDefault()
    const tab = tabs[(next + tabs.length) % tabs.length]
    select(tab)
    tab.focus()
  })
})

// Copy buttons: [data-copy] copies its own value, else the text of the <pre>
// beside it. Where the clipboard is refused, the text is selected instead.
// They start hidden, since they do nothing without this script.
document.querySelectorAll("[data-copy]").forEach((button) => {
  button.hidden = false
  const label = button.textContent
  let timer
  button.addEventListener("click", async () => {
    const source = button.parentElement.querySelector("pre")
    try {
      await navigator.clipboard.writeText(button.dataset.copy || source.textContent)
      button.textContent = "Copied"
    } catch {
      if (source) window.getSelection().selectAllChildren(source)
      button.textContent = "Selected"
    }
    clearTimeout(timer)
    timer = setTimeout(() => { button.textContent = label }, 2000)
  })
})

// The phone header's menu button (site.css shows it at 640px and below).
// Escape and a click outside close the menu.
document.querySelectorAll(".site-menu-btn").forEach((button) => {
  const header = button.closest(".site-header")
  const isOpen = () => header.classList.contains("is-open")
  const set = (open) => {
    header.classList.toggle("is-open", open)
    button.setAttribute("aria-expanded", String(open))
  }
  const close = (refocus) => {
    if (!isOpen()) return
    set(false)
    if (refocus) button.focus()
  }
  button.addEventListener("click", () => (isOpen() ? close(false) : set(true)))
  // A theme dropdown inside the menu handles its own Escape first.
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented) close(true)
  })
  document.addEventListener("pointerdown", (event) => {
    if (!header.contains(event.target)) close(header.contains(document.activeElement))
  })
  matchMedia("(max-width: 640px)").addEventListener("change", (event) => {
    if (!event.matches) close(false)
  })
})

// Passkey sign-in: POST for the WebAuthn options, navigator.credentials.get,
// POST the assertion, follow the redirect the server answers with.
document.querySelectorAll("[data-passkey]").forEach((root) => {
  if (!window.PublicKeyCredential) {
    root.hidden = true
    return
  }
  const button = root.querySelector("button")
  const status = root.querySelector("[data-passkey-status]")
  const say = (text) => { if (status) status.textContent = text }

  button.addEventListener("click", async (event) => {
    event.preventDefault()
    say("")
    try {
      const options = await post(root.dataset.passkeyOptionsUrl, {})
      const credential = await navigator.credentials.get({ publicKey: decodeGet(options) })
      const result = await post(root.dataset.passkeySubmitUrl, { credential: encode(credential) })
      window.location.assign(result.redirect || window.location.href)
    } catch (error) {
      say(error.name === "NotAllowedError" ? "Cancelled." : (error.message || "That did not work."))
    }
  })
})

// Preselects the browser's timezone in a select that still shows UTC.
document.querySelectorAll("select[data-timezone]").forEach((select) => {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  if (!tz || select.value !== "Etc/UTC") return
  if ([...select.options].some((o) => o.value === tz)) select.value = tz
})

// The workspace picker's filter, matched as the app's switcher matches:
// every typed word in the name, ignoring case and accents. Groups left
// empty hide, and Enter opens the first workspace still shown. Without this
// script the filter stays hidden and every workspace shows.
document.querySelectorAll("[data-ws-filter]").forEach((box) => {
  const input = box.querySelector("input")
  const none = document.querySelector("[data-ws-none]")
  const groups = [...document.querySelectorAll("[data-ws-group]")]
  const fold = (s) => s.toLocaleLowerCase().normalize("NFKD").replace(/\p{M}/gu, "")
  box.hidden = false
  input.addEventListener("input", () => {
    const words = fold(input.value).split(/\s+/).filter(Boolean)
    let shown = 0
    for (const group of groups) {
      let left = 0
      for (const item of group.querySelectorAll("[data-ws-name]")) {
        item.hidden = !words.every((w) => fold(item.dataset.wsName).includes(w))
        if (!item.hidden) left++
      }
      group.hidden = left === 0
      shown += left
    }
    none.hidden = shown > 0
  })
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return
    const first = document.querySelector("[data-ws-group]:not([hidden]) [data-ws-name]:not([hidden]) a")
    if (!first) return
    event.preventDefault()
    first.click()
  })
})

async function post(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "X-CSRF-Token": document.querySelector("meta[name=csrf-token]")?.content },
    body: JSON.stringify(body)
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || "Request failed")
  return data
}

function b64ToBuf(value) {
  const s = value.replace(/-/g, "+").replace(/_/g, "/")
  const bin = atob(s + "=".repeat((4 - (s.length % 4)) % 4))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}

function bufToB64(buffer) {
  return btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function decodeGet(options) {
  return {
    ...options,
    challenge: b64ToBuf(options.challenge),
    allowCredentials: (options.allowCredentials || []).map((c) => ({ ...c, id: b64ToBuf(c.id) }))
  }
}

function encode(credential) {
  const r = credential.response
  const out = { id: credential.id, rawId: bufToB64(credential.rawId), type: credential.type, response: { clientDataJSON: bufToB64(r.clientDataJSON) } }
  if (r.authenticatorData) out.response.authenticatorData = bufToB64(r.authenticatorData)
  if (r.signature) out.response.signature = bufToB64(r.signature)
  if (r.userHandle) out.response.userHandle = bufToB64(r.userHandle)
  return out
}
