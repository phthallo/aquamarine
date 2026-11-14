// Recipes: a tab that lists recipes, shows one as steps or as a table of
// steps and what each combines, and edits them. Paths: "" (list), "<id>",
// "<id>/edit", "<id>/delete", "new". Renders are kit trees built with
// aquamarine.ui; every button runs an action, and "go" opens a path.
const COLLECTION = "recipes";
const ui = aquamarine.ui;
const UNITS = new Set(["g", "kg", "mg", "ml", "l", "dl", "cl", "tsp", "tbsp", "teaspoon", "teaspoons", "tablespoon", "tablespoons", "cup", "cups", "oz", "lb", "lbs", "pinch", "pinches", "clove", "cloves", "can", "cans", "stick", "sticks", "slice", "slices", "quart", "quarts", "pint", "pints", "large", "medium", "small", "bunch", "handful", "sprig", "sprigs", "dash"]);
const FRACTIONS = [[1 / 8, "⅛"], [1 / 4, "¼"], [1 / 3, "⅓"], [1 / 2, "½"], [2 / 3, "⅔"], [3 / 4, "¾"]];
const GLYPHS = { "⅛": 1 / 8, "¼": 1 / 4, "⅓": 1 / 3, "½": 1 / 2, "⅔": 2 / 3, "¾": 3 / 4 };
// In the order the ingredients list groups them. Must match the manifest enum.
const CATEGORIES = [
  ["produce", "Produce"], ["protein", "Meat, fish & beans"], ["dairy", "Dairy & eggs"], ["grain", "Grains & bread"],
  ["baking", "Baking"], ["spice", "Spices & herbs"], ["sauce", "Sauces & oils"], ["other", "Other"]
];
const CATEGORY_NAMES = new Map(CATEGORIES);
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
const TIMES = [["", "Any time"], ["15", "15 min or less"], ["30", "30 min or less"], ["60", "1 h or less"]];
const SORTS = [["recent", "Recently edited"], ["name", "Name"], ["quickest", "Quickest"], ["fewest", "Fewest ingredients"]];

// Per-recipe servings the person picked, the list's filters and sort, and the
// edit form as typed. None is worth saving: they reset when the app restarts.
const servingsFor = new Map();
const drafts = new Map();
let search = "";
let keyword = "";
let maxMinutes = 0;
let sort = "recent";
// The filter bar stays collapsed until asked for, as on the Tasks tab.
let showFilters = false;
let problem = "";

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
  const head = [amount, ing.unit, ing.food].filter(Boolean).join(" ");
  return ing.note ? `${head}, ${ing.note}` : head;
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

function stepText(step) {
  return `${step.instruction}${step.minutes ? ` · ${minutesText(step.minutes)}` : ""}`;
}

// The table view: one row per step with the ingredients it adds and the
// earlier steps it combines. Notes such as preheating come first.
function tableView(recipe, scale) {
  const steps = recipe.steps || [];
  const { inputs, note } = inputsOf(steps);
  const order = [...steps.keys()].sort((a, b) => Number(note[b]) - Number(note[a]) || a - b);
  return ui.table({
    label: "Steps and what they combine",
    columns: [{ title: "Step" }, { title: "Adds" }, { title: "Combines" }],
    rows: order.map((i) => [
      `${i + 1}. ${stepText(steps[i])}`,
      (steps[i].ingredients || []).map((ing) => ingredientText(ing, scale)).join("; "),
      note[i] ? "Before you start" : inputs[i].map((j) => `Step ${j + 1}`).join(", ")
    ])
  });
}

// Ticking an ingredient or step is only a mark while cooking: the inputs
// have no action, so nothing is saved and the next render clears them.
function stepsView(recipe, scale) {
  const steps = recipe.steps || [];
  const all = steps.flatMap((s) => s.ingredients || []);
  const groups = CATEGORIES.map(([id, label]) => [label, all.filter((i) => categoryOf(i) === id)]).filter(([, items]) => items.length);
  const out = [];
  if (all.length) {
    out.push(ui.section(groups.map(([label, items]) => ui.checklist({
      label,
      options: items.map((ing, i) => ({ label: ingredientText(ing, scale), value: String(i) }))
    })), { title: "Ingredients", count: String(all.length) }));
  }
  out.push(ui.section(steps.map((step, i) => ui.checkbox({
    label: `${i + 1}. ${stepText(step)}`,
    hint: (step.ingredients || []).map((ing) => ingredientText(ing, scale)).join(", ") || null
  })), { title: "Method" }));
  return out;
}

