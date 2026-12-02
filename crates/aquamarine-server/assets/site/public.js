// Behaviour for the sign-in pages, which are the only HTML Rails still renders.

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
