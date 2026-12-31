// Recipes: a tab that lists recipes, shows one as steps or as a table where
// each step spans the ingredients and earlier steps it combines, and edits
// them. Paths: "" (list), "<id>", "<id>/edit", "new".
const COLLECTION = "recipes";

aquamarine.ui.style(`
.recipe-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 20px; margin: 0 0 16px; font-variant-numeric: tabular-nums; }
.recipe-bar > .ext-toggle { margin-left: auto; }
.recipe-fact { white-space: nowrap; }
.recipe-scaler { display: inline-flex; align-items: center; gap: 4px; }
.recipe-scaler input[type="number"] { width: calc(4ch + 14px); min-height: var(--btn-h-sm); padding: 0 6px; text-align: center; appearance: textfield; -moz-appearance: textfield; }
.recipe-scaler input[type="number"]::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
.recipe-scaler span { margin: 0 4px; }
.recipe-source { margin: 0 0 12px; font-size: var(--text-sm); color: var(--ink-3); }
.recipe-photo { margin: 0 0 16px; }
.recipe-photo img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: var(--radius); }
:is([data-tile="compact"], [data-tile="medium"]) .recipe-photo img { aspect-ratio: 16 / 9; }
.recipe-thumb { flex: none; width: 48px; height: 48px; overflow: hidden; border-radius: var(--radius); background: var(--surface-2); }
.recipe-thumb img { width: 48px; height: 48px; object-fit: cover; border-radius: 0; }
.recipe-body { display: grid; grid-template-columns: minmax(200px, 1fr) 2fr; gap: 32px; align-items: start; }
.recipe-lead { align-self: stretch; }
.recipe-ingredients { position: sticky; top: 16px; }
.recipe-facts { display: inline-flex; flex-wrap: wrap; gap: 4px 20px; }
.recipe-foot { margin-top: 24px; }
.recipe-uses-line { margin: 2px 0 0 21px; }
.recipe-use { display: inline-block; max-width: 100%; }
[data-tile="compact"] .recipe-bar { column-gap: 8px; }
[data-tile="compact"] .recipe-scaler { gap: 0; }
[data-tile="compact"] .recipe-scaler > button:first-child { justify-content: flex-start; }
.recipe-photo:not(.recipe-lead *) { max-width: 420px; }
[data-tile="compact"] .recipe-facts { flex-basis: 100%; }
:is([data-tile="compact"], [data-tile="medium"]) .recipe-body { grid-template-columns: 1fr; gap: 24px; }
:is([data-tile="compact"], [data-tile="medium"]) .recipe-ingredients { position: static; }
.recipe-checks { margin: 0; }
.recipe-step-text { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px; align-items: baseline; align-content: center; cursor: pointer; }
.recipe-step-text input { flex: none; margin: 0; translate: 0 2px; }
.recipe-steps > li:has(.recipe-step-text :checked) { color: var(--ink-3); }
.recipe-steps { padding-left: 22px; margin: 0; list-style: decimal; }
.recipe-steps > li { margin-bottom: 16px; padding-left: 4px; }
.recipe-steps > li::marker { color: var(--ink-3); font-variant-numeric: tabular-nums; font-weight: 600; }
.recipe-step-text { margin: 0 0 6px; line-height: 1.5; }
.recipe-table-wrap { overflow-x: auto; margin-top: 12px; }
.recipe-ingredients h3 { margin: 14px 0 2px; font-size: var(--text-xs); font-weight: 600; color: var(--ink-3); }
.recipe-ingredients > .recipe-ingredients-head + h3 { margin-top: 0; }
.recipe-ingredients-head { position: relative; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.recipe-ingredients-head > h2 { margin: 0; }
details.ext-more.recipe-list { position: static; display: block; margin-block: -6px; }
.recipe-list > .ext-more-items { left: 0; right: 0; min-width: 264px; padding: 12px; }
.recipe-ingredients:has(> .recipe-ingredients-head > .recipe-list[open]) { z-index: 1; }
.recipe-list form { counter-reset: recipe-picked; }
.recipe-list ul { max-height: 300px; margin: -3px; padding: 3px; overflow-y: auto; }
.recipe-list .ext-check { display: flex; gap: 10px; min-height: 28px; color: var(--ink); white-space: normal; overflow-wrap: anywhere; }
.recipe-list .ext-check > span { min-width: 0; }
.recipe-list li input:checked { counter-increment: recipe-picked; }
.recipe-list form:has(li input:checked) .recipe-list-add::after { content: counter(recipe-picked); }
.recipe-list-add { justify-content: center; gap: 4px; }
:is([data-tile="compact"], [data-tile="medium"]) .recipe-list > .ext-more-items { left: auto; width: min(100%, 360px); }
.recipe-legend { list-style: none; margin: 10px 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: var(--text-xs); color: var(--ink-3); }
.recipe-name-row { align-items: flex-end; }
.recipe-name-row > .ext-field { flex: 1 1 240px; }
.recipe-name-row > .ext-photo-field { flex: none; margin: 0; }
.recipe-parsed { margin: -4px 0 0; font-size: var(--text-xs); }
.recipe-edit-steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.recipe-edit-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.recipe-edit-head > .ext-subhead { margin: 0; }
.recipe-edit-tools { display: flex; gap: 2px; }
.ext-row > .recipe-instruction { flex: 4 1 260px; }
.ext-row > .recipe-minutes { flex: 0 0 90px; }
.ext-row > .recipe-import-go { align-self: flex-end; }
.recipe-uses { border: 0; margin: 0; padding: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; }
.recipe-uses legend { float: left; margin-right: 4px; padding: 0; font-size: var(--text-sm); color: var(--ink-2); }
.recipe-uses .recipe-use { display: inline-flex; align-items: center; gap: 8px; min-height: 28px; color: var(--ink); cursor: pointer; }
.recipe-uses input { margin: 0; }
.recipe-table { border-collapse: separate; border-spacing: 2px; margin: -2px; font-size: var(--text-base); }
.recipe-table td { padding: 6px 10px; border-radius: var(--radius-sm); vertical-align: middle; }
.recipe-table .recipe-ingredient { background: var(--surface); min-width: 12em; }
.recipe-table .recipe-step { background: var(--surface-2); font-weight: 500; text-align: center; min-width: 7em; }
.recipe-table .recipe-step .muted { display: block; font-weight: 400; font-size: var(--text-xs); }
.recipe-table .recipe-note td { background: var(--key-pressed); font-weight: 500; }
:is([data-tile="compact"], [data-tile="medium"]) .recipe-table { font-size: var(--text-xs); }
:is([data-tile="compact"], [data-tile="medium"]) .recipe-table td { padding: 4px 6px; }
:is([data-tile="compact"], [data-tile="medium"]) :is(.recipe-table .recipe-step, .recipe-table .recipe-ingredient) { min-width: 0; }
`);