function filterCount() {
  return [search, keyword, maxMinutes].filter(Boolean).length;
}

// Recipes with no times set are left out by a time limit and sort last by
// time, since how long they take is unknown.
function arrange(recipes) {
  const shown = recipes.filter((r) => {
    if (keyword && !(r.data.keywords || []).includes(keyword)) return false;
    if (maxMinutes) { const t = totalMinutes(r.data); if (!t || t > maxMinutes) return false; }
    return true;
  });
  const time = (r) => totalMinutes(r.data) || Infinity;
  const byName = (a, b) => a.data.name.localeCompare(b.data.name);
  if (sort === "name") return shown.sort(byName);
  if (sort === "quickest") return shown.sort((a, b) => time(a) - time(b) || byName(a, b));
  if (sort === "fewest") return shown.sort((a, b) => ingredientCount(a.data) - ingredientCount(b.data) || byName(a, b));
  return shown;
}

const choices = (list) => list.map(([value, label]) => ({ value: String(value), label }));

function filterBar(everyone) {
  const keywords = [...new Set(everyone.flatMap((r) => r.data.keywords || []))].sort((a, b) => a.localeCompare(b));
  if (keyword && !keywords.includes(keyword)) keywords.unshift(keyword);
  return ui.section([
    ui.textField({ label: "Search recipes", value: search, placeholder: "Search", action: "search" }),
    ...(keywords.length ? [ui.select({ label: "Keyword", value: keyword, options: choices([["", "Any keyword"], ...keywords.map((k) => [k, k])]), action: "keyword" })] : []),
    ui.select({ label: "Time", value: String(maxMinutes || ""), options: choices(TIMES), action: "time" }),
    ui.select({ label: "Sort", value: sort, options: choices(SORTS), action: "sort" }),
    ...(filterCount() ? [ui.row([ui.button({ label: "Clear", variant: "quiet", size: "small", action: "clear" })])] : [])
  ], { title: "Filters", count: filterCount() ? String(filterCount()) : null });
}

function listPage(recipes, everyone, size) {
  const count = filterCount();
  const actions = [
    ...(everyone.length ? [{ label: count ? `Filter · ${count}` : "Filter", icon: "search", action: "filters", collapse: "never" }] : []),
    { label: "New recipe", icon: "plus", primary: true, action: "go", value: "new", collapse: "never" }
  ];
  const items = arrange(recipes).map((r) => {
    const d = r.data;
    const keywords = (d.keywords || []).slice(0, 3).join(", ");
    // A narrow pane shows the name and time only.
    const subtitle = size === "compact" ? "" : [keywords, d.description].filter(Boolean).join(" · ");
    return { title: d.name, subtitle, trailing: minutesText(totalMinutes(d)), value: r.id };
  });
  const body = items.length
    ? ui.list({ label: "Recipes", items, action: "go" })
    : everyone.length
      ? ui.empty({ text: "No recipe matches these filters.", button: "Show all recipes", action: "clear" })
      : ui.empty({ text: "Write one in, or ask Claude or another MCP client to import a recipe from a web page.", button: "Write a recipe", action: "go", value: "new" });
  return ui.stack([
    ui.heading("Recipes"),
    ui.actionBar({ label: "Recipe actions", actions }),
    ...(showFilters && everyone.length ? [filterBar(everyone)] : []),
    body
  ]);
}

