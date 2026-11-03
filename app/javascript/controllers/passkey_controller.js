import { Controller } from "@hotwired/stimulus"

// WebAuthn ceremonies. mode "signin": options → navigator.credentials.get →
// POST. mode "register": options → navigator.credentials.create → POST.
export default class extends Controller {
  static targets = ["button", "status", "name"]
  static values = { optionsUrl: String, submitUrl: String, mode: String }

  connect() {
    if (!window.PublicKeyCredential) {
      this.buttonTargets.forEach((b) => (b.hidden = true))
      if (this.hasStatusTarget) this.statusTarget.textContent = "This browser has no passkey support."
    }
  }

  async run(event) {
    event.preventDefault()
    this.say("")
    try {
      const options = await this.post(this.optionsUrlValue, {})
      let credential
      if (this.modeValue === "register") {
        credential = await navigator.credentials.create({ publicKey: this.decodeCreate(options) })
      } else {
        credential = await navigator.credentials.get({ publicKey: this.decodeGet(options) })
      }
      const body = { credential: this.encode(credential) }
      if (this.hasNameTarget) body.name = this.nameTarget.value
      const result = await this.post(this.submitUrlValue, body)
      if (result.redirect) window.Turbo.visit(result.redirect)
      else window.Turbo.visit(window.location.href, { action: "replace" })
    } catch (error) {
      this.say(error.name === "NotAllowedError" ? "Cancelled." : (error.message || "That did not work."))
    }
  }

  say(text) {
    if (this.hasStatusTarget) this.statusTarget.textContent = text
  }

  async post(url, body) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "X-CSRF-Token": document.querySelector("meta[name=csrf-token]")?.content },
      body: JSON.stringify(body)
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.error || "Request failed")
    return data
  }

  b64ToBuf(value) {
    const s = value.replace(/-/g, "+").replace(/_/g, "/")
    const bin = atob(s + "=".repeat((4 - (s.length % 4)) % 4))
    return Uint8Array.from(bin, (c) => c.charCodeAt(0))
  }

  bufToB64(buffer) {
    return btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  }

  decodeCreate(options) {
    return {
      ...options,
      challenge: this.b64ToBuf(options.challenge),
      user: { ...options.user, id: this.b64ToBuf(options.user.id) },
      excludeCredentials: (options.excludeCredentials || []).map((c) => ({ ...c, id: this.b64ToBuf(c.id) }))
    }
  }

  decodeGet(options) {
    return {
      ...options,
      challenge: this.b64ToBuf(options.challenge),
      allowCredentials: (options.allowCredentials || []).map((c) => ({ ...c, id: this.b64ToBuf(c.id) }))
    }
  }

  encode(credential) {
    const r = credential.response
    const out = { id: credential.id, rawId: this.bufToB64(credential.rawId), type: credential.type, response: { clientDataJSON: this.bufToB64(r.clientDataJSON) } }
    if (r.attestationObject) out.response.attestationObject = this.bufToB64(r.attestationObject)
    if (r.authenticatorData) out.response.authenticatorData = this.bufToB64(r.authenticatorData)
    if (r.signature) out.response.signature = this.bufToB64(r.signature)
    if (r.userHandle) out.response.userHandle = this.bufToB64(r.userHandle)
    return out
  }
}