// A deleted recipe's photo stays stored until its Undo has left the screen.
const PHOTO_KEPT_MS = 2 * 60 * 1000;
const UNITS = new Set(["g", "kg", "mg", "ml", "l", "dl", "cl", "tsp", "tbsp", "teaspoon", "teaspoons", "tablespoon", "tablespoons", "cup", "cups", "oz", "lb", "lbs", "pinch", "pinches", "clove", "cloves", "can", "cans", "stick", "sticks", "slice", "slices", "quart", "quarts", "pint", "pints", "large", "medium", "small", "bunch", "handful", "sprig", "sprigs", "dash"]);
const FRACTIONS = [[1 / 8, "⅛"], [1 / 4, "¼"], [1 / 3, "⅓"], [1 / 2, "½"], [2 / 3, "⅔"], [3 / 4, "¾"]];
const GLYPHS = { "⅛": 1 / 8, "¼": 1 / 4, "⅓": 1 / 3, "½": 1 / 2, "⅔": 2 / 3, "¾": 3 / 4 };
// In the order the ingredients list groups them. Must match the manifest enum.
const CATEGORIES = [
  ["produce", "Produce"], ["protein", "Meat, fish & beans"], ["dairy", "Dairy & eggs"], ["grain", "Grains & bread"],
  ["baking", "Baking"], ["spice", "Spices & herbs"], ["sauce", "Sauces & oils"], ["other", "Other"]
];
const CATEGORY_NAMES = new Map(CATEGORIES);
// The app's ext-hue-* colours; "other" keeps the plain dot.
const HUES = { produce: "green", protein: "rose", dairy: "blue", grain: "amber", baking: "teal", spice: "orange", sauce: "violet" };
const dot = (category) => `ext-dot${HUES[category] ? ` ext-hue-${HUES[category]}` : ""}`;
// For ingredients saved without a category. First match wins, so "peanut
// butter" is a sauce, "ground beef" protein and "ground ginger" a spice.
const GUESSES = [
  ["sauce", /\b(sauces?|ketchup|mustard|mayo(nnaise)?|vinegar|oils?|dressing|salsa|paste|syrup|honey|sriracha|miso|tahini|pesto|stock|broth|peanut butter|molasses|worcestershire)\b/],
  ["baking", /\b(flour|baking (powder|soda)|bicarb|yeast|cocoa|cornstarch|cornflour|sugar|vanilla|chocolate|gelatine?|cream of tartar|sprinkles)\b/],
  ["protein", /\b(chicken|beef|pork|lamb|turkey|bacon|sausages?|ham|fish|salmon|tuna|cod|shrimps?|prawns?|tofu|tempeh|beans|lentils|chickpeas|steak|mince|anchov(y|ies))\b/],
  ["produce", /\b((bell|sweet) peppers?|jalape(n|ñ)os?|poblanos?|serranos?)\b/],
  ["spice", /\b(salt|pepper|peppercorns?|cumin|paprika|turmeric|cinnamon|nutmeg|cardamom|coriander|oregano|thyme|basil|rosemary|sage|parsley|cilantro|dill|mint|bay lea(f|ves)|cayenne|garam masala|allspice|seasoning|spices?|herbs?|sumac|saffron|star anise|ground|powder|flakes|seeds)\b/],
  ["dairy", /\b(milk|butter|buttermilk|cream|cheese|yogh?urt|eggs?|yolks?|parmesan|mozzarella|cheddar|ricotta|feta|ghee)\b/],
  ["grain", /\b(rice|pasta|spaghetti|noodles?|bread|breadcrumbs|oats|quinoa|couscous|tortillas?|barley|penne|macaroni|buns?|panko)\b/],
  ["produce", /\b(onions?|garlic|shallots?|tomato(es)?|potato(es)?|carrots?|celery|lettuce|spinach|kale|cabbage|broccoli|cauliflower|zucchini|courgettes?|eggplants?|aubergines?|mushrooms?|cucumbers?|chil(i|e|li)e?s?|lemons?|limes?|oranges?|apples?|bananas?|berries|avocados?|peas|corn|leeks?|scallions?|ginger|squash|pumpkin|beets?|radish(es)?|fruit|vegetables?|zest)\b/]
];
const TIMES = [{ value: "15", label: "15 min or less" }, { value: "30", label: "30 min or less" }, { value: "60", label: "1 h or less" }];

// Per-recipe servings the person picked, the list's filters and sort, and the
// edit form while steps are added, moved or removed. None is worth saving:
// they reset when the app restarts.
const servingsFor = new Map();
const drafts = new Map();

// ui.undo came after Aquamarine 0.1.2. On an app without it, a toast's Undo
// runs through the view's "undo_run" action. Drop this once minAppVersion
// is past 0.1.2.
const undoRuns = new Map();
let undoSeq = 0;
function undoToast(run) {
  if (aquamarine.ui.undo) return aquamarine.ui.undo(run);
  const key = String(++undoSeq);
  undoRuns.set(key, run);
  return { action: "undo_run", value: key };
}
function runUndo(key) {
  const run = undoRuns.get(key);
  undoRuns.delete(key);
  return run ? run() : undefined;
}
// ui.back and ui.empty, drawn by hand on an app older than them.
function backLink(label, go = "") {
  if (aquamarine.ui.back) return aquamarine.ui.back({ label, go });
  return aquamarine.ui.html`<button type="button" class="ext-back" data-go="${go}" data-key="Escape">${label}</button>`;
}
function emptyState(text, { label, go, action } = {}) {
  if (aquamarine.ui.empty) return aquamarine.ui.empty(text, { label, go, action });
  const { html } = aquamarine.ui;
  const button = label == null ? "" : go != null ? html`<button type="button" class="btn" data-go="${go}">${label}</button>` : html`<button type="button" class="btn" data-action="${action}">${label}</button>`;
  return html`<div class="ext-empty"><p>${text}</p>${button}</div>`;
}
let problem = "";
// The field a save was refused for, "name" or a step's index, and why.
let wrong = null;

const { escape } = aquamarine.ui;

function amountText(n) {
  if (n == null || !Number.isFinite(n)) return "";
  if (n >= 10) return String(Math.round(n * 10) / 10);
  const whole = Math.floor(n);
  const rest = n - whole;
  if (rest < 0.04) return String(whole);
  if (rest > 0.96) return String(whole + 1);
  for (const [value, glyph] of FRACTIONS) {
    if (Math.abs(rest - value) < 0.04) return whole ? `${whole}${glyph}` : glyph;
  }
  return String(Math.round(n * 100) / 100);
}

function categoryOf(ing) {
  if (CATEGORY_NAMES.has(ing.category)) return ing.category;
  const food = String(ing.food || "").toLowerCase();
  return (GUESSES.find(([, pattern]) => pattern.test(food)) || ["other"])[0];
}