function hostname(url) {
  const m = /^https?:\/\/(?:www\.)?([^/?#]+)/i.exec(url);
  return m ? m[1] : url;
}

function recipePage(record, size) {
  const d = record.data;
  const base = d.servings || 0;
  const servings = servingsFor.get(record.id) || base;
  const scale = base ? servings / base : 1;
  const view = d.view === "table" ? "table" : "steps";
  const total = (d.prep_minutes || 0) + (d.cook_minutes || 0);
  const facts = [
    ["Prep", minutesText(d.prep_minutes)],
    ["Cook", minutesText(d.cook_minutes)],
    ...(d.prep_minutes && d.cook_minutes ? [["Total", minutesText(total)]] : []),
    ...(/^https?:\/\//.test(d.source_url || "") ? [["From", hostname(d.source_url)]] : []),
    ...((d.credits || []).length ? [["Credits", String(d.credits.length)]] : [])
  ].filter(([, v]) => v).map(([term, value]) => ({ term, value }));
  const step = servings >= 2 ? 1 : 0.5;
  const scaler = base
    ? [ui.row([
        ui.button({ label: "Fewer", icon: "minus", size: "small", action: "servings", value: String(Math.max(0.5, servings - step)), disabled: servings <= 0.5 }),
        ui.badge({ label: `Makes ${amountText(servings)} ${d.servings_unit || "servings"}` }),
        ui.button({ label: "More", icon: "plus", size: "small", action: "servings", value: String(servings + step) }),
        ...(servings !== base ? [ui.button({ label: "Reset", variant: "link", size: "small", action: "servings", value: String(base) })] : [])
      ], { wraps: true })]
    : [];
  // A narrow pane has no room for the table, so it always shows steps.
  const table = view === "table" && size !== "compact";
  return ui.stack([
    ui.backButton({ label: "Recipes", action: "go", value: "" }),
    ui.heading(d.name),
    ui.actionBar({ label: "Recipe actions", actions: [
      { label: "Edit", action: "go", value: `${record.id}/edit` },
      { label: "Delete recipe", icon: "trash", danger: true, action: "go", value: `${record.id}/delete` }
    ] }),
    ...(d.description ? [ui.text(d.description, { style: "lede" })] : []),
    ...((d.keywords || []).length ? [ui.row(d.keywords.map((k) => ui.chip({ label: k, kind: "tag" })), { wraps: true })] : []),
    ...(facts.length ? [ui.facts({ label: "Times", inline: true, items: facts })] : []),
    ...scaler,
    ...(size === "compact" ? [] : [ui.segmented({ label: "Layout", value: view, action: "view", options: [{ value: "steps", label: "Steps" }, { value: "table", label: "Table" }] })]),
    ...(table ? [tableView(d, scale)] : stepsView(d, scale))
  ]);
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

// The form's fields as text, keyed by input name. Every input runs
// "draft:<name>" as it changes, so adding, moving or removing a step keeps
// what was typed elsewhere.
function fieldsOf(d) {
  const steps = d.steps && d.steps.length ? d.steps : [{ instruction: "" }];
  const { inputs } = inputsOf(steps);
  const f = {
    recipe_name: d.name || "",
    description: d.description || "",
    servings: d.servings == null ? "" : String(d.servings),
    servings_unit: d.servings_unit || "",
    prep_minutes: d.prep_minutes == null ? "" : String(d.prep_minutes),
    cook_minutes: d.cook_minutes == null ? "" : String(d.cook_minutes),
    source_url: d.source_url || "",
    keywords: (d.keywords || []).join(", "),
    steps: steps.length
  };
  steps.forEach((s, i) => {
    f[`step_${i}_instruction`] = s.instruction || "";
    f[`step_${i}_minutes`] = s.minutes == null ? "" : String(s.minutes);
    f[`step_${i}_ingredients`] = (s.ingredients || []).map(ingredientLine).join("\n");
    f[`step_${i}_uses`] = inputs[i].map(String);
  });
  return f;
}

// The steps as the form has them, each with every step it takes in `uses`.
function formSteps(f) {
  const out = [];
  for (let i = 0; i < f.steps; i++) {
    const step = { instruction: String(f[`step_${i}_instruction`] || "").trim() };
    const m = parseInt(f[`step_${i}_minutes`], 10);
    if (m >= 0) step.minutes = m;
    const ings = String(f[`step_${i}_ingredients`] || "").split("\n").map((l) => l.trim()).filter(Boolean).map(parseIngredient).filter(Boolean);
    if (ings.length) step.ingredients = ings;
    step.uses = listOf(f[`step_${i}_uses`]).map(Number).filter((j) => Number.isInteger(j) && j >= 0 && j < i);
    out.push(step);
  }
  return out;
}

function listOf(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === "string" && value.startsWith("[")) {
    try { const list = JSON.parse(value); return Array.isArray(list) ? list : []; } catch { return []; }
  }
  return value == null || value === "" ? [] : [value];
}

function editPage(record, fields, size) {
  const steps = formSteps(fields);
  const field = (name, label, more = {}) => ui.textField({ name, label, value: fields[name] || "", action: `draft:${name}`, ...more });
  const pair = (a, b) => (size === "compact" ? [a, b] : [ui.columns([a, b])]);
  const stepCard = (step, i) => {
    const earlier = steps.slice(0, i).map((s, j) => ({ value: String(j), label: `${j + 1}. ${shortText(s.instruction)}`, checked: listOf(fields[`step_${i}_uses`]).map(String).includes(String(j)) }));
    const tools = [
      ...(i > 0 ? [ui.button({ label: "Move up", icon: "chevron-up", variant: "quiet", size: "small", action: "step-up", value: String(i) })] : []),
      ...(i < steps.length - 1 ? [ui.button({ label: "Move down", icon: "chevron-down", variant: "quiet", size: "small", action: "step-down", value: String(i) })] : []),
      ui.button({ label: "Remove", variant: "danger", size: "small", action: "step-remove", value: String(i) })
    ];
    return ui.card([
      ui.textArea({ name: `step_${i}_instruction`, label: "Instruction", value: fields[`step_${i}_instruction`] || "", placeholder: "Cream together until fluffy", action: `draft:step_${i}_instruction` }),
      ui.textField({ name: `step_${i}_minutes`, label: "Minutes", kind: "number", value: fields[`step_${i}_minutes`] || "", action: `draft:step_${i}_minutes` }),
      ui.textArea({ name: `step_${i}_ingredients`, label: "Ingredients it adds, one per line", value: fields[`step_${i}_ingredients`] || "", placeholder: "½ cup butter, softened", action: `draft:step_${i}_ingredients` }),
      ...(earlier.length ? [ui.checklist({ name: `step_${i}_uses`, label: "Combines", options: earlier, action: `draft:step_${i}_uses` })] : []),
      ui.row(tools, { wraps: true })
    ], { title: `Step ${i + 1}` });
  };
  return ui.form([
    field("recipe_name", "Name", { required: true }),
    ui.textArea({ name: "description", label: "Description", value: fields.description || "", action: "draft:description" }),
    ...pair(field("servings", "Makes", { kind: "number" }), field("servings_unit", "Of", { placeholder: "servings" })),
    ...pair(field("prep_minutes", "Prep", { kind: "number", unit: "min" }), field("cook_minutes", "Cook", { kind: "number", unit: "min" })),
    ...pair(field("source_url", "Source", { kind: "url", placeholder: "https://" }), field("keywords", "Keywords", { placeholder: "baking", hint: "Separated by commas" })),
    ui.section([
      ui.text(`Ingredients are grouped by a category guessed from their name. To pick one, end the line with ${CATEGORIES.map(([id]) => `#${id}`).join(", ")}.`, { style: "hint", tone: "muted" }),
      ...steps.map(stepCard),
      ui.row([ui.button({ label: "Add a step", icon: "plus", size: "small", action: "step-add" })])
    ], { title: "Steps", count: String(steps.length) })
  ], { label: record ? `Edit ${record.data.name}` : "New recipe", action: "save", submit: "Save", cancel: "cancel", error: problem || null });
}

function deletePage(record) {
  return ui.stack([
    ui.backButton({ label: record.data.name, action: "go", value: record.id }),
    ui.heading(`Delete ${record.data.name}?`),
    ui.text("The recipe is removed from every device."),
    ui.row([
      ui.button({ label: "Delete recipe", variant: "danger", action: "delete" }),
      ui.button({ label: "Keep it", action: "go", value: record.id })
    ])
  ]);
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
    const uses = step.uses || [];
    delete step.uses;
    const implied = inputsOf(out.slice(0, i + 1)).inputs[i];
    const same = uses.length === implied.length && uses.every((j, k) => j === implied[k]);
    if (!same) step.uses = uses;
  });
  return out;
}

// Removes blank steps, renumbering `uses` as moveStep does.
function moveEmpty(steps) {
  let out = steps;
  for (let i = out.length - 1; i >= 0; i--) if (!out[i].instruction && !out[i].ingredients) out = moveStep(out, i, null);
  return out;
}

// The recipe the form describes. Fields the form does not show, such as
// the photo and credits, are left out so an update keeps them.
function fieldsToRecipe(f) {
  const num = (v) => (v === "" || v == null ? null : Number(v));
  const int = (v) => (v === "" || v == null ? null : Math.round(Number(v)));
  const text = (v) => String(v || "").trim() || null;
  return {
    name: String(f.recipe_name || "").trim(),
    description: text(f.description),
    servings: num(f.servings) || null,
    servings_unit: text(f.servings_unit),
    prep_minutes: int(f.prep_minutes),
    cook_minutes: int(f.cook_minutes),
    source_url: text(f.source_url),
    keywords: String(f.keywords || "").split(",").map((k) => k.trim()).filter(Boolean),
    steps: formSteps(f)
  };
}

const withoutNulls = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));

