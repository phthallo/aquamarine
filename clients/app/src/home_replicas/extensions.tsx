import { createSignal, onCleanup } from "solid-js";
import recipes from "../../../../community/recipes/main.js?raw";
import { HOME_CSS, type Mount } from "./frame";

// Copies of two extension pages, the Recipes extension's recipe and the
// People extension's person. Extensions draw their pages in a sandboxed
// frame, so these copies use the same markup with the extension toolkit's
// classes from app.css and, for Recipes, the extension's own stylesheet,
// read from its source. The markup is a copy and can drift from
// community/*/main.js.

// The CSS the extension passes to aquamarine.ui.style.
const recipeCss = /aquamarine\.ui\.style\(`([\s\S]*?)`\)/.exec(recipes)?.[1] ?? "";

// Each ingredient at four servings and at six, as the extension scales them.
const ONION = ["1 onion", "1½ onions"], TOMATOES = ["800 g tomatoes", "1.2 kg tomatoes"], EGGS = ["6 eggs", "9 eggs"], CUMIN = ["1 tsp cumin", "1½ tsp cumin"];
const INGREDIENTS = [
  { hue: "green", group: "Produce", items: [ONION, TOMATOES] },
  { hue: "blue", group: "Dairy & eggs", items: [EGGS] },
  { hue: "orange", group: "Spices & herbs", items: [CUMIN] }
];

function Recipe() {
  const [six, setSix] = createSignal(true);
  // Shows six servings, and while motion is allowed switches between the
  // recipe's four and six, as the stepper would.
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const timer = setInterval(() => { if (!document.hidden) setSix((s) => !s); }, 4000);
    onCleanup(() => clearInterval(timer));
  }
  const text = (item: string[]) => item[six() ? 1 : 0];
  const chip = (hue: string, item: string[]) => <li class={`ext-dot ext-hue-${hue}`}>{text(item)}</li>;
  return (
    <div class="ext-html">
      <button type="button" class="ext-back">Recipes</button>
      <header class="ext-record-head"><div class="ext-record-title"><h1>Shakshuka</h1></div><div class="actions"><button type="button" class="btn small">Edit</button></div></header>
      <p class="recipe-source">From <button type="button" class="ext-link">recipes.sam.dev</button></p>
      <div class="recipe-bar">
        <span class="recipe-fact"><span class="muted">Prep</span> 10 min</span>
        <span class="recipe-fact"><span class="muted">Cook</span> 25 min</span>
        <span class="recipe-scaler" role="group" aria-label="Servings">
          <button type="button" class="btn-quiet small ext-icon-btn" aria-label="Fewer">−</button>
          <input type="number" value={six() ? 6 : 4} aria-label="Servings" size="3" readOnly />
          <button type="button" class="btn-quiet small ext-icon-btn" aria-label="More">+</button>
          <span>servings</span>
        </span>
        <div class="ext-toggle" role="group" aria-label="Layout"><button aria-pressed="true">Steps</button><button aria-pressed="false">Table</button></div>
      </div>
      <div class="recipe-body">
        <section class="recipe-ingredients">
          <h2 class="ext-subhead">Ingredients</h2>
          {INGREDIENTS.map((g) => <>
            <h3 class={`ext-dot ext-hue-${g.hue}`}>{g.group}</h3>
            <ul class="ext-checklist recipe-checks">{g.items.map((i) => <li><label><input type="checkbox" /><span>{text(i)}</span></label></li>)}</ul>
          </>)}
        </section>
        <section class="recipe-method">
          <h2 class="ext-subhead">Method</h2>
          <ol class="recipe-steps">
            <li><label class="recipe-step-text"><input type="checkbox" aria-label="Done" /><span>Soften the onion. 8 min</span></label><ul class="ext-chips">{chip("green", ONION)}</ul></li>
            <li><label class="recipe-step-text"><input type="checkbox" aria-label="Done" /><span>Add the tomatoes and cumin, then simmer. 10 min</span></label><ul class="ext-chips">{chip("green", TOMATOES)}{chip("orange", CUMIN)}</ul></li>
            <li><label class="recipe-step-text"><input type="checkbox" aria-label="Done" /><span>Crack in the eggs and cover. 6 min</span></label><ul class="ext-chips">{chip("blue", EGGS)}</ul></li>
          </ol>
        </section>
      </div>
    </div>
  );
}

function Person() {
  return (
    <div class="ext-html">
      <button type="button" class="ext-back">People</button>
      <header class="ext-record-head"><span class="ext-avatar large" aria-hidden="true">M</span><div class="ext-record-title"><h1>Mum</h1></div><div class="actions"><button type="button" class="btn small">Edit</button></div></header>
      <dl class="ext-facts-list ext-facts-aligned">
        <dt>Birthday</dt><dd><span>3 March</span></dd>
        <dt>Last talked</dt><dd>29 Nov, Call</dd>
        <dt>Get in touch</dt><dd>Every 7 days</dd>
      </dl>
      <section class="section"><h2>Gift ideas</h2><ul class="ext-list"><li>Blue pottery from the Saturday market</li></ul></section>
      <section class="section"><h2>Money</h2><p>You owe them $40</p></section>
    </div>
  );
}

export function mountExtension(slot: HTMLElement, name: "recipe" | "person", mount: Mount) {
  mount(slot, () => (
    <div class="app-preview is-bare" aria-hidden="true" inert>
      <div class="page ext-view"><div class="ext-view-body">{name === "recipe" ? <Recipe /> : <Person />}</div></div>
    </div>
  ), `${name === "recipe" ? recipeCss : ""}\n${HOME_CSS}`);
}
