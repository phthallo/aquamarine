// Recipes: a tab that lists recipes, shows one as steps or as a table where
// each step spans the ingredients and earlier steps it combines, and edits
// them. Paths: "" (list), "<id>", "<id>/edit", "<id>/delete", "new".
const COLLECTION = "recipes";
const UNITS = new Set(["g", "kg", "mg", "ml", "l", "dl", "cl", "tsp", "tbsp", "teaspoon", "teaspoons", "tablespoon", "tablespoons", "cup", "cups", "oz", "lb", "lbs", "pinch", "pinches", "clove", "cloves", "can", "cans", "stick", "sticks", "slice", "slices", "quart", "quarts", "pint", "pints", "large", "medium", "small", "bunch", "handful", "sprig", "sprigs", "dash"]);
const FRACTIONS = [[1 / 8, "⅛"], [1 / 4, "¼"], [1 / 3, "⅓"], [1 / 2, "½"], [2 / 3, "⅔"], [3 / 4, "¾"]];
const GLYPHS = { "⅛": 1 / 8, "¼": 1 / 4, "⅓": 1 / 3, "½": 1 / 2, "⅔": 2 / 3, "¾": 3 / 4 };

// Per-recipe servings the person picked, and the list search. Neither is
// worth saving: they reset when the app restarts.
const servingsFor = new Map();
let search = "";