function ingredientText(ing, scale) {
  const amount = ing.amount == null ? "" : amountText(ing.amount * scale);
  const head = [amount, ing.unit, ing.food].filter(Boolean).map(escape).join(" ");
  return ing.note ? `${head}<span class="muted">, ${escape(ing.note)}</span>` : head;
}

// A line such as "For the icing:" that only heads the ones after it.
const isHeading = (ing) => ing.amount == null && !ing.unit && /:\s*$/.test(ing.food);

// "Add to a list" beside the Ingredients heading: a project and the
// ingredients, all ticked. Each box sends its line as the page shows it, so
// the subtasks have the amounts for the servings on the screen.
function addToList(all, scale) {
  const lines = all.filter((i) => !isHeading(i)).map((i) => {
    const amount = i.amount == null ? "" : amountText(i.amount * scale);
    return [amount, i.unit, i.food].filter(Boolean).join(" ") + (i.note ? `, ${i.note}` : "");
  });
  if (!lines.length) return "";
  return `<details class="ext-more recipe-list"><summary class="btn-quiet small">Add to a list</summary><div class="ext-more-items"><form class="ext-form" data-action="list">` +
    `<div class="ext-field"><span>Add to</span>${aquamarine.ui.recordPicker("project", [], { placeholder: "Choose a project", kinds: ["project"] })}</div>` +
    `<ul class="ext-rows ext-rows-no-dividers" aria-label="Ingredients">${lines.map((line) => `<li><label class="ext-check"><input type="checkbox" name="line[]" value="${escape(line)}" checked><span>${escape(line)}</span></label></li>`).join("")}</ul>` +
    `<button class="btn-primary recipe-list-add">Add</button></form></div></details>`;
}

function totalMinutes(d) {
  return (d.prep_minutes || 0) + (d.cook_minutes || 0) || (d.steps || []).reduce((sum, s) => sum + (s.minutes || 0), 0);
}

function ingredientCount(d) {
  return (d.steps || []).reduce((sum, s) => sum + (s.ingredients || []).length, 0);
}

