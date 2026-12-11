// Units the calculator in notes reads, by kind. Each unit's `factor` is how
// many of the kind's base unit one of it is; temperatures convert with
// their own formulas, since 0 °C is not 0 °F.

export type Dimension = "length" | "mass" | "volume" | "time" | "energy" | "temperature";

export interface Unit {
  // The label results are shown with.
  label: string;
  dim: Dimension;
  factor: number;
}

// Cups and spoons differ by country: Australia and New Zealand use a 250 ml
// cup and a 20 ml (Australia) or 15 ml tablespoon.
function kitchen(region: string) {
  const metricCup = region === "AU" || region === "NZ" || region === "ZA" || region === "CA";
  return {
    cup: metricCup ? 250 : 236.5882365,
    tbsp: region === "AU" ? 20 : metricCup ? 15 : 14.78676478125,
    tsp: metricCup ? 5 : 4.92892159375
  };
}

// Written forms, lower case, to the unit. `oz` is left out: it is weight
// or fluid, decided by the other side of a conversion.
function table(region: string): Map<string, Unit> {
  const k = kitchen(region);
  const units = new Map<string, Unit>();
  const add = (names: string[], label: string, dim: Dimension, factor: number) => {
    for (const n of names) units.set(n, { label, dim, factor });
  };
  add(["mm", "millimetre", "millimetres", "millimeter", "millimeters"], "mm", "length", 0.001);
  add(["cm", "centimetre", "centimetres", "centimeter", "centimeters"], "cm", "length", 0.01);
  add(["m", "metre", "metres", "meter", "meters"], "m", "length", 1);
  add(["km", "kms", "kilometre", "kilometres", "kilometer", "kilometers"], "km", "length", 1000);
  add(["in", "inch", "inches"], "in", "length", 0.0254);
  add(["ft", "foot", "feet"], "ft", "length", 0.3048);
  add(["yd", "yds", "yard", "yards"], "yd", "length", 0.9144);
  add(["mi", "mile", "miles"], "mi", "length", 1609.344);
  add(["mg", "milligram", "milligrams"], "mg", "mass", 0.001);
  add(["g", "gram", "grams", "gm"], "g", "mass", 1);
  add(["kg", "kgs", "kilo", "kilos", "kilogram", "kilograms"], "kg", "mass", 1000);
  add(["t", "tonne", "tonnes"], "t", "mass", 1_000_000);
  add(["lb", "lbs", "pound", "pounds"], "lb", "mass", 453.59237);
  add(["st", "stone", "stones"], "st", "mass", 6350.29318);
  add(["ml", "millilitre", "millilitres", "milliliter", "milliliters"], "ml", "volume", 1);
  add(["cl", "centilitre", "centilitres"], "cl", "volume", 10);
  add(["dl", "decilitre", "decilitres"], "dl", "volume", 100);
  add(["l", "litre", "litres", "liter", "liters"], "l", "volume", 1000);
  add(["tsp", "teaspoon", "teaspoons"], "tsp", "volume", k.tsp);
  add(["tbsp", "tbs", "tablespoon", "tablespoons"], "tbsp", "volume", k.tbsp);
  add(["cup", "cups"], "cups", "volume", k.cup);
  add(["floz", "fl oz", "fl. oz"], "fl oz", "volume", 29.5735295625);
  add(["pt", "pint", "pints"], "pt", "volume", 473.176473);
  add(["qt", "quart", "quarts"], "qt", "volume", 946.352946);
  add(["gal", "gallon", "gallons"], "gal", "volume", 3785.411784);
  add(["s", "sec", "secs", "second", "seconds"], "s", "time", 1);
  add(["min", "mins", "minute", "minutes"], "min", "time", 60);
  add(["h", "hr", "hrs", "hour", "hours"], "h", "time", 3600);
  add(["day", "days"], "days", "time", 86400);
  add(["wk", "wks", "week", "weeks"], "weeks", "time", 604800);
  add(["kcal", "cal", "cals", "calorie", "calories"], "kcal", "energy", 1);
  add(["kj", "kilojoule", "kilojoules"], "kJ", "energy", 1 / 4.184);
  add(["c", "°c", "celsius", "degc"], "°C", "temperature", 1);
  add(["f", "°f", "fahrenheit", "degf"], "°F", "temperature", 1);
  // Not "k": "5k" is five thousand, or a 5 km run.
  add(["kelvin"], "K", "temperature", 1);
  return units;
}

const OUNCE = { mass: { label: "oz", dim: "mass", factor: 28.349523125 } as Unit, volume: { label: "fl oz", dim: "volume", factor: 29.5735295625 } as Unit };

const tables = new Map<string, Map<string, Unit>>();

export function units(region: string) {
  let t = tables.get(region);
  if (!t) tables.set(region, (t = table(region)));
  return t;
}

// A unit as written, or "oz" when it is an ounce of either kind.
export function findUnit(word: string, region: string): Unit | "oz" | null {
  const lower = word.toLowerCase();
  if (lower === "oz" || lower === "ounce" || lower === "ounces") return "oz";
  return units(region).get(lower) ?? null;
}

// An ounce once the other side of a conversion says which kind it is.
export function ounce(dim: Dimension | null): Unit | null {
  return dim === "mass" ? OUNCE.mass : dim === "volume" ? OUNCE.volume : null;
}

function toKelvin(v: number, label: string) {
  return label === "°C" ? v + 273.15 : label === "°F" ? (v - 32) * 5 / 9 + 273.15 : v;
}

function fromKelvin(v: number, label: string) {
  return label === "°C" ? v - 273.15 : label === "°F" ? (v - 273.15) * 9 / 5 + 32 : v;
}

// `value` in `from` as `to`; null between kinds.
export function convert(value: number, from: Unit, to: Unit): number | null {
  if (from.dim !== to.dim) return null;
  if (from.dim === "temperature") return fromKelvin(toKelvin(value, from.label), to.label);
  return value * from.factor / to.factor;
}