function editStep(fields, op, at) {
  let steps = formSteps(fields);
  if (op === "step-add") steps.push({ instruction: "", uses: steps.length ? [steps.length - 1] : [] });
  if (op === "step-remove") steps = moveStep(steps, at, null);
  if (op === "step-up" && at > 0) steps = moveStep(steps, at, at - 1);
  if (op === "step-down" && at < steps.length - 1) steps = moveStep(steps, at, at + 1);
  const next = fieldsOf({ ...fieldsToRecipe(fields), steps });
  // The form shows `uses` as ticked boxes, all of them explicit.
  steps.forEach((s, i) => { next[`step_${i}_uses`] = (s.uses || []).map(String); });
  if (!steps.length) next[`step_0_uses`] = [];
  return { ...fields, ...next };
}

aquamarine.views.register({
  id: "recipes",
  name: "Recipes",
  icon: "chef-hat",
  async render({ path, size }) {
    const [id, sub] = path.split("/");
    const editing = id === "new" || sub === "edit";
    if (!editing) drafts.clear();
    try {
      if (!id) {
        const everyone = await aquamarine.records.list(COLLECTION);
        return listPage(search ? await aquamarine.records.list(COLLECTION, { query: search }) : everyone, everyone, size);
      }
      if (id === "new") {
        if (!drafts.has(path)) drafts.set(path, fieldsOf({}));
        return editPage(null, drafts.get(path), size);
      }
      const record = await aquamarine.records.get(COLLECTION, id).catch((e) => {
        if (e.message === "not found") return null;
        throw e;
      });
      if (!record) {
        return ui.stack([
          ui.backButton({ label: "Recipes", action: "go", value: "" }),
          ui.heading("This recipe was deleted"),
          ui.text("Notes that linked to it still show its name.", { tone: "muted" })
        ]);
      }
      if (sub === "edit") {
        if (!drafts.has(path)) drafts.set(path, fieldsOf(record.data));
        return editPage(record, drafts.get(path), size);
      }
      if (sub === "delete") return deletePage(record);
      return recipePage(record, size);
    } finally {
      problem = "";
    }
  },
  async action(name, data, { path }) {
    const [id] = path.split("/");
    const value = String(data.value ?? "");
    if (name === "go") return { go: value };
    if (name === "search") { search = value.trim(); return; }
    if (name === "filters") { showFilters = !showFilters; return; }
    if (name === "keyword") { keyword = value; return; }
    if (name === "time") { maxMinutes = Number(value) || 0; return; }
    if (name === "sort") { sort = SORTS.some(([v]) => v === value) ? value : "recent"; return; }
    if (name === "clear") { search = ""; keyword = ""; maxMinutes = 0; return; }
    if (name === "servings") { const n = Number(value); if (n > 0) servingsFor.set(id, n); return; }
    if (name === "view") { await aquamarine.records.update(COLLECTION, id, { view: value === "table" ? "table" : "steps" }); return; }
    if (name === "delete") {
      const { photo } = (await aquamarine.records.get(COLLECTION, id)).data;
      if (photo) await aquamarine.files.delete(photo).catch(() => {});
      await aquamarine.records.delete(COLLECTION, id);
      return { go: "" };
    }
    if (name === "cancel") { drafts.delete(path); return { go: id === "new" ? "" : id }; }
    const fields = drafts.get(path);
    if (!fields) return;
    if (name.startsWith("draft:")) {
      const key = name.slice("draft:".length);
      fields[key] = key.endsWith("_uses") ? listOf(value).map(String) : value;
      return;
    }
    if (name.startsWith("step-")) { drafts.set(path, editStep(fields, name, Number(value))); return; }
    if (name === "save") {
      // The submit carries every field; it wins over what the draft kept.
      Object.assign(fields, data);
      const recipe = fieldsToRecipe(fields);
      const steps = moveEmpty(recipe.steps);
      if (!recipe.name) problem = "Give the recipe a name.";
      else if (steps.some((s) => !s.instruction)) problem = "Every step needs an instruction.";
      else if (!steps.length) problem = "Add at least one step.";
      if (problem) return;
      recipe.steps = compactUses(steps);
      drafts.delete(path);
      if (id === "new") return { go: (await aquamarine.records.create(COLLECTION, withoutNulls(recipe))).id };
      await aquamarine.records.update(COLLECTION, id, recipe);
      servingsFor.delete(id);
      return { go: id };
    }
  }
});