function escape(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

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

function ingredientText(ing, scale) {
  const amount = ing.amount == null ? "" : amountText(ing.amount * scale);
  const head = [amount, ing.unit, ing.food].filter(Boolean).map(escape).join(" ");
  return ing.note ? `${head}<span class="muted">, ${escape(ing.note)}</span>` : head;
}

function minutesText(m) {
  if (!m) return "";
  return m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}` : `${m} min`;
}

// The table layout. A step with no ingredients and nothing feeding it is a
// note above the table. Every other step takes the earlier steps it names in
// `uses` (the step before it when unset); a step feeds at most one later
// step, the first that names it. Columns: ingredients at 0, a step one right
// of the furthest thing it combines.
function layout(steps) {
  const inputs = [];
  const note = [];
  let previous = -1;
  steps.forEach((step, i) => {
    const named = Array.isArray(step.uses) ? step.uses.filter((j) => Number.isInteger(j) && j < i && j >= 0 && !note[j]) : previous >= 0 ? [previous] : [];
    note[i] = !(step.ingredients || []).length && !named.length;
    inputs[i] = named;
    if (!note[i]) previous = i;
  });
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

function tableView(recipe, scale) {
  const steps = recipe.steps || [];
  const { notes, width, rows } = layout(steps);
  const head = notes.map((i) => `<tr class="recipe-note"><td colspan="${width}">${escape(steps[i].instruction)}${steps[i].minutes ? ` <span class="muted">${minutesText(steps[i].minutes)}</span>` : ""}</td></tr>`).join("");
  const body = rows.map((cells) => `<tr>${cells.map((c) => {
    const span = `${c.colspan > 1 ? ` colspan="${c.colspan}"` : ""}${c.rowspan > 1 ? ` rowspan="${c.rowspan}"` : ""}`;
    if (c.blank) return `<td${span}></td>`;
    if (c.ingredient) return `<td class="recipe-ingredient"${span}>${ingredientText(c.ingredient, scale)}</td>`;
    const step = steps[c.step];
    return `<td class="recipe-step"${span}>${escape(step.instruction)}${step.minutes ? ` <span class="muted">${minutesText(step.minutes)}</span>` : ""}</td>`;
  }).join("")}</tr>`).join("");
  return `<table class="recipe-table">${head}${body}</table>`;
}

function stepsView(recipe, scale) {
  const steps = recipe.steps || [];
  const all = steps.flatMap((s) => s.ingredients || []);
  const list = all.length ? `<section class="section"><h2>Ingredients</h2><ul class="ext-list">${all.map((i) => `<li>${ingredientText(i, scale)}</li>`).join("")}</ul></section>` : "";
  const method = `<section class="section"><h2>Steps</h2><ol class="recipe-steps">${steps.map((step) => {
    const ings = (step.ingredients || []).map((i) => `<li>${ingredientText(i, scale)}</li>`).join("");
    return `<li><p>${escape(step.instruction)}${step.minutes ? ` <span class="muted">${minutesText(step.minutes)}</span>` : ""}</p>${ings ? `<ul class="ext-chips">${ings}</ul>` : ""}</li>`;
  }).join("")}</ol></section>`;
  return list + method;
}

function listPage(recipes) {
  const items = recipes.map((r) => {
    const d = r.data;
    const time = minutesText((d.prep_minutes || 0) + (d.cook_minutes || 0));
    const meta = [time, (d.keywords || []).slice(0, 4).join(", ")].filter(Boolean).map(escape).join(" · ");
    return `<li><button type="button" data-go="${escape(r.id)}"><strong>${escape(d.name)}</strong>${meta ? `<span class="muted">${meta}</span>` : ""}</button></li>`;
  }).join("");
  const empty = search
    ? `<p class="empty">No recipe matches “${escape(search)}”.</p>`
    : `<p class="empty">No recipes yet. Add one here, or ask an MCP client such as Claude to import a recipe from a web page.</p>`;
  return `<header><h1>Recipes</h1><div class="actions"><button class="btn small" data-go="new">New recipe</button></div></header>` +
    `<form class="ext-search" data-action="search" role="search"><input type="search" name="query" value="${escape(search)}" placeholder="Search recipes" aria-label="Search recipes"><button class="btn">Search</button></form>` +
    (items ? `<ul class="ext-rows">${items}</ul>` : empty);
}

function recipePage(record) {
  const d = record.data;
  const base = d.servings || 0;
  const servings = servingsFor.get(record.id) || base;
  const scale = base ? servings / base : 1;
  const view = d.view === "table" ? "table" : "steps";
  const facts = [
    d.prep_minutes ? `Prep ${minutesText(d.prep_minutes)}` : "",
    d.cook_minutes ? `Cook ${minutesText(d.cook_minutes)}` : ""
  ].filter(Boolean).map((t) => `<span>${escape(t)}</span>`).join("");
  const scaler = base
    ? `<label class="ext-inline">Makes <input type="number" min="0.25" step="any" value="${escape(servings)}" data-action="servings" aria-label="Servings"> ${escape(d.servings_unit || "servings")}</label>`
    : "";
  const source = /^https?:\/\//.test(d.source_url || "") ? `<button type="button" class="ext-link" data-url="${escape(d.source_url)}">${escape(hostname(d.source_url))}</button>` : "";
  return `<header><h1>${escape(d.name)}</h1><div class="actions">` +
      `<div class="ext-toggle" role="group" aria-label="Layout">` +
        `<button data-action="view" data-value="steps" aria-pressed="${view === "steps"}">Steps</button>` +
        `<button data-action="view" data-value="table" aria-pressed="${view === "table"}">Table</button>` +
      `</div>` +
      `<button class="btn small" data-go="${escape(record.id)}/edit">Edit</button>` +
    `</div></header>` +
    (d.description ? `<p class="ext-lede">${escape(d.description)}</p>` : "") +
    `<div class="ext-facts">${facts}${scaler}${source}</div>` +
    ((d.keywords || []).length ? `<ul class="ext-chips">${d.keywords.map((k) => `<li>${escape(k)}</li>`).join("")}</ul>` : "") +
    (view === "table" ? tableView(d, scale) : stepsView(d, scale)) +
    `<p class="ext-foot"><button type="button" class="ext-link" data-go="">All recipes</button><button type="button" class="ext-link danger" data-go="${escape(record.id)}/delete">Delete recipe</button></p>`;
}

function hostname(url) {
  try { return new URL(url).hostname; } catch { return url; }
}

// The edit form's step text: one block per step, separated by a blank line.
// "- 2 cup flour, sifted" is an ingredient, "uses: 1, 3" names earlier steps
// by number, "minutes: 10" is the time, any other line is the instruction.
function stepsToText(steps) {
  return (steps || []).map((step) => {
    const lines = [step.instruction];
    if (step.minutes) lines.push(`minutes: ${step.minutes}`);
    if (Array.isArray(step.uses)) lines.push(`uses: ${step.uses.map((j) => j + 1).join(", ") || "none"}`);
    for (const i of step.ingredients || []) {
      lines.push(`- ${[i.amount == null ? "" : amountText(i.amount), i.unit, i.food].filter(Boolean).join(" ")}${i.note ? `, ${i.note}` : ""}`);
    }
    return lines.join("\n");
  }).join("\n\n");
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

function parseIngredient(line) {
  const [main, ...rest] = line.split(",");
  const tokens = main.trim().split(/\s+/).filter(Boolean);
  const amount = parseAmount(tokens);
  const unit = tokens.length > 1 && UNITS.has(tokens[0].toLowerCase().replace(/\.$/, "")) ? tokens.shift() : "";
  const out = { food: tokens.join(" ") || main.trim() };
  if (amount != null) out.amount = amount;
  if (unit) out.unit = unit;
  const note = rest.join(",").trim();
  if (note) out.note = note;
  return out;
}

function textToSteps(text) {
  return String(text || "").split(/\n\s*\n/).map((block) => {
    const step = { instruction: "" };
    const words = [];
    for (const raw of block.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      if (/^[-*•]\s+/.test(line)) (step.ingredients ||= []).push(parseIngredient(line.replace(/^[-*•]\s+/, "")));
      else if (/^uses:/i.test(line)) step.uses = line.slice(5).split(/[,\s]+/).filter(Boolean).map((n) => Number(n) - 1).filter((n) => Number.isInteger(n) && n >= 0);
      else if (/^minutes:/i.test(line)) { const m = parseInt(line.slice(8), 10); if (m >= 0) step.minutes = m; }
      else words.push(line);
    }
    step.instruction = words.join(" ");
    return step;
  }).filter((step) => step.instruction || step.ingredients);
}

function editPage(record) {
  const d = record ? record.data : {};
  const field = (name, label, value, type = "text", extra = "") =>
    `<label class="ext-field"><span>${label}</span><input type="${type}" name="${name}" value="${escape(value ?? "")}"${extra}></label>`;
  return `<header><h1>${record ? `Edit ${escape(d.name)}` : "New recipe"}</h1></header>` +
    `<form class="ext-form" data-action="save">` +
      field("recipe_name", "Name", d.name, "text", " required maxlength=\"200\"") +
      `<label class="ext-field"><span>Description</span><textarea name="description" rows="2" maxlength="2000">${escape(d.description || "")}</textarea></label>` +
      `<div class="ext-row">` +
        field("servings", "Servings", d.servings, "number", " min=\"0\" step=\"any\"") +
        field("servings_unit", "Serving is a", d.servings_unit, "text", " placeholder=\"servings\" maxlength=\"40\"") +
        field("prep_minutes", "Prep minutes", d.prep_minutes, "number", " min=\"0\" step=\"1\"") +
        field("cook_minutes", "Cook minutes", d.cook_minutes, "number", " min=\"0\" step=\"1\"") +
      `</div>` +
      field("source_url", "Source", d.source_url, "url", " placeholder=\"https://\"") +
      field("keywords", "Keywords", (d.keywords || []).join(", "), "text", " placeholder=\"baking, quick bread\"") +
      `<label class="ext-field"><span>Steps</span><textarea name="steps" rows="16" class="mono" required placeholder="Cream together&#10;- 1/2 cup butter, softened&#10;- 1 cup sugar&#10;&#10;Beat in&#10;- 2 eggs">${escape(stepsToText(d.steps))}</textarea>` +
        `<small class="muted">One step per paragraph. Start ingredient lines with “- ”. A step takes the one before it; “uses: 1, 2” combines earlier steps by number instead, and “uses: none” starts fresh.</small></label>` +
      `<div class="form-actions"><button class="btn-primary">Save</button><button type="button" class="btn" data-go="${record ? escape(record.id) : ""}">Cancel</button></div>` +
    `</form>`;
}

function deletePage(record) {
  return `<header><h1>Delete ${escape(record.data.name)}?</h1></header>` +
    `<p>The recipe is removed from every device.</p>` +
    `<div class="form-actions"><button class="btn-danger" data-action="delete">Delete recipe</button><button class="btn" data-go="${escape(record.id)}">Keep it</button></div>`;
}

function formToRecipe(f) {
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
    keywords: String(f.keywords || "").split(",").map((k) => k.trim()).filter(Boolean),
    steps: textToSteps(f.steps)
  };
}

const withoutNulls = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));

aquamarine.views.register({
  id: "recipes",
  name: "Recipes",
  icon: "chef-hat",
  async render({ path }) {
    const [id, sub] = path.split("/");
    if (!id) return listPage(await aquamarine.records.list(COLLECTION, search ? { query: search } : {}));
    if (id === "new") return editPage(null);
    const record = await aquamarine.records.get(COLLECTION, id);
    if (sub === "edit") return editPage(record);
    if (sub === "delete") return deletePage(record);
    return recipePage(record);
  },
  async action(name, data, { path }) {
    const [id] = path.split("/");
    if (name === "search") { search = String(data.query || "").trim(); return; }
    if (name === "servings") { const n = Number(data.value); if (n > 0) servingsFor.set(id, n); return; }
    if (name === "view") { await aquamarine.records.update(COLLECTION, id, { view: data.value === "table" ? "table" : "steps" }); return; }
    if (name === "delete") { await aquamarine.records.delete(COLLECTION, id); return { go: "" }; }
    if (name === "save") {
      const recipe = formToRecipe(data);
      if (id === "new") {
        const created = await aquamarine.records.create(COLLECTION, withoutNulls(recipe));
        return { go: created.id };
      }
      await aquamarine.records.update(COLLECTION, id, recipe);
      servingsFor.delete(id);
      return { go: id };
    }
  }
});
