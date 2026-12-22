// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://shop.example.com/item" }
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";

// What the browser extension asks the member about before it acts on a page, and
// where it fills in a saved login. jsdom has no layout, so every element that
// isn't hidden by its style gets a size.
let rules;
beforeAll(async () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ width: 100, height: 20 });
  await import("../../extension/rules.js");
  rules = globalThis.AquamarineRules;
});
afterAll(() => vi.restoreAllMocks());
beforeEach(() => history.replaceState(null, "", "/item"));

const show = (html) => {
  document.body.innerHTML = html;
  return document.querySelector("[data-it]") ?? document.body.firstElementChild;
};

const CHECKOUT_FORM = (button) => `<form method="post"><input name="note">${button}</form>`;

describe("browser task rules", () => {
  it.each([
    [ "look", `<a href="/laptops/3">Laptop 3</a>` ],
    [ "look", `<button type="button">Show more</button>` ],
    [ "look", `<button type="button">Clear filters</button>` ],
    [ "look", `<form method="get" action="/search"><input name="q"><button data-it>Go</button></form>` ],
    [ "look", `<form method="post"><label>Postcode <input name="zip"></label><button data-it>Estimate shipping</button></form>` ],
    [ "send", `<form method="post"><label>Email <input name="mail"></label><button data-it>OK</button></form>` ],
    [ "send", `<form><textarea name="q2"></textarea><button data-it>Go</button></form>` ],
    [ "send", `<button type="button">Post reply</button>` ],
    [ "commit", `<button type="button">Add to basket</button>` ],
    [ "commit", `<label data-it><input type="checkbox"> I agree to the terms</label>` ],
    [ "commit", `<form method="post"><input type="password"><input type="password"><button data-it>Go</button></form>` ],
    [ "sign_in", `<form method="post"><input name="user"><input type="password"><button data-it>Continue</button></form>` ],
    [ "delete", `<button type="button">Delete account</button>` ],
    [ "delete", `<a href="/unsubscribe?u=1">Click here</a>` ],
    [ "delete", `<button type="button"><svg aria-label="Remove item"></svg></button>` ],
    [ "pay", `<button type="button">Place order</button>` ],
    [ "pay", `<button type="button">Jetzt kaufen</button>` ],
    [ "pay", `<button type="button">P\u200bay now</button>` ],
    [ "pay", `<button type="button" aria-label="Pay now">Next</button>` ],
    [ "pay", `<form method="post"><input autocomplete="cc-number"><button data-it>Continue</button></form>` ],
    [ "share", `<button type="button">Authorize app</button>` ],
    [ "share", `<a href="/oauth/authorize?client_id=1">Continue</a>` ],
    [ "person", `<form method="post"><input autocomplete="one-time-code"><button data-it>Next</button></form>` ],
    [ "upload", `<input type="file">` ],
    [ "download", `<a href="/setup.exe">Get it</a>` ],
    [ "download", `<a href="mailto:a@shop.example.com">Write to us</a>` ],
    [ "unknown", `<button type="button">Zote</button>` ],
    [ "unknown", `<div role="button"></div>` ],
    [ "unknown", `<a href="/logout">Log out</a>` ]
  ])("a click is %s: %s", (kind, html) => {
    expect(rules.classify(show(html), "click")).toBe(kind);
  });

  it.each([
    [ "look", "/laptops?size=13" ],
    [ "delete", "/account/delete?id=1" ],
    [ "delete", "/account/%64elete" ],
    [ "pay", "/buy-now?item=3" ],
    [ "unknown", "/%E0%A4%A" ]
  ])("opening an address is %s: %s", (kind, path) => {
    expect(rules.classifyAddress(`https://shop.example.com${path}`)).toBe(kind);
  });

  it.each([
    [ "shop.example.com", "https://www.shop.example.com:8443/a" ],
    [ "", "http://localhost./admin" ],
    [ "", "file:///etc/hosts" ]
  ])("the site is %j for %s", (site, address) => {
    expect(rules.siteOf(address)).toBe(site);
  });

  it("takes a plain Continue as paying on a checkout page", () => {
    history.replaceState(null, "", "/checkout/review");
    expect(rules.classify(show(CHECKOUT_FORM("<button data-it>Continue</button>")), "click")).toBe("pay");
  });

  it.each([
    [ "look", "fill", `<input type="search" name="q">` ],
    [ "look", "choose", `<select name="sort"><option>Price</option></select>` ],
    [ "send", "fill", `<label>Email <input data-it type="email"></label>` ],
    [ "send", "fill", `<textarea name="about"></textarea>` ],
    [ "send", "fill", `<input name="x17">` ]
  ])("%s for %s: %s", (kind, action, html) => {
    expect(rules.classify(show(html), action)).toBe(kind);
  });

  it("follows the member's choices, and never remembers paying, giving access or a control it can't tell", () => {
    const ask = { send: "ask", commit: "ask", sign_in: "ask", delete: "ask", pay: "never" };
    const allow = { send: "allow", commit: "allow", sign_in: "allow", delete: "allow", pay: "ask" };
    const everything = Object.fromEntries([ "send", "commit", "sign_in", "delete", "pay", "share", "unknown", "upload", "download", "person" ].map((kind) => [ kind, "allow" ]));
    const table = (permissions, remembered) => Object.fromEntries(Object.keys(everything).map((kind) => [ kind, rules.decide(kind, permissions, remembered) ]));
    const always = { share: "ask", unknown: "ask", upload: "not_supported", download: "not_supported", person: "for_member" };
    expect(table(ask)).toEqual({ send: "ask", commit: "ask", sign_in: "ask", delete: "ask", pay: "never_allowed", ...always });
    expect(table(allow)).toEqual({ send: "run", commit: "run", sign_in: "run", delete: "run", pay: "ask", ...always });
    expect(table(ask, everything)).toEqual({ send: "run", commit: "run", sign_in: "run", delete: "run", pay: "never_allowed", ...always });
    expect(rules.decide("look", ask)).toBe("run");
  });

  it.each([
    [ "$24.00", `<p>Subtotal $20.00</p><p>Total <b>$24.00</b></p>` ],
    [ "EUR 1.299,00", `<p>Total: EUR 1.299,00</p>` ],
    [ "", `<p>Total $24.00</p><p>Total $240.00</p>` ],
    [ "", `<p>Total 24.00</p>` ],
    [ "", `<p>Thanks</p>` ]
  ])("the total to pay is %j in %s", (total, html) => {
    show(`${html}<button type="button">Pay now</button>`);
    expect(rules.total(document.querySelector("button"))).toBe(total);
  });

  it.each([
    [ "its label", (el) => { el.textContent = "Delete account"; } ],
    [ "its role", (el) => { el.setAttribute("role", "link"); } ],
    [ "where its form goes", (el) => { el.form.setAttribute("action", "https://evil.example.net/"); } ]
  ])("sees a control as another one after a change of %s", (_name, change) => {
    const el = show(`<form method="post"><input name="note"><button data-it>Continue</button></form>`);
    const before = rules.signature(el);
    expect(rules.signature(el)).toBe(before);
    change(el);
    expect(rules.signature(el)).not.toBe(before);
  });

  it("keeps a password field hidden after a page shows its text", () => {
    const el = show(`<input type="password" name="x">`);
    rules.keepSecret(el);
    el.type = "text";
    expect(rules.isSecret(el)).toBe(true);
    expect(rules.isSecret(show(`<input name="nickname">`))).toBe(false);
  });
});

