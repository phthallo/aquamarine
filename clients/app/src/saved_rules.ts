// The fixed rules for a link sent from a capture box: a recipe goes to
// Recipes and a place to Organisations and places, from what the page says
// about itself in JSON-LD. Every other page stays in Saved.

export interface RuleRecord {
  extension: string;
  collection: string;
  data: Record<string, unknown>;
  // The fields that find a record of the same thing already there.
  same: Record<string, unknown>;
  // The field of `data` with the page's address.
  address: string;
}

export interface PageFacts { url: string; title?: string | null | undefined; schema_type?: string | null | undefined; schema?: unknown }

type Json = Record<string, unknown>;
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : value == null ? [] : [value]);
const isObject = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);

// JSON-LD text may hold HTML. The parsed document is never shown and runs nothing.
function plain(value: unknown, max: number): string {
  const text = isObject(value) ? value.name ?? value.text : value;
  if (typeof text !== "string" && typeof text !== "number") return "";
  const spaced = String(text).replace(/<\/(p|li|div)>|<br\s*\/?>/gi, " ");
  const flat = (new DOMParser().parseFromString(spaced, "text/html").body.textContent ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

// "PT1H30M" in seconds.
export function durationSeconds(value: unknown): number | null {
  const m = typeof value === "string" ? /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(?:\.\d+)?S)?)?$/i.exec(value.trim()) : null;
  if (!m || !m.slice(1).some(Boolean)) return null;
  const [days, hours, minutes, seconds] = m.slice(1).map((n) => Number(n ?? 0));
  return ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
}
const minutesOf = (value: unknown) => { const s = durationSeconds(value); return s == null ? null : Math.round(s / 60); };

// The steps of a recipe's method: text, HowToStep, or HowToSection.
function instructions(value: unknown): string[] {
  return listOf(value).flatMap((part) => {
    if (typeof part === "string") return part.split(/\r?\n|<\/(?:p|li)>|<br\s*\/?>/i).map((line) => plain(line, 2000));
    if (!isObject(part)) return [];
    return part.itemListElement ? instructions(part.itemListElement) : [plain(part.text ?? part.name, 2000)];
  }).filter(Boolean);
}

function recipe(url: string, schema: Json): RuleRecord | null {
  const name = plain(schema.name, 200);
  const foods = listOf(schema.recipeIngredient ?? schema.ingredients).map((line) => plain(line, 120)).filter(Boolean).slice(0, 60);
  const method = instructions(schema.recipeInstructions).slice(0, 100);
  if (!name || (!foods.length && !method.length)) return null;
  const steps: Json[] = (method.length ? method : ["Combine"]).map((instruction) => ({ instruction }));
  if (foods.length) steps[0].ingredients = foods.map((food) => ({ food }));
  const yields = listOf(schema.recipeYield).map((y) => plain(y, 80)).map((y) => /^(\d+(?:\.\d+)?)\s*(.*)$/.exec(y)).find(Boolean);
  const description = plain(schema.description, 2000);
  const prep = minutesOf(schema.prepTime);
  const cook = minutesOf(schema.cookTime);
  return {
    extension: "recipes", collection: "recipes", same: { source_url: url }, address: "source_url",
    data: {
      name, steps, source_url: url,
      ...(description && { description }),
      ...(yields && Number(yields[1]) > 0 && { servings: Number(yields[1]), ...(yields[2] && { servings_unit: yields[2].slice(0, 40) }) }),
      ...(prep != null && { prep_minutes: prep }),
      ...(cook != null && { cook_minutes: cook })
    }
  };
}

const PLACE = /^(Place|LocalBusiness|FoodEstablishment|Restaurant|CafeOrCoffeeShop|BarOrPub|Bakery|Winery|Brewery|Store|\w+Store|Hotel|Hostel|Motel|LodgingBusiness|TouristAttraction|Museum|Library|Park|LandmarksOrHistoricalBuildings|MovieTheater|MusicVenue|StadiumOrArena|EventVenue|CivicStructure|ArtGallery|Zoo|Aquarium|AmusementPark|Beach|Campground)$/;

const spaced = (type: string) => type.replace(/([a-z])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`);

function addressOf(value: unknown): string {
  if (!isObject(value)) return plain(value, 500);
  const parts = ["streetAddress", "addressLocality", "addressRegion", "postalCode", "addressCountry"].map((key) => plain(value[key], 200)).filter(Boolean);
  return parts.join(", ").slice(0, 500);
}

function place(url: string, type: string, schema: Json): RuleRecord | null {
  const name = plain(schema.name, 120);
  if (!name) return null;
  const address = addressOf(listOf(schema.address)[0]);
  const phone = plain(schema.telephone, 40);
  const category = /^(Place|LocalBusiness)$/.test(type) ? "" : spaced(type);
  return entity(name, { website: url, ...(category && { category }), ...(address && { address }), ...(phone && { phone }) });
}

const entity = (name: string, more: Json): RuleRecord => ({
  extension: "entities", collection: "entities", same: { name, kind: "place" }, address: "website", data: { name, kind: "place", ...more }
});

// The place a map's address names, such as google.com/maps/place/Cafe+Rosa.
function mapped(address: string): RuleRecord | null {
  const url = new URL(address);
  const part = /(^|\.)google\.[a-z.]+$/.test(url.hostname) ? /^\/maps\/place\/([^/@]+)/.exec(url.pathname)?.[1] : undefined;
  if (!part) return null;
  let name: string;
  try {
    name = decodeURIComponent(part.replace(/\+/g, " ")).replace(/\s+/g, " ").trim();
  } catch {
    return null;
  }
  // Coordinates name no place.
  return !name || /^[-\d.,°'"NSEW\s]+$/.test(name) ? null : entity(name.slice(0, 120), { website: address });
}

export function ruleFor(page: PageFacts): RuleRecord | null {
  const type = page.schema_type ?? "";
  if (isObject(page.schema)) {
    if (type === "Recipe") return recipe(page.url, page.schema);
    if (PLACE.test(type)) return place(page.url, type, page.schema);
  }
  return mapped(page.url);
}
