// Decides what a control on a web page would do, and whether that needs the
// member's answer. Runs inside pages, in the extension's own world, and in the
// Task tab. Everything read here is the page's own text: it can make a control
// ask for more, never for less than its structure says.
(() => {
  const clean = (text) => (text ?? "").replace(/[\u00ad\u200b-\u200f\u2060-\u2064\ufeff]/g, "").replace(/\s+/g, " ").trim();
  const plain = (text) => clean(text).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[\u2018\u2019]/g, "'").toLowerCase();
  const tag = (el) => el.tagName.toLowerCase();

  // Called on the prototypes, because a form's own fields can hide its
  // properties: <input name="elements"> replaces form.elements.
  const getter = (proto, name) => { const { get } = Object.getOwnPropertyDescriptor(proto, name); return (el) => get.call(el); };
  const elementsOf = getter(HTMLFormElement.prototype, "elements");
  const parentElementOf = getter(Node.prototype, "parentElement");
  const attr = (el, name) => Element.prototype.getAttribute.call(el, name) ?? "";
  const matches = (el, selector) => Element.prototype.matches.call(el, selector);

  // A leading www. counts as the same site. A host that ends in a dot is refused:
  // "localhost." reaches the same place as "localhost" under another name.
  function siteOf(address) {
    try {
      const url = new URL(address);
      return /^https?:$/.test(url.protocol) && !url.hostname.endsWith(".") ? url.hostname.replace(/^www\./, "") : "";
    } catch {
      return "";
    }
  }

  function parentOf(el) {
    return parentElementOf(el) ?? Node.prototype.getRootNode.call(el).host ?? null;
  }

  const CONTROL = "a[href], button, input, select, textarea, summary, label, option, [onclick], [role=button], [role=link], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=option], [role=tab], [role=switch], [role=checkbox], [role=radio]";

  // The control that a click on `el` would set off.
  function controlOf(el) {
    for (let at = el; at; at = parentOf(at)) {
      if (!matches(at, CONTROL)) continue;
      return tag(at) === "label" ? at.control ?? at : at;
    }
    return el;
  }

  function visible(el) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    for (let at = el; at; at = parentOf(at)) {
      const style = el.ownerDocument.defaultView.getComputedStyle(at);
      if (style.display === "none" || Number(style.opacity || 1) < 0.1) return false;
      if (at === el && [ "hidden", "collapse" ].includes(style.visibility)) return false;
    }
    return true;
  }

  // Every name the page gives a control, the visible one first.
  function names(el) {
    const type = attr(el, "type").toLowerCase();
    const isField = [ "input", "select", "textarea" ].includes(tag(el)) || el.isContentEditable;
    const button = [ "submit", "button", "reset", "image" ].includes(type);
    const labelledBy = attr(el, "aria-labelledby").split(/\s+/).filter(Boolean).map((id) => el.getRootNode().getElementById?.(id)?.textContent);
    return [ ...new Set([
      ...(isField ? [ ...(el.labels ?? []) ].map((label) => label.textContent) : [ el.textContent ]),
      tag(el) === "input" && button ? el.value : "",
      attr(el, "aria-label"),
      ...labelledBy,
      attr(el, "title"),
      isField ? attr(el, "placeholder") : "",
      attr(el, "alt"),
      ...[ ...el.querySelectorAll("img[alt], svg title, [aria-label]") ].map((inner) => attr(inner, "alt") || attr(inner, "aria-label") || inner.textContent)
    ].map(clean).filter(Boolean)) ];
  }

  function label(el) {
    const control = controlOf(el);
    return (names(control)[0] ?? names(el)[0] ?? clean(attr(control, "name"))).slice(0, 120);
  }

  function submits(control) {
    const type = (control.type ?? "").toLowerCase();
    return Boolean(control.form) && ((tag(control) === "button" && type === "submit") || (tag(control) === "input" && [ "submit", "image" ].includes(type)));
  }

  function method(control) {
    return (attr(control, "formmethod") || attr(control.form, "method")).toLowerCase();
  }

  function target(control) {
    const doc = control.ownerDocument;
    const action = (submits(control) && attr(control, "formaction")) || attr(control.form, "action");
    try {
      return new URL(action || doc.location.href, doc.baseURI).href;
    } catch {
      return "";
    }
  }

  // What has to stay the same between a read and an action.
  function signature(el) {
    const control = controlOf(el);
    const form = control.form;
    return JSON.stringify([
      tag(el), names(el), tag(control), names(control),
      attr(control, "role"), control.type ?? "", attr(control, "href"), attr(control, "target"), attr(control, "name"), attr(control, "autocomplete"),
      Boolean(control.disabled), control.hasAttribute("download"),
      form ? [ attr(form, "id"), attr(form, "name"), method(control), target(control), attr(form, "target") ] : null
    ]);
  }

  // Fields

  const SECRET = /passw|passwort|passphrase|\bpwd\b|mot de passe|contrasena|\bsenha\b|wachtwoord|card ?num|cardnumber|\bcc ?(num|number|csc|exp)|\bcv[vc]2?\b|\bcsc\b|security code|kartennummer|numero de (la )?(carte|tarjeta)|\biban\b|account number|routing number|sort code|\bssn\b|social security/;
  const CODE = /one.?time|\botp\b|\b2fa\b|\bmfa\b|(verification|authentication|authenticator|sms|login|sign.?in|security) code|passcode|\bpin\b/;
  const PERSONAL = /\be.?mail\b|\bphone|\bmobile\b|\btel\b|telephone|first ?name|last ?name|full ?name|your ?name|surname|family ?name|given ?name|\bname\b|\baddress|street|birth|\bdob\b|passport|licen[cs]e number|tax (id|number)|company|message|comment|instructions|\bnotes?\b/;
  const ESTIMATE = /post ?(al)? ?code|postcode|\bzip\b|country|region|\bstate\b|province|suburb|\bcity\b|location|quantity|\bqty\b|currency|language|deliver|shipping|\bsize\b|colou?r|\bsort\b|filter|\bprice\b|\bmin\b|\bmax\b/;
  const SEARCH = /\bsearch\b|\bquery\b|^q$|\bfind\b|keyword|suche|recherche|buscar|cerca|zoek/;

  const secrets = new WeakSet();

  function hints(el) {
    return plain([ ...names(el), attr(el, "name"), attr(el, "id") ].join(" ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-.[\]]+/g, " "));
  }

  // A field that ever held a password stays secret when a "show password"
  // button turns it into a plain text field.
  function isSecret(el) {
    if (!el.matches("input, textarea, select")) return false;
    const complete = attr(el, "autocomplete").toLowerCase();
    if (el.type === "password" || /\bcc-|password|one-time-code/.test(complete)) secrets.add(el);
    if (secrets.has(el)) return true;
    if ([ "submit", "button", "reset", "image", "checkbox", "radio", "file" ].includes(el.type)) return false;
    const text = hints(el);
    return SECRET.test(text) || CODE.test(text);
  }
  const keepSecret = (el) => { secrets.add(el); };

  function isCode(el) {
    return el.matches("input") && (/one-time-code/.test(attr(el, "autocomplete").toLowerCase()) || (el.type !== "password" && CODE.test(hints(el))));
  }
  function isCard(el) {
    return el.matches("input") && (/\bcc-(number|csc)/.test(attr(el, "autocomplete").toLowerCase()) || /card ?num|cardnumber|\bcc ?(num|number|csc)|\bcv[vc]2?\b|\bcsc\b|kartennummer/.test(hints(el)));
  }

  function fieldsOf(form) {
    return [ ...elementsOf(form) ].filter((el) => el.matches("input, select, textarea") && ![ "hidden", "submit", "button", "reset", "image" ].includes(el.type) && visible(el));
  }

  function isSearchField(el) {
    return el.type === "search" || attr(el, "role") === "searchbox" || Boolean(el.closest("[role=search], search")) || SEARCH.test(hints(el));
  }
  function isHarmlessField(el) {
    if (el.type === "checkbox" || el.type === "radio") return !ACCEPT.test(plain(names(el).join(" ")));
    if (tag(el) === "textarea" || isSecret(el) || PERSONAL.test(hints(el)) || [ "email", "tel" ].includes(el.type)) return false;
    return isSearchField(el) || el.type === "number" || el.type === "range" || tag(el) === "select" || ESTIMATE.test(hints(el));
  }

  // Buttons and links

  const PERSON = /not a robot|captcha|verify (that )?you('re| are) (a )?human|human verification/;
  const SHARE = /\bauthori[sz]e\b|\bgrant\b|\b(allow|give|request) (full )?access\b|^allow$|\binvite\b|\bshare\b|\bmake (public|admin|owner)\b|\btransfer (ownership|account)\b|\b(connect|link) (your |an? |my )?(account|app)\b|\b(sign in|log in|sign up|continue|register) with\b|\badd (user|member|collaborator|admin)\b/;
  const PAY = /(?<!(how|ways) to )\bpay\b|\bplace (your |my |the )?(order|bid)\b|\b(submit|complete|confirm|finish|finali[sz]e) (your |my |the |and )?(order|purchase|payment|pay|buy|checkout|booking|reservation)\b|\b(buy|order|purchase) (it )?now\b|\bbuy with\b|\b1-click\b|\bone.click\b|\bstart (your |my )?(\S+ )?trial\b|\bsend money\b|\btransfer (money|funds)\b|zahlungspflichtig|jetzt (kaufen|bezahlen|bestellen)|\bbezahlen\b|kostenpflichtig|\b(payer|acheter|commander)\b|\b(pagar|comprar|realizar pedido)\b|\b(paga|acquista|ordina)\b|\b(betalen|afrekenen|bestellen)\b/;
  const BUY = /^(buy|purchase|donate|tip|bid)\b/;
  const SPEND = /^(order|book|reserve|rent|hire|upgrade|top up|renew)\b(?! (status|history|tracking|number|details|by|summary|reviews?)\b)/;
  const DELETE = /\bdelete\b|\bremove\b|\berase\b|\bdeactivate\b|\bdestroy\b|\brevoke\b|\bdiscard\b|\bunsubscribe\b|\bunfollow\b|\bcancel (?!(and )?(close|go back)$)\S|\bclose (my |your |this |the )?account\b|\b(empty|clear)\b(?! filter)|\breset\b(?! filter)|\bleave\b(?! an? )|\bend (my |your )?(plan|membership|subscription)\b|\bloschen\b|\bkundigen\b|\bstornieren\b|\bsupprimer\b|\bresilier\b|\beliminar\b|\bborrar\b|\belimina\b|\bverwijderen\b/;
  const ACCEPT = /\bagree\b|\baccept\b|\bconsent\b|\bi have read\b|terms (and|of|&)|\bakzeptieren\b|\bzustimmen\b|\baccepter\b|\baceptar\b|\baccetta\b|\baccepteren\b/;
  const COMMIT = /\badd(ed)? .{0,60}?\bto (your |my |the )?(cart|basket|bag|trolley|order)\b|in den (warenkorb|einkaufswagen)|ajouter au panier|(anadir|agregar) (a la cesta|al carrito)|aggiungi al carrello|in winkelwagen/;
  const ACCOUNT = /\b(create|open) (an? |your |my |new |free )*account\b|\bsign ?up\b|\bregister\b|\bjoin\b/;
  const FILTERS = /^(apply|clear|reset|remove)( all)?( the)? filters?$/;
  const SIGN_IN = /^(sign|log) ?in\b|^log ?on\b|^anmelden$|^einloggen$|^se connecter$|^iniciar sesion$|^accedi$|^inloggen$/;
  const SIGN_OUT = /\b(sign|log) ?(out|off)\b/;
  const SEND = /\bsend\b|\bsubmit\b|\bpost\b|\breply\b|\bcomment\b|\bpublish\b|\bmessage\b|\bapply\b(?! filters?)|\bsave\b|\bupdate\b|\bsubscribe\b|\bfollow\b|^(like|vote|rate|report|contact|enquire|request)\b/;
  const GO_ON = /^(continue|confirm|next|proceed|submit|finish|complete|review|go|ok|okay|yes|weiter|continuer|continuar|continua|doorgaan)\b/;
  const HARMLESS = /^(search|find|filter|sort)( .{0,40})?$|^(show|view|see|hide|open|expand|collapse)( .{0,60})?$|^(read|load) (more|less|all)( .{0,40})?$|^(more|less|menu|main menu|navigation|next|previous|prev|back|close|dismiss|details|more (info|information|details|options)|learn more|help|no,? thanks|not now|skip|maybe later|zoom( in| out)?|play|pause|mute|unmute|print|copy( link)?|got it)$|^(next|previous|close|back to) (page|slide|image|photo|dialog|menu|results|top|month|day|week)$|^(page )?\d{1,4}$|^(reject|decline|refuse)( all)?( optional)?( cookies)?$|^(only |use )?(necessary|essential)( cookies)?( only)?$|^(estimate|calculate|check)( (delivery|shipping|postage|availability|stock))?( cost| costs)?$/;
  const PATH = {
    share: /(^|[/_.?&=-])(authori[sz]e|oauth\d?|invite|grant)($|[/_.?&=-])/,
    pay: /(^|[/_.?&=-])(buy-?now|place-?order|one-?click|pay-?now|complete-?(order|purchase))($|[/_.?&=-])/,
    delete: /(^|[/_.?&=-])(delete|destroy|remove|unsubscribe|deactivate|revoke|cancel)($|[/_.?&=-])/,
    commit: /(^|[/_.?&=-])(add-?to-?(cart|basket|bag)|(cart|basket|bag)\/add|accept)($|[/_.?&=-])/,
    unknown: /(^|[/_.?&=-])(log-?out|sign-?out|confirm|approve|verify|activate)($|[/_.?&=-])/
  };
  const CHECKOUT = /(^|[/_.-])(checkout|payment|pay|billing|place-?order|kasse|caisse|pago|betaling)($|[/_.?-])/;

  function byWords(words, isLink) {
    if (PERSON.test(words)) return "person";
    if (PAY.test(words)) return "pay";
    if (SHARE.test(words)) return "share";
    if (DELETE.test(words) && !FILTERS.test(words)) return "delete";
    if (COMMIT.test(words)) return "commit";
    if (SIGN_OUT.test(words) || SPEND.test(words)) return "unknown";
    if (BUY.test(words)) return isLink ? "unknown" : "pay";
    // A link to a sign-up page or to the terms only opens it.
    if (!isLink && (ACCEPT.test(words) || ACCOUNT.test(words))) return "commit";
    return "";
  }

  // What opening an address would do, as far as the address says it.
  function classifyAddress(address, base) {
    let url;
    try { url = new URL(address, base); } catch { return "unknown"; }
    if (!/^https?:$/.test(url.protocol)) return "download";
    let path = url.pathname + url.search;
    try { path = decodeURIComponent(path); } catch { return "unknown"; }
    if (/\.(zip|exe|dmg|msi|pkg|deb|rpm|apk|iso|7z|rar|tar|gz|docx?|xlsx?|pptx?)$/i.test(url.pathname)) return "download";
    return Object.keys(PATH).find((kind) => PATH[kind].test(plain(path))) ?? "look";
  }

  function classifyLink(link, words) {
    if (link.hasAttribute("download")) return "download";
    const byAddress = classifyAddress(attr(link, "href"), link.baseURI);
    return byAddress === "download" ? byAddress : byWords(words, true) || byAddress;
  }

  function classifySubmit(control, words) {
    const form = control.form;
    const fields = fieldsOf(form);
    if (fields.some(isCode)) return "person";
    if (fields.some(isCard)) return "pay";
    const passwords = fields.filter((el) => el.type === "password");
    const named = byWords(words);
    if (named) return named;
    if (onCheckout(control) && GO_ON.test(words)) return "pay";
    if (passwords.length) return passwords.length > 1 || passwords.some((el) => /new-password/.test(attr(el, "autocomplete"))) ? "commit" : "sign_in";
    if (SIGN_IN.test(words)) return "sign_in";
    if (SEND.test(words)) return "send";
    // Scripts often handle a form without a method, so only an explicit "get" counts.
    if (fields.length && fields.every(isHarmlessField) && (method(control) === "get" || fields.some(isSearchField) || HARMLESS.test(words) || FILTERS.test(words))) return "look";
    return method(control) === "post" || fields.length ? "send" : "unknown";
  }

  function onCheckout(el) {
    const { pathname } = el.ownerDocument.location;
    return CHECKOUT.test(pathname.toLowerCase());
  }

  function classifyClick(el) {
    const control = controlOf(el);
    const all = [ ...new Set([ ...names(control), ...names(el) ].map(plain)) ];
    // A long text belongs to an area of the page and not to one control.
    if (all.some((text) => text.length > 300)) return tag(control) === "a" && control.hasAttribute("href") ? classifyLink(control, "") : "unknown";
    const rank = [ "person", "pay", "share", "upload", "download", "delete", "commit", "sign_in", "send", "unknown", "look" ];
    const kinds = (all.length ? all : [ "" ]).map((words) => classifyControl(control, words));
    return rank.find((kind) => kinds.includes(kind));
  }

  function classifyControl(control, words) {
    const type = (control.type ?? "").toLowerCase();
    const role = attr(control, "role").toLowerCase();
    if (type === "file") return "upload";
    if (tag(control) === "a" && control.hasAttribute("href")) {
      const href = attr(control, "href").trim();
      if (!/^(#|$|javascript:)/i.test(href)) return classifyLink(control, words);
    }
    if (submits(control)) return classifySubmit(control, words);
    if (type === "reset") return "delete";

    const named = byWords(words);
    if (named) return named;
    if (tag(control) === "input" && ![ "button", "image" ].includes(type)) return "look";
    if (tag(control) === "select" || tag(control) === "textarea" || tag(control) === "option" || tag(control) === "summary" || control.isContentEditable) return "look";
    if (onCheckout(control) && GO_ON.test(words)) return "pay";
    if (SIGN_IN.test(words)) return "sign_in";
    if (SEND.test(words)) return "send";
    if (HARMLESS.test(words) || FILTERS.test(words)) return "look";
    if (role === "tab" || role === "option" || role === "radio" || control.hasAttribute("aria-expanded") || control.hasAttribute("aria-haspopup")) return "look";
    return "unknown";
  }

  function classifyField(el) {
    if (el.isContentEditable || tag(el) === "textarea") return isSearchField(el) ? "look" : "send";
    if (isHarmlessField(el)) return tag(el) !== "select" || el.form || ESTIMATE.test(hints(el)) ? "look" : "unknown";
    return "send";
  }

  // action: click, fill or choose
  function classify(el, action) {
    return action === "click" ? classifyClick(el) : classifyField(el);
  }

  // `permissions` are the member's choices for this task, `remembered` the ones
  // kept for this site. Answers "run", "ask" or an error code from actions.json.
  function decide(kind, permissions, remembered = {}) {
    switch (kind) {
      case "look": return "run";
      case "send": case "commit": case "sign_in": case "delete":
        return permissions[kind] === "allow" || remembered[kind] === "allow" ? "run" : "ask";
      case "pay": return permissions.pay === "ask" ? "ask" : "never_allowed";
      case "upload": case "download": return "not_supported";
      case "person": return "for_member";
      default: return "ask";
    }
  }

  // Paying

  const AMOUNT = /(?:\b(?:[A-Z]{3}\s?|[A-Z]{1,2}(?=\$)|kr\s?))?[$€£¥₹]?\s?\d(?:[.,']?\d| (?=\d{3}(?!\d)))*(?:\s?(?:€|kr\b|[A-Z]{3}\b))?/g;
  const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));
  function amounts(text) {
    return [ ...text.matchAll(AMOUNT) ].map(([ found ]) => found.trim()).filter((found) => /[$€£¥₹]|\bkr\b/.test(found) || CURRENCIES.has(found.match(/[A-Z]{3}/)?.[0]));
  }

  // The page's one total with its currency, or "" when there is none or more
  // than one candidate.
  function total(button) {
    const doc = button.ownerDocument;
    const found = amounts(label(button));
    const texts = doc.createTreeWalker(doc.body, 4);
    while (texts.nextNode()) {
      const name = clean(texts.currentNode.data);
      if (!/\b(total|amount due|to pay)\b/i.test(name) || /\bsub.?total\b|\btotal (saving|discount|tax)/i.test(name)) continue;
      // The amount is beside the word, a few elements up at most.
      for (let at = parentElementOf(texts.currentNode), up = 0; at && up < 4; at = parentElementOf(at), up += 1) {
        const text = clean(at.textContent);
        if (text.length > 120 || !visible(at)) break;
        const here = amounts(text);
        if (here.length === 1) found.push(here[0]);
        if (here.length) break;
      }
    }
    const digits = new Set(found.map((amount) => amount.replace(/[^\d.,]/g, "")));
    return digits.size === 1 ? found[0] : "";
  }

  // Card details that the page still wants, in its own fields or in a payment
  // provider's frame, which can't be read.
  function wantsCard(doc) {
    return [ ...doc.querySelectorAll("input") ].some((el) => isCard(el) && visible(el) && !el.value)
      || [ ...doc.querySelectorAll("iframe") ].some((el) => visible(el) && /card.?(number|num)|\bcvc\b|\bcvv\b|secure.{0,20}(card|payment)|hosted.?field/i.test(`${attr(el, "title")} ${attr(el, "name")} ${attr(el, "src")}`));
  }

  // Signing in

  // The fields to fill, or the reason that the login must not be used here.
  // `origin` is the one the login was saved for; without it, only the form is checked.
  function loginForm(win, origin) {
    const { location, document: doc } = win;
    if (win.top !== win) return { problem: "frame" };
    if (location.protocol !== "https:") return { problem: "not_https" };
    if (origin !== undefined && location.origin !== origin) return { problem: "other_origin" };
    const passwords = [ ...doc.querySelectorAll("input[type=password]") ].filter((el) => visible(el) && !el.disabled && !el.readOnly);
    if (!passwords.length) return { problem: "no_password_field" };
    if (passwords.length > 1 || /new-password/.test(attr(passwords[0], "autocomplete"))) return { problem: "not_a_sign_in" };
    const [ password ] = passwords;
    const form = password.form;
    if (!form) return { problem: "no_form" };
    const buttons = [ ...elementsOf(form) ].filter(submits);
    for (const control of [ password, ...buttons ]) {
      let url;
      try { url = new URL(target(control)); } catch { return { problem: "foreign_target" }; }
      if (url.origin !== location.origin) return { problem: "foreign_target" };
      if (method(control) === "get") return { problem: "in_address" };
    }
    const username = fieldsOf(form).filter((el) => el !== password && el.matches("input") && [ "text", "email", "tel" ].includes(el.type)
      && password.compareDocumentPosition(el) & 2 && !isCode(el)).at(-1) ?? null;
    return { username, password, submit: buttons.find(visible) ?? null };
  }

  globalThis.AquamarineRules = { siteOf, controlOf, visible, label, signature, isSecret, keepSecret, classify, classifyAddress, decide, submits, target, total, wantsCard, loginForm, clean };
})();