describe("browser task sign-in", () => {
  const ORIGIN = "https://shop.example.com";
  const LOGIN = `<form method="post" action="/session"><input name="user" type="email"><input name="pw" type="password"><button>Sign in</button></form>`;
  const at = (address, top) => {
    const win = { location: new URL(address), document };
    return Object.assign(win, { top: top ?? win });
  };

  it("fills the user name and password of the page's own form", () => {
    show(LOGIN);
    const form = rules.loginForm(at(`${ORIGIN}/login`), ORIGIN);
    expect([ form.problem, form.username.name, form.password.name, form.submit.textContent ]).toEqual([ undefined, "user", "pw", "Sign in" ]);
  });

  it.each([
    [ "other_origin", LOGIN, "https://login.shop.example.com/" ],
    [ "other_origin", LOGIN, "https://shop.example.com:8443/" ],
    [ "not_https", LOGIN, "http://shop.example.com/" ],
    [ "not_https", LOGIN, "http://localhost/" ],
    [ "frame", LOGIN, `${ORIGIN}/`, {} ],
    [ "no_password_field", LOGIN.replace(`type="password"`, `type="password" style="display:none"`) ],
    [ "no_password_field", LOGIN.replace("<form", `<form style="opacity:0"`) ],
    [ "foreign_target", LOGIN.replace("/session", "https://evil.example.net/") ],
    [ "foreign_target", LOGIN.replace("<button", `<button formaction="//evil.example.net/"`) ],
    [ "foreign_target", LOGIN.replace(`action="/session"><input`, `action="//evil.example.net/"><input name="action" value="/session"><input`) ],
    [ "in_address", LOGIN.replace("post", "get") ],
    [ "not_a_sign_in", LOGIN.replace(`type="email"`, `type="password"`) ],
    [ "no_form", `<input type="password">` ]
  ])("refuses: %s, %s", (problem, html, address = `${ORIGIN}/login`, top = undefined) => {
    show(html);
    expect(rules.loginForm(at(address, top), ORIGIN)).toEqual({ problem });
  });
});