function minutesText(m) {
  if (!m) return "";
  return m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}` : `${m} min`;
}

// What each step takes in: the steps it names in `uses`, or the last step
// before it that is not a note. A note is a step with no ingredients and
// nothing feeding it, such as preheating the oven.
function inputsOf(steps) {
  const inputs = [];
  const note = [];
  let previous = -1;
  steps.forEach((step, i) => {
    const named = Array.isArray(step.uses) ? step.uses.filter((j) => Number.isInteger(j) && j < i && j >= 0 && !note[j]) : previous >= 0 ? [previous] : [];
    note[i] = !(step.ingredients || []).length && !named.length;
    inputs[i] = named;
    if (!note[i]) previous = i;
  });
  return { inputs, note };
}

// The table layout. Every step that is not a note takes its inputs; a step
// feeds at most one later step, the first that names it. Columns:
// ingredients at 0, a step one right of the furthest thing it combines.
function layout(steps) {
  const { inputs, note } = inputsOf(steps);
  const parent = [];
  inputs.forEach((list, i) => list.forEach((j) => { if (parent[j] == null) parent[j] = i; }));
  const children = steps.map((_, i) => inputs[i].filter((j) => parent[j] === i));
  const column = [];
  steps.forEach((_, i) => { column[i] = note[i] ? 0 : 1 + Math.max(0, ...children[i].map((j) => column[j])); });
  const roots = steps.map((_, i) => i).filter((i) => !note[i] && parent[i] == null);
  const width = 1 + Math.max(0, ...roots.map((i) => column[i]));

  // Rows of cells; a cell is { step } or { ingredient }, with its spans.
  function block(i, colspan) {
    const rows = [];
    for (const j of children[i]) rows.push(...block(j, column[i] - column[j]));
    for (const ingredient of steps[i].ingredients || []) rows.push([{ ingredient, colspan: column[i], rowspan: 1 }]);
    // Every step it names already feeds another step.
    if (!rows.length) rows.push([{ blank: true, colspan: column[i], rowspan: 1 }]);
    rows[0].push({ step: i, colspan, rowspan: rows.length });
    return rows;
  }
  return {
    notes: steps.map((_, i) => i).filter((i) => note[i]),
    width,
    rows: roots.flatMap((i) => block(i, width - column[i]))
  };
}

function stepText(step) {
  return `${escape(step.instruction)}${step.minutes ? ` <span class="muted recipe-use">${minutesText(step.minutes)}</span>` : ""}`;
}

function tableView(recipe, scale) {
  const steps = recipe.steps || [];
  const { notes, width, rows } = layout(steps);
  const head = notes.map((i) => `<tr class="recipe-note"><td colspan="${width}">${stepText(steps[i])}</td></tr>`).join("");
  const body = rows.map((cells) => `<tr>${cells.map((c) => {
    const span = `${c.colspan > 1 ? ` colspan="${c.colspan}"` : ""}${c.rowspan > 1 ? ` rowspan="${c.rowspan}"` : ""}`;
    if (c.blank) return `<td${span}></td>`;
    if (c.ingredient) return `<td class="recipe-ingredient ${dot(categoryOf(c.ingredient))}"${span}>${ingredientText(c.ingredient, scale)}</td>`;
    return `<td class="recipe-step"${span}>${stepText(steps[c.step])}</td>`;
  }).join("")}</tr>`).join("");
  const used = new Set(steps.flatMap((s) => (s.ingredients || []).map(categoryOf)));
  const legend = used.size > 1
    ? `<ul class="recipe-legend" aria-label="Ingredient categories">${CATEGORIES.filter(([id]) => used.has(id)).map(([id, label]) => `<li class="${dot(id)}">${escape(label)}</li>`).join("")}</ul>`
    : "";
  return `<div class="recipe-table-wrap"><table class="recipe-table">${head}${body}</table></div>${legend}`;
}

// Up to this many ingredients read as one list; more are grouped by category.
const MANY = 10;

// Ticking an ingredient or step is only a mark while cooking: it lives in the
// page and clears on the next redraw.
function stepsView(recipe, scale) {
  const steps = recipe.steps || [];
  const all = steps.flatMap((s) => s.ingredients || []);
  const groups = CATEGORIES.map(([id, label]) => [id, label, all.filter((i) => categoryOf(i) === id)]).filter(([, , items]) => items.length);
  const list = all.length
    ? `<section class="recipe-ingredients"><div class="recipe-ingredients-head"><h2 class="ext-subhead">Ingredients</h2>${addToList(all, scale)}</div>${(all.length > MANY ? groups : [["", "", all]]).map(([id, label, items]) =>
        `${label ? `<h3 class="${dot(id)}">${escape(label)}</h3>` : ""}<ul class="ext-checklist recipe-checks">${items.map((i) => `<li><label><input type="checkbox"><span>${ingredientText(i, scale)}</span></label></li>`).join("")}</ul>`).join("")}</section>`
    : "";
  const method = `<section class="recipe-method"><h2 class="ext-subhead">Method</h2><ol class="recipe-steps">${steps.map((step) => {
    // An ingredient's own note can have commas. The separator is inside the
    // span, so no line can start with it.
    const ings = (step.ingredients || []).map((i, n, { length }) => `<span class="recipe-use">${ingredientText(i, scale)}${n < length - 1 ? ";" : ""}</span>`).join(" ");
    return `<li><label class="recipe-step-text"><input type="checkbox" aria-label="Done"><span>${stepText(step)}</span></label>${ings ? `<p class="recipe-uses-line muted">${ings}</p>` : ""}</li>`;
  }).join("")}</ol></section>`;
  const photo = recipe.photo ? `<div class="recipe-photo">${aquamarine.ui.image(recipe.photo, { alt: recipe.name })}</div>` : "";
  return list
    ? `<div class="recipe-body"><div class="recipe-lead">${photo}${list}</div>${method}</div>`
    : `${photo}${method}`;
}

// Recipes with no times set are left out by a time limit and sort last by
// time, since how long they take is unknown.
const recipeList = aquamarine.ui.list({
  id: "recipes",
  placeholder: "Search recipes",
  pageSize: 48,
  text: (r) => [r.data.name, r.data.description, ...(r.tags || []),
    ...(r.data.steps || []).flatMap((s) => [s.instruction, ...(s.ingredients || []).map((i) => i.food)])],
  sorts: [
    { id: "recent", label: "Recently edited", key: (r) => r.updated_at, desc: true },
    { id: "name", label: "Name", key: (r) => r.data.name },
    { id: "quickest", label: "Quickest", key: (r) => totalMinutes(r.data) || null },
    { id: "fewest", label: "Fewest ingredients", key: (r) => ingredientCount(r.data) }
  ],
  filters: [
    {
      id: "tag",
      label: "Tag",
      options: (all) => [...new Set(all.flatMap((r) => r.tags || []))].sort((a, b) => a.localeCompare(b)),
      match: (r, value) => (r.tags || []).includes(value)
    },
    {
      id: "time",
      label: "Time",
      all: "Any time",
      options: TIMES,
      match: (r, value) => { const t = totalMinutes(r.data); return !!t && t <= Number(value); }
    }
  ]
});

function listPage(everyone) {
  const { items: shown, toolbar, more } = recipeList.apply(everyone);
  const items = shown.map((r) => {
    const d = r.data;
    const time = minutesText(totalMinutes(d));
    const menu = aquamarine.ui.contextMenu([
      { label: "Edit", go: `${r.id}/edit` },
      { label: "Delete recipe", action: "delete", value: r.id, danger: true }
    ]);
    return `<li data-record="${COLLECTION}/${escape(r.id)}"><button type="button" data-go="${escape(r.id)}">` +
      (d.photo ? aquamarine.ui.image(d.photo) : '<span class="ext-gallery-blank" data-icon="chef-hat"></span>') +
      `<strong>${escape(d.name)}</strong><span class="muted">${escape(time)}</span></button>${menu}</li>`;
  }).join("");
  const empty = String(everyone.length
    ? emptyState("Nothing matches", { label: "Clear", action: recipeList.clearAction })
    : emptyState("No recipes yet"));
  const actions = `<div class="actions">${aquamarine.ui.overflowMenu([{ label: "New recipe", icon: "plus", go: "new", key: "n", primary: true }])}</div>`;
  return `<header><h1>Recipes</h1>${actions}</header>` +
    toolbar +
    (items ? `<ul class="ext-gallery ext-gallery-covers">${items}</ul>${more}` : empty);
}

function recipePage(record) {
  const d = record.data;
  const base = d.servings || 0;
  const servings = servingsFor.get(record.id) || base;
  const scale = base ? servings / base : 1;
  const view = d.view === "table" ? "table" : "steps";
  const total = (d.prep_minutes || 0) + (d.cook_minutes || 0);
  // One line: times, the servings stepper, then Steps or Table.
  const facts = [
    ["Prep", minutesText(d.prep_minutes)],
    ["Cook", minutesText(d.cook_minutes)],
    ...(d.prep_minutes && d.cook_minutes ? [["Total", minutesText(total)]] : [])
  ].filter(([, v]) => v).map(([k, v]) => `<span class="recipe-fact"><span class="muted">${k}</span> ${escape(v)}</span>`).join("");
  const step = servings >= 2 ? 1 : 0.5;
  const scaler = base
    ? `<span class="recipe-scaler" role="group" aria-label="Servings">` +
        `<button type="button" class="btn-quiet small ext-icon-btn" data-action="servings" data-value="${Math.max(0.5, servings - step)}" aria-label="Fewer"${servings <= 0.5 ? " disabled" : ""}>−</button>` +
        `<input type="number" min="0.25" step="any" value="${escape(servings)}" data-action="servings" aria-label="Servings" size="3">` +
        `<button type="button" class="btn-quiet small ext-icon-btn" data-action="servings" data-value="${servings + step}" aria-label="More">+</button>` +
        `<span>${escape(d.servings_unit || "servings")}</span>` +
        `${servings !== base ? `<button type="button" class="ext-link" data-action="servings" data-value="${escape(base)}">Reset</button>` : ""}` +
      `</span>`
    : "";
  const from = /^https?:\/\//.test(d.source_url || "") ? `From <button type="button" class="ext-link" data-url="${escape(d.source_url)}">${escape(hostname(d.source_url))}</button>` : "";
  const credit = (d.credits || []).length ? `by ${d.credits.map((r) => aquamarine.ui.recordLink(r)).join(", ")}` : "";
  const origin = from || credit ? `<p class="recipe-source">${[from, credit].filter(Boolean).join(", ")}</p>` : "";
  return aquamarine.ui.recordHeader({
      back: { label: "Recipes", go: "" },
      title: d.name,
      record: `recipes/${record.id}`,
      actions: [
        { label: "Edit", icon: "pencil", go: `${record.id}/edit`, key: "e", primary: true },
        { label: "Delete recipe", action: "delete", danger: true }
      ]
    }) +
    (d.description ? `<p class="ext-lede">${escape(d.description)}</p>` : "") +
    `<div class="recipe-bar">${facts ? `<span class="recipe-facts">${facts}</span>` : ""}${scaler}` +
      `<div class="ext-toggle" role="group" aria-label="Layout">` +
        `<button data-action="view" data-value="steps" aria-pressed="${view === "steps"}">Steps</button>` +
        `<button data-action="view" data-value="table" aria-pressed="${view === "table"}">Table</button>` +
      `</div>` +
    `</div>` +
    (view === "table" ? tableView(d, scale) : stepsView(d, scale)) +
    ((record.tags || []).length || origin ? `<div class="recipe-foot">${origin}${(record.tags || []).length ? `<p class="ext-tag-chips">${record.tags.map((t) => aquamarine.ui.tag(t)).join("")}</p>` : ""}</div>` : "") +
    String(aquamarine.ui.section("Linked from", aquamarine.ui.mentions(record.id, { empty: "" })));
}

function hostname(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; }
}

function ingredientLine(i) {
  return `${[i.amount == null ? "" : amountText(i.amount), i.unit, i.food].filter(Boolean).join(" ")}${i.note ? `, ${i.note}` : ""}${CATEGORY_NAMES.has(i.category) ? ` #${i.category}` : ""}`;
}

function parseAmount(tokens) {
  let total = null;
  while (tokens.length) {
    const t = tokens[0];
    let value = null;
    const glyph = [...t].length === 1 ? GLYPHS[t] : null;
    const mixed = /^(\d+)([⅛¼⅓½⅔¾])$/.exec(t);
    if (/^\d+(\.\d+)?$/.test(t)) value = Number(t);
    else if (/^\d+\/\d+$/.test(t)) { const [a, b] = t.split("/").map(Number); value = b ? a / b : null; }
    else if (glyph) value = glyph;
    else if (mixed) value = Number(mixed[1]) + GLYPHS[mixed[2]];
    if (value == null) break;
    total = (total || 0) + value;
    tokens.shift();
  }
  return total == null ? null : Math.round(total * 1000) / 1000;
}

// "2 cups flour, sifted #baking": amount, unit, food, a note after the comma,
// and a category at the end.
function parseIngredient(line) {
  let text = line.replace(/^[-*•]\s+/, "");
  const tag = /(?:^|\s)#([a-z]+)\s*$/i.exec(text);
  const category = tag && CATEGORY_NAMES.has(tag[1].toLowerCase()) ? tag[1].toLowerCase() : "";
  if (category) text = text.slice(0, tag.index);
  const [main, ...rest] = text.split(",");
  const tokens = main.trim().split(/\s+/).filter(Boolean);
  const amount = parseAmount(tokens);
  const unit = tokens.length > 1 && UNITS.has(tokens[0].toLowerCase().replace(/\.$/, "")) ? tokens.shift() : "";
  const out = { food: tokens.join(" ") || main.trim() };
  if (!out.food) return null;
  if (amount != null) out.amount = amount;
  if (unit) out.unit = unit;
  const note = rest.join(",").trim();
  if (note) out.note = note;
  if (category) out.category = category;
  return out;
}

function shortText(text, n = 40) {
  const s = String(text || "").trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s || "Untitled step";
}

// A field's class and message when the last save was refused for it.
const invalid = (at) => (wrong?.at === at ? " invalid" : "");
const reason = (at) => (wrong?.at === at ? `<small class="ext-field-error" role="alert">${escape(wrong.text)}</small>` : "");

// In the form every step after the first lists the earlier steps it takes,
// ticked from what it takes now, so the default never has to be explained.
function stepFieldset(step, i, steps, inputs) {
  const earlier = steps.slice(0, i).map((s, j) =>
    `<label class="recipe-use"><input type="checkbox" name="step_uses_${i}[]" value="${j}"${inputs[i].includes(j) ? " checked" : ""}><span>${j + 1}. ${escape(shortText(s.instruction))}</span></label>`).join("");
  const button = (op, sign, aria) => `<button class="btn-quiet small ext-icon-btn" name="op" value="${op}:${i}" aria-label="${aria} step ${i + 1}" title="${aria}">${sign}</button>`;
  return `<li class="ext-card recipe-edit-step">` +
    `<div class="recipe-edit-head"><h3 class="ext-subhead">Step ${i + 1}</h3><span class="recipe-edit-tools">` +
      (i > 0 ? button("up", "↑", "Move up") : "") +
      (i < steps.length - 1 ? button("down", "↓", "Move down") : "") +
      button("remove", '<span class="ext-icon" data-icon="x"></span>', "Remove") +
    `</span></div>` +
    `<input type="hidden" name="step_index[]" value="${i}">` +
    `<div class="ext-row">` +
      `<label class="ext-field recipe-instruction${invalid(i)}"><span>Instruction</span><textarea name="step_instruction[]" rows="2" maxlength="2000" placeholder="e.g. cream together until fluffy">${escape(step.instruction || "")}</textarea>${reason(i)}</label>` +
      `<label class="ext-field recipe-minutes"><span>Minutes</span><input type="number" name="step_minutes[]" value="${escape(step.minutes ?? "")}" min="0" step="1"></label>` +
    `</div>` +
    `<label class="ext-field"><span>Ingredients it adds, one per line</span><textarea name="step_ingredients[]" data-refresh="preview" rows="${Math.max(2, (step.ingredients || []).length + 1)}" placeholder="e.g. ½ cup butter, softened">${escape((step.ingredients || []).map(ingredientLine).join("\n"))}</textarea></label>` +
    // What the lines were read as, each in its category's colour.
    ((step.ingredients || []).length ? `<ul class="ext-chips recipe-parsed" aria-label="Read as">${step.ingredients.map((g) => `<li class="${dot(categoryOf(g))}" title="${escape(CATEGORY_NAMES.get(categoryOf(g)) || "")}">${ingredientText(g, 1)}</li>`).join("")}</ul>` : "") +
    (earlier ? `<fieldset class="recipe-uses"><legend>Combines</legend>${earlier}</fieldset>` : "") +
  `</li>`;
}

function editPage(record, draft) {
  const d = draft || (record ? { ...record.data, tags: record.tags } : {});
  const photo = record?.data.photo;
  const steps = d.steps && d.steps.length ? d.steps : [{ instruction: "" }];
  const { inputs } = inputsOf(steps);
  const field = (name, label, value, type = "text", extra = "") =>
    `<label class="ext-field"><span>${label}</span><input type="${type}" name="${name}" value="${escape(value ?? "")}"${extra}></label>`;
  const back = record ? { label: record.data.name, go: record.id } : { label: "Recipes", go: "" };
  // Header Save comes first in the form, so Enter presses it, not Add a step.
  return aquamarine.ui.formPage({
    back,
    title: record ? `Edit ${record.data.name}` : "New recipe",
    action: "save",
    error: problem,
    // A draft is the form after Add a step, Import or a failed save: changed already.
    ready: !!draft,
    novalidate: true,
    fields: aquamarine.ui.raw(
    (record ? "" : `<section class="ext-form-section"><div class="ext-row">` +
      `<label class="ext-field"><span>Import from a web page</span><input type="url" name="import_url" value="${escape(draft?.import_url || "")}" placeholder="https://" autocomplete="off"></label>` +
      `<div class="recipe-import-go"><button class="btn" name="op" value="import">Import</button></div>` +
    `</div></section>`) +
    `<section class="ext-form-section">` +
      `<div class="ext-row recipe-name-row">` +
        `<label class="ext-field${invalid("name")}"><span>Name</span><input type="text" name="recipe_name" value="${escape(d.name ?? "")}" maxlength="200" autocomplete="off">${reason("name")}</label>` +
        `<div class="ext-photo-field">` +
          (photo && !draft?.remove_photo ? `<span class="recipe-thumb">${aquamarine.ui.image(photo)}</span>` : "") +
          aquamarine.ui.imageInput("photo", { label: photo ? "Change photo" : "Add a photo" }) +
          (draft?.photo_pending ? `<input type="hidden" name="photo_pending" value="${escape(draft.photo_pending)}"><span class="muted">New photo chosen</span>` : "") +
          (photo ? `<label class="ext-check"><input type="checkbox" name="remove_photo" value="1"${draft?.remove_photo ? " checked" : ""}> Remove photo</label>` : "") +
        `</div>` +
      `</div>` +
      `<label class="ext-field"><span>Description</span><textarea name="description" rows="2" maxlength="2000">${escape(d.description || "")}</textarea></label>` +
      `<div class="ext-row">` +
        field("servings", "Makes", d.servings, "number", " min=\"0\" step=\"any\"") +
        field("servings_unit", "Unit", d.servings_unit, "text", " placeholder=\"servings\" maxlength=\"40\"") +
        field("prep_minutes", "Prep, minutes", d.prep_minutes, "number", " min=\"0\" step=\"1\"") +
        field("cook_minutes", "Cook, minutes", d.cook_minutes, "number", " min=\"0\" step=\"1\"") +
      `</div>` +
      `<div class="ext-row">` +
        field("source_url", "Source", d.source_url, "url", " placeholder=\"https://\"") +
      `</div>` +
      `<label class="ext-field"><span>Tags</span>${aquamarine.ui.tagPicker("tags", d.tags || [], { placeholder: "Add a tag" })}</label>` +
      `<div class="ext-field"><span>Credit</span>${aquamarine.ui.recordPicker("credits", d.credits, { placeholder: "Who this recipe is from" })}</div>` +
    `</section>` +
    `<section class="ext-form-section"><h2>Steps</h2>` +
      `<ol class="recipe-edit-steps">${steps.map((s, i) => stepFieldset(s, i, steps, inputs)).join("")}</ol>` +
      `<div><button class="btn small" name="op" value="add"><span class="ext-icon" data-icon="plus"></span>Add a step</button></div>` +
    `</section>`)
  });
}


// The steps as the form has them, each with every step it takes listed in
// `uses`. The first step has no checkboxes, so it takes nothing.
function formSteps(f) {
  const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
  const instructions = list(f.step_instruction);
  const minutes = list(f.step_minutes);
  const ingredients = list(f.step_ingredients);
  return list(f.step_index).map((_, i) => {
    const step = { instruction: String(instructions[i] || "").trim() };
    const m = parseInt(minutes[i], 10);
    if (m >= 0) step.minutes = m;
    const ings = String(ingredients[i] || "").split("\n").map((l) => l.trim()).filter(Boolean).map(parseIngredient).filter(Boolean);
    if (ings.length) step.ingredients = ings;
    step.uses = list(f[`step_uses_${i}`]).map(Number).filter((j) => Number.isInteger(j) && j >= 0 && j < i);
    return step;
  });
}

// Moves the step at `from` to `to`, renumbering every `uses` so each step
// keeps the inputs it had, minus any that would now come after it.
function moveStep(steps, from, to) {
  const order = steps.map((_, i) => i);
  const [moved] = order.splice(from, 1);
  if (to != null) order.splice(to, 0, moved);
  const where = new Map(order.map((old, i) => [old, i]));
  return order.map((old, i) => ({ ...steps[old], uses: (steps[old].uses || []).filter((j) => where.has(j)).map((j) => where.get(j)).filter((j) => j < i).sort((a, b) => a - b) }));
}

// Drops each `uses` that says only what the step would take anyway, so a
// recipe edited here reads like one an MCP client imported.
function compactUses(steps) {
  const out = steps.map((s) => ({ ...s }));
  out.forEach((step, i) => {
    const uses = step.uses;
    delete step.uses;
    const implied = inputsOf(out.slice(0, i + 1)).inputs[i];
    const same = uses.length === implied.length && uses.every((j, k) => j === implied[k]);
    if (!same) step.uses = uses;
  });
  return out;
}

const PROJECT_REF = /^aquamarine\/project-/;
const RECORD_REF = /^[a-z0-9][a-z0-9-]{1,63}\/[\w-]{1,64}$/;

// Words that say how an ingredient is cut or sized, never which one it is.
const NOT_FOOD = new Set(["fresh", "large", "medium", "small", "chopped", "diced", "sliced", "minced", "ground", "whole", "dried", "unsalted", "salted", "softened", "melted", "room", "temperature", "about", "plus", "more", "for", "and", "the", "with", "into", "optional", "cold", "warm", "hot", "finely", "roughly", "thinly", "packed", "light", "dark", "extra", "virgin", "all-purpose", "purpose"]);

// The words of a food a step would name it by, last word first: "flour"
// before "all-purpose" in "all-purpose flour".
function foodWords(food) {
  return food.toLowerCase().replace(/\([^)]*\)/g, " ").split(/[^a-zà-ÿ-]+/)
    .filter((w) => w.length > 2 && !NOT_FOOD.has(w)).reverse();
}

function mentions(text, word) {
  const singular = word.replace(/(es|s)$/, "");
  return new RegExp(`\\b(${word}|${singular}(e?s)?)\\b`).test(text);
}

// Each ingredient goes to the first step that names it; the ones no step
// names go to the first step that has any, or else the first step, where the
// person can move them.
function assignIngredients(lines, instructions) {
  const steps = instructions.map((instruction) => ({ instruction, ingredients: [] }));
  if (!steps.length) steps.push({ instruction: "", ingredients: [] });
  const texts = steps.map((s) => s.instruction.toLowerCase());
  const left = [];
  for (const line of lines) {
    const ing = parseIngredient(line);
    if (!ing) continue;
    let at = -1;
    for (const word of foodWords(ing.food)) {
      at = texts.findIndex((t) => mentions(t, word));
      if (at >= 0) break;
    }
    if (at >= 0) steps[at].ingredients.push(ing);
    else left.push(ing);
  }
  const home = Math.max(0, steps.findIndex((s) => s.ingredients.length));
  steps[home].ingredients.unshift(...left);
  return steps.map((s) => (s.ingredients.length ? s : { instruction: s.instruction }));
}

// Reading a recipe page: the first schema.org Recipe in its JSON-LD, which
// the server answers cleaned of what a reader would not see. What a page
// says is only data here.
const MAX_STEPS = 100;
const MAX_INGREDIENTS = 200;
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", frac12: "½", frac14: "¼", frac34: "¾", deg: "°" };

function findRecipe(value, depth = 0) {
  if (depth > 6 || !value || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findRecipe(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if ([value["@type"]].flat().includes("Recipe")) return value;
  return findRecipe(value["@graph"] ?? value.mainEntity, depth + 1);
}

// A JSON-LD string, which may hold HTML and entities, as plain text.
function plainText(raw) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (all, name) => {
      if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? all;
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .replace(/\s+/g, " ")
    .trim();
}

const cut = (text, n) => (text.length > n ? text.slice(0, n).trimEnd() : text);

function textList(value) {
  return [value].flat().map(plainText).filter(Boolean);
}

// "1. Whisk" or "Step 2: Bake" without its number.
function stripNumber(line) {
  const m = /^(?:[Ss]tep )?\d+[.):]\s+(.+)$/.exec(line);
  return m ? m[1] : line;
}

// `recipeInstructions`: one text, a list of texts, HowToSteps, or
// HowToSections of steps.
function instructionLines(value, out = [], depth = 0) {
  if (depth > 4 || value == null) return out;
  if (typeof value === "string") {
    for (const line of value.split(/[\r\n]+/)) {
      const text = plainText(line);
      if (text) out.push(stripNumber(text));
    }
  } else if (Array.isArray(value)) {
    for (const item of value) instructionLines(item, out, depth + 1);
  } else if (typeof value === "object") {
    if (value.itemListElement != null) instructionLines(value.itemListElement, out, depth + 1);
    else {
      const step = plainText(value.text) || plainText(value.name);
      if (step) out.push(step);
    }
  }
  return out;
}

// `recipeYield`, such as 4, "4", "4 servings" or ["4", "4 servings"]: the
// first number and the words after it.
function yieldOf(value) {
  if (typeof value === "number") return { servings: value > 0 ? value : null, unit: null };
  let best = { servings: null, unit: null };
  for (const item of [value].flat()) {
    const text = typeof item === "number" ? String(item) : plainText(item);
    const m = /(\d+(?:\.\d+)?)(.*)$/.exec(text);
    const n = m ? Number(m[1]) : 0;
    if (!(n > 0)) continue;
    const unit = m[2].replace(/^[\s\d-]+/, "").split(/[(,;]/)[0].trim();
    if (best.servings == null || (best.unit == null && unit)) best = { servings: n, unit: unit ? cut(unit, 40) : null };
  }
  return best;
}

// An ISO 8601 duration such as "PT1H30M" in whole minutes.
function minutesOf(value) {
  const m = typeof value === "string" ? /^P(?:([\d.]+)D)?(?:T(?:([\d.]+)H)?(?:([\d.]+)M)?(?:([\d.]+)S)?)?$/.exec(value.trim().toUpperCase()) : null;
  if (!m) return null;
  const [, d = 0, h = 0, min = 0, s = 0] = m;
  return Math.round(Number(d) * 1440 + Number(h) * 60 + Number(min) + Number(s) / 60);
}

// The page's recipe as the import fills the form: steps and ingredients as
// the page writes them.
async function readRecipe(url) {
  const page = await aquamarine.web.read(url, { as: "jsonld" });
  const recipe = findRecipe(page.items);
  if (!recipe) throw new Error("This page has no recipe the app can read.");
  const { servings, unit } = yieldOf(recipe.recipeYield);
  return {
    name: cut(plainText(recipe.name), 200),
    description: cut(plainText(recipe.description), 2000) || null,
    servings,
    servings_unit: unit,
    prep_minutes: minutesOf(recipe.prepTime),
    cook_minutes: minutesOf(recipe.cookTime),
    ingredients: textList(recipe.recipeIngredient ?? recipe.ingredients).map((l) => cut(l, 300)).slice(0, MAX_INGREDIENTS),
    steps: instructionLines(recipe.recipeInstructions).slice(0, MAX_STEPS).map((s) => cut(s, 2000)),
    source_url: page.url
  };
}

// The edit form's draft for a recipe `readRecipe` read, to check before saving.
function importedDraft(r) {
  return {
    name: r.name || "",
    description: r.description || null,
    servings: r.servings || null,
    servings_unit: r.servings_unit || null,
    prep_minutes: r.prep_minutes ?? null,
    cook_minutes: r.cook_minutes ?? null,
    source_url: r.source_url || null,
    tags: [],
    credits: [],
    steps: assignIngredients(r.ingredients || [], r.steps || []),
    photo_pending: null,
    remove_photo: false
  };
}

// The edit form's draft for the recipe on the page at `url`.
async function importRecipe(url) {
  return importedDraft(await readRecipe(url));
}

function formToDraft(f) {
  const num = (v) => (v === "" || v == null ? null : Number(v));
  const int = (v) => (v === "" || v == null ? null : Math.round(Number(v)));
  return {
    // The app strips a field called "name", since it would shadow form.name.
    name: String(f.recipe_name || "").trim(),
    description: String(f.description || "").trim() || null,
    servings: num(f.servings) || null,
    servings_unit: String(f.servings_unit || "").trim() || null,
    prep_minutes: int(f.prep_minutes),
    cook_minutes: int(f.cook_minutes),
    source_url: String(f.source_url || "").trim() || null,
    tags: [f.tags].flat().map((t) => String(t ?? "").trim()).filter(Boolean),
    credits: [...new Set([f.credits].flat().map((v) => String(v ?? "")).filter((r) => RECORD_REF.test(r)))].slice(0, 20),
    steps: formSteps(f),
    photo_pending: [f.photo, f.photo_pending].flat().map((v) => String(v || "")).find((v) => v.startsWith("data:image/")) || null,
    remove_photo: [f.remove_photo].flat().some(Boolean)
  };
}

const withoutNulls = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));

aquamarine.views.register({
  id: "recipes",
  name: "Recipes",
  icon: "chef-hat",
  async render({ path }) {
    const [id, sub] = path.split("/");
    if (!(id === "new" || sub === "edit")) drafts.clear();
    try {
      if (!id) {
        return listPage(await aquamarine.records.list(COLLECTION));
      }
      if (id === "new") return editPage(null, drafts.get(path));
      const record = await aquamarine.records.get(COLLECTION, id).catch((e) => {
        if (e.message === "not found") return null;
        throw e;
      });
      if (!record) {
        return String(backLink("Recipes")) + String(emptyState("This recipe was deleted"));
      }
      if (sub === "edit") return editPage(record, drafts.get(path));
      return recipePage(record);
    } finally {
      problem = "";
      wrong = null;
    }
  },
  async action(name, data, { path }) {
    if (name === "undo_run") return runUndo(String(data.value));
    const [id] = path.split("/");
    if (name === "servings") { const n = Number(data.value); if (n > 0) servingsFor.set(id, n); return; }
    if (name === "view") { await aquamarine.records.update(COLLECTION, id, { view: data.value === "table" ? "table" : "steps" }); return; }
    if (name === "list") {
      const lines = [data.line].flat().filter(Boolean);
      const projects = [data.project].flat().filter(Boolean);
      if (!lines.length) throw new Error("Choose an ingredient.");
      // An app older than the picker's `kinds` offers every record.
      if (projects.length > 1 || !projects.every((ref) => PROJECT_REF.test(ref))) throw new Error("Choose one project.");
      const { data: recipe } = await aquamarine.records.get(COLLECTION, id);
      const task = await aquamarine.tasks.create({ title: recipe.name, project_id: projects[0]?.replace(PROJECT_REF, ""), subtasks: lines }).catch((e) => {
        throw e.message === "not found" ? new Error("This project was deleted.") : e;
      });
      const takeBack = () => aquamarine.tasks.delete(task.id);
      // Aquamarine 0.1.12 and older make the task without `subtasks`. Drop
      // this once minAppVersion is past 0.1.12.
      if (!task.subtasks_total) {
        try {
          for (const title of lines) await aquamarine.tasks.create({ title, parent_id: task.id });
        } catch (e) {
          await takeBack().catch(() => {});
          throw e;
        }
      }
      return { toast: { text: `${lines.length} added to the list`, undo: undoToast(async () => { await takeBack(); }) } };
    }
    if (name === "delete") {
      // From a list row's menu the recipe is the value, not the page.
      const target = String(data.value || id);
      const record = await aquamarine.records.get(COLLECTION, target);
      await aquamarine.records.delete(COLLECTION, target);
      let restored = false;
      if (record.data.photo) {
        setTimeout(() => {
          if (!restored) aquamarine.files.delete(record.data.photo).catch(() => {});
        }, PHOTO_KEPT_MS);
      }
      const undo = undoToast(async () => {
        restored = true;
        await aquamarine.records.create(COLLECTION, record.data, { id: record.id, tags: record.tags || [] });
        return { go: record.id };
      });
      return { go: "", toast: { text: `Deleted ${record.data.name}`, undo } };
    }
    // Enter in the address field presses the hidden Save, so a form with an
    // address and no name imports too.
    const importUrl = String(data.import_url || "").trim();
    const saving = !data.op || data.op === "save";
    if (name === "save" && (data.op === "import" || (saving && importUrl && !String(data.recipe_name || "").trim()))) {
      if (!importUrl) { problem = "Paste the address of a recipe page."; drafts.set(path, formToDraft(data)); return; }
      try {
        drafts.set(path, await importRecipe(importUrl));
      } catch (e) {
        drafts.set(path, { ...formToDraft(data), import_url: importUrl });
        problem = e.message || "That page could not be read.";
      }
      return;
    }
    if (name === "save") {
      const draft = formToDraft(data);
      const [op, index] = String(data.op || "save").split(":");
      const at = Number(index);
      if (op === "add") draft.steps.push({ instruction: "", uses: draft.steps.length ? [draft.steps.length - 1] : [] });
      if (op === "remove") draft.steps = moveStep(draft.steps, at, null);
      if (op === "up" && at > 0) draft.steps = moveStep(draft.steps, at, at - 1);
      if (op === "down" && at < draft.steps.length - 1) draft.steps = moveStep(draft.steps, at, at + 1);
      if (op !== "save") { drafts.set(path, draft); return; }
      const steps = draft.steps.filter((s) => s.instruction || s.ingredients);
      if (!draft.name) wrong = { at: "name", text: "Give the recipe a name." };
      else if (steps.some((s) => !s.instruction)) wrong = { at: draft.steps.findIndex((s) => !s.instruction && s.ingredients), text: "Every step needs an instruction." };
      else if (!steps.length) wrong = { at: 0, text: "Add at least one step." };
      if (wrong) { drafts.set(path, draft); return; }
      const { photo_pending, remove_photo, tags, ...fields } = draft;
      // Tags live on the record, not in data; null removes keywords saved before 1.7.
      const recipe = { ...fields, keywords: null, steps: compactUses(moveEmpty(draft.steps)) };
      // Kept until saved, so a failed save still shows what was typed.
      drafts.set(path, draft);
      const before = id === "new" ? null : (await aquamarine.records.get(COLLECTION, id)).data;
      try {
        if (photo_pending) recipe.photo = await aquamarine.files.put(photo_pending);
        else if (remove_photo && before?.photo) recipe.photo = null;
      } catch {
        drafts.set(path, { ...draft, photo_pending: null });
        problem = "That photo could not be saved. Try a smaller one, or save without it.";
        return;
      }
      if (id === "new") {
        const created = await aquamarine.records.create(COLLECTION, withoutNulls(recipe), { tags });
        drafts.delete(path);
        return { go: created.id };
      }
      await aquamarine.records.update(COLLECTION, id, recipe, { tags });
      drafts.delete(path);
      // Only once the recipe no longer points at it.
      if (before?.photo && recipe.photo !== undefined) await aquamarine.files.delete(before.photo).catch(() => {});
      servingsFor.delete(id);
      return { go: id };
    }
  }
});

// "recipe <address>" in Today's box imports the page into the new recipe
// form, as the form's Import does. Apps before readings have no
// `aquamarine.readings`.
if (aquamarine.readings) {
  aquamarine.readings.register({
    id: "recipe",
    preview(text) {
      try {
        const url = new URL(text.trim());
        return /^https?:$/.test(url.protocol) ? { head: "Imports a recipe", parts: [url.host] } : null;
      } catch {
        return null;
      }
    },
    async run(text) {
      const url = text.trim();
      if (!url) {
        problem = "Paste the address of a recipe page.";
        drafts.set("new", importedDraft({}));
      } else {
        try {
          drafts.set("new", await importRecipe(url));
        } catch (e) {
          drafts.set("new", { ...importedDraft({}), import_url: url });
          problem = e.message || "That page could not be read.";
        }
      }
      await aquamarine.workspace.open("ext/recipes/recipes/new");
    }
  });
}

// Removes blank steps, renumbering `uses` as moveStep does.
function moveEmpty(steps) {
  let out = steps;
  for (let i = out.length - 1; i >= 0; i--) if (!out[i].instruction && !out[i].ingredients) out = moveStep(out, i, null);
  return out;
}
