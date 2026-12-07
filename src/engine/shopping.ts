/**
 * Purchase amounts, single-recipe shopping list and cooked-weight portioning.
 *
 *   usable raw grams (from the nutrition calculation)
 *     ÷ bone yield (bone-in cuts) ÷ trim kept (your measured trimming)
 *     = grams to purchase
 *   → whole packages / whole items / exact weight / pantry check
 *
 * Nutrition always uses the usable grams; the package you buy may be bigger.
 */
import { defaultCookForDescription } from "./importer/match.ts";
import { isDryGrain, onePotLiquids } from "./onepot.ts";
import type { CalcResult } from "./calculate.ts";
import type { FoodDb } from "./fooddb.ts";
import type { PackageEntry } from "./packages.ts";
import { GRAMS_PER_LB as LB, PANTRY_ROLES } from "./packages.ts";
import type { IngredientLine, Quantity, Recipe } from "./recipe.ts";
import type { YieldDb, YieldEntry } from "./yields.ts";

export type ShoppingCategory =
  | "Meat & seafood" | "Produce" | "Dairy & eggs" | "Grains & pasta" | "Frozen"
  | "Sauces & condiments" | "Spices & seasonings" | "Oils" | "Other";

export interface PurchasePlanLine {
  lineId: string;
  name: string;
  usableGrams: number;
  /** Percent of purchased weight that's usable (100 when nothing is removed). */
  usablePercent: number;
  purchaseGrams: number;
  /** Plain-language steps from purchase to usable, e.g. "Bone removed: 88% usable (USDA AH-102)". */
  basis: string[];
  assumptions: string[];
}

export interface ShoppingItem {
  key: string;
  name: string;
  category: ShoppingCategory;
  lineIds: string[];
  usableGrams: number;
  purchaseGrams: number;
  buy:
    | { kind: "package"; label: string; packageGrams: number; count: number; totalGrams: number; leftoverGrams: number; verified: boolean }
    | { kind: "by_weight"; grams: number; verified: boolean }
    | { kind: "each"; label: string; count: number; eachGrams: number; verified: boolean }
    | { kind: "pantry"; grams: number }
    | { kind: "unknown_package"; grams: number };
  notes: string[];
  /** The nutrition counts the drained food (canned beans): buy enough to weigh this much after draining. */
  drained?: true;
}

export interface ShoppingList {
  recipeId: string;
  items: ShoppingItem[];
  purchase: PurchasePlanLine[];
}

const CATEGORY_BY_USDA: Record<string, ShoppingCategory> = {
  "Poultry Products": "Meat & seafood", "Beef Products": "Meat & seafood", "Pork Products": "Meat & seafood",
  "Finfish and Shellfish Products": "Meat & seafood", "Lamb, Veal, and Game Products": "Meat & seafood",
  "Sausages and Luncheon Meats": "Meat & seafood",
  "Vegetables and Vegetable Products": "Produce", "Fruits and Fruit Juices": "Produce",
  "Dairy and Egg Products": "Dairy & eggs",
  "Cereal Grains and Pasta": "Grains & pasta", "Baked Products": "Grains & pasta",
  "Soups, Sauces, and Gravies": "Sauces & condiments", "Beverages": "Sauces & condiments",
  "Spices and Herbs": "Spices & seasonings", "Fats and Oils": "Oils",
  "Legumes and Legume Products": "Other", "Sweets": "Other", "Nut and Seed Products": "Other",
};

function categoryFor(line: IngredientLine, db: FoodDb): ShoppingCategory {
  if (line.state === "frozen") return "Frozen";
  if (line.food.kind !== "usda") return line.role === "seasoning" ? "Spices & seasonings" : "Other";
  const food = db.get(line.food.fdcId);
  if (/\bfrozen\b/i.test(food.description) && food.category !== "Dairy and Egg Products") return "Frozen";
  return CATEGORY_BY_USDA[food.category] ?? (line.role === "seasoning" ? "Spices & seasonings" : "Other");
}

const pct = (n: number) => `${Math.round(n * 10) / 10}%`;

export function purchasePlanLine(line: IngredientLine, usableGrams: number, yields: YieldDb): PurchasePlanLine {
  let usablePercent = 100;
  const basis: string[] = [];
  const assumptions: string[] = [];
  if (line.prep?.boneYieldId) {
    const y = yields.get(line.prep.boneYieldId);
    if (y.kind !== "bone") throw new Error(`${y.id} is not a bone-removal yield`);
    usablePercent = (usablePercent * y.percent) / 100;
    basis.push(`Bone removed: ${pct(y.percent)} usable (${y.description}; USDA ${y.ref}${y.min !== null ? `, range ${y.min}–${y.max}%` : ""})`);
  }
  if (line.prep?.trimKeptPercent !== undefined) {
    const t = line.prep.trimKeptPercent;
    if (!(t > 0 && t <= 100)) throw new Error(`"${line.name}": trim kept must be between 0 and 100%`);
    usablePercent = (usablePercent * t) / 100;
    basis.push(`Fat trimmed: ${pct(t)} kept (your measurement)`);
  }
  return {
    lineId: line.id,
    name: line.name,
    usableGrams,
    usablePercent,
    purchaseGrams: (usableGrams * 100) / usablePercent,
    basis,
    assumptions,
  };
}

/** Grams in one package or item, using the food's own USDA portions for counts and volumes. */
export function quantityGrams(q: Quantity, line: IngredientLine, db: FoodDb): number {
  if (q.kind === "mass") return q.amount * ({ g: 1, kg: 1000, oz: 28.349523125, lb: 453.59237 } as const)[q.unit];
  if (q.gramsEach !== undefined && q.gramsEach > 0) return q.amount * q.gramsEach;
  if (line.food.kind !== "usda") throw new Error(`"${line.name}": package size needs a weight`);
  const food = db.get(line.food.fdcId);
  if (q.kind === "count") {
    const p = food.portions.find((x) => x.label === q.portionLabel);
    if (!p) throw new Error(`"${line.name}": USDA portion "${q.portionLabel}" not found`);
    return (q.amount * p.grams) / p.amount;
  }
  const p = food.portions.find((x) => x.unit === q.unit);
  if (!p) throw new Error(`"${line.name}": USDA has no ${q.unit} weight for this food`);
  return (q.amount * p.grams) / p.amount;
}

function packageFor(line: IngredientLine, packages: PackageEntry[]): PackageEntry | undefined {
  if (line.packageKey) return packages.find((p) => p.key === line.packageKey);
  if (line.food.kind === "usda") {
    const id = line.food.fdcId;
    return packages.find((p) => p.fdcIds.includes(id));
  }
  return undefined;
}

/**
 * Cooked rice and pasta are bought dry: the cooked grams ÷ USDA's hydration yield,
 * on the dry record, so they add up with the other recipes' uncooked rice.
 */
const BOUGHT_DRY: { cooked: RegExp; dry: number; yieldId: string }[] = [
  { cooked: /^Rice, white, long-grain, regular, (?:enriched, )?cooked|^Rice, white, long-grain, regular, cooked, enriched/i, dry: 168877, yieldId: "hydrate-rice-white-long-grain" },
  { cooked: /^Rice, white, long-grain, regular, (?:unenriched, )?cooked|^Rice, white, long-grain, regular, cooked, unenriched/i, dry: 169756, yieldId: "hydrate-rice-white-long-grain" },
  { cooked: /^Rice, brown, long-grain, cooked/i, dry: 169703, yieldId: "hydrate-rice-brown-long-grain" },
  { cooked: /^Pasta, cooked, enriched/i, dry: 169736, yieldId: "hydrate-pasta-enriched" },
  { cooked: /^Pasta, cooked, unenriched/i, dry: 168927, yieldId: "hydrate-pasta-enriched" },
];

/** The line as it's bought: cooked rice or pasta as dry, with the grams that makes. */
export function asBought(line: IngredientLine, grams: number, db: FoodDb, yields: YieldDb): { line: IngredientLine; grams: number; note: string | null } {
  if (line.food.kind !== "usda") return { line, grams, note: null };
  const food = db.get(line.food.fdcId);
  const rule = BOUGHT_DRY.find((r) => r.cooked.test(food.description));
  if (!rule) return { line, grams, note: null };
  let percent: number;
  try {
    percent = yields.get(rule.yieldId).percent;
  } catch {
    return { line, grams, note: null };
  }
  const dryName = /pasta/i.test(food.description) ? "dry pasta" : /brown/i.test(food.description) ? "uncooked brown rice" : "uncooked rice";
  const dryGrams = (grams * 100) / percent;
  const { packageKey: _p, ...rest } = line;
  return {
    line: { ...rest, name: dryName, food: { kind: "usda", fdcId: rule.dry }, state: "raw" },
    grams: dryGrams,
    note: `${line.name}: ${Math.round(grams)} g cooked = about ${Math.round(dryGrams)} g dry (cooks to ${Math.round(percent)}%, USDA).`,
  };
}

/** Whole packages needed; a tiny tolerance stops 2.0000000001 becoming 3. */
export function packagesNeeded(purchaseGrams: number, packageGrams: number): number {
  return Math.max(1, Math.ceil(purchaseGrams / packageGrams - 1e-9));
}

export function buildShoppingList(
  recipe: Recipe,
  calc: CalcResult,
  db: FoodDb,
  yields: YieldDb,
  packages: PackageEntry[],
): ShoppingList {
  const purchase: PurchasePlanLine[] = [];
  const groups = new Map<string, { lines: IngredientLine[]; plans: PurchasePlanLine[] }>();
  const dryNotes = new Map<string, string[]>();

  recipe.lines.forEach((recipeLine, i) => {
    const calcLine = calc.lines[i];
    if (!calcLine || calcLine.lineId !== recipeLine.id) throw new Error("Calculation doesn't match the recipe");
    if (recipeLine.food.kind === "builtin" && recipeLine.food.id === "water") return; // tap water isn't shopped for
    // The grease left in the pan comes from the bacon: it's counted in the nutrition, not bought.
    if (/\bleft in the pan\b/i.test(recipeLine.name)) return;
    const bought = asBought(recipeLine, calcLine.grams, db, yields);
    const line = bought.line;
    const plan = purchasePlanLine(line, bought.grams, yields);
    purchase.push(plan);
    // Lines for the same food with the same package rule become one shopping item.
    const pkg = packageFor(line, packages);
    const key = line.food.kind === "usda" ? `usda-${line.food.fdcId}-${pkg?.key ?? "none"}` : `line-${line.id}`;
    const g = groups.get(key) ?? { lines: [], plans: [] };
    g.lines.push(line);
    g.plans.push(plan);
    groups.set(key, g);
    if (bought.note) dryNotes.set(key, [...(dryNotes.get(key) ?? []), bought.note]);
  });

  const items: ShoppingItem[] = [];
  for (const [key, { lines, plans }] of groups) {
    const first = lines[0]!;
    const usableGrams = plans.reduce((s, p) => s + p.usableGrams, 0);
    const purchaseGrams = plans.reduce((s, p) => s + p.purchaseGrams, 0);
    const notes: string[] = [...(dryNotes.get(key) ?? [])];
    let buy: ShoppingItem["buy"];
    // Counted pieces of a food the nutrition counts cooked (bacon slices): buy the same number of slices.
    const counted = lines.every((l) => l.quantity.kind === "count") && new Set(lines.map((l) => (l.quantity as { portionLabel: string }).portionLabel)).size === 1;
    // Garlic counted in cloves is bought by the clove; the head-of-garlic size is for minced garlic by the spoon.
    const pkg0 = packageFor(first, packages);
    const pkg = counted && pkg0?.key === "garlic-head" ? undefined : pkg0;
    const cookedFood = first.food.kind === "usda" && /\bcooked\b/i.test(db.get(first.food.fdcId).description);
    const label0 = counted ? (first.quantity as { portionLabel: string }).portionLabel : "";
    // Juice counted in fruit ("juice of ½ a lime"): buy whole fruit.
    const juiceOf = counted && /\bjuice\b/i.test(first.name) ? /\b(lime|lemon|orange|grapefruit)\b/i.exec(`${label0} ${first.name}`)?.[1]?.toLowerCase() : undefined;
    // Things counted by the piece (2 jalapeños, 2 cloves, 2 cans): buy that many.
    const piece = counted && !pkg && (categoryFor(first, db) === "Produce" || /^(?:cans?|jars?|bottles?|cartons?|packets?|envelopes?|boxes|box|bags?|blocks?|tubs?|heads?|bunch(?:es)?|wedges?|slices?|tortillas?|wraps?|buns?)\b/i.test(label0));
    if (juiceOf) {
      const count = lines.reduce((s, l) => s + l.quantity.amount, 0);
      buy = { kind: "each", label: juiceOf, count: Math.ceil(count - 1e-9), eachGrams: usableGrams / Math.max(count, 1e-9), verified: false };
      notes.push(`For ${Math.round(usableGrams)} g of juice (or use bottled ${juiceOf} juice).`);
    } else if (counted && cookedFood && !pkg) {
      const label = (first.quantity as { portionLabel: string }).portionLabel.replace(/\s+cooked$/i, "").replace(/\s*\(.*$/, "");
      const count = lines.reduce((s, l) => s + l.quantity.amount, 0);
      buy = { kind: "each", label, count: Math.ceil(count - 1e-9), eachGrams: usableGrams / count, verified: false };
      notes.push(`Counted by the ${label}: buy at least ${Math.ceil(count - 1e-9)} ${label}s.`);
    } else if (piece) {
      const container = /^(cans?|jars?|bottles?|cartons?|packets?|envelopes?|box(?:es)?|bags?|blocks?|tubs?|heads?|bunch(?:es)?|wedges?|slices?|tortillas?|wraps?|buns?)\b/i.exec(label0)?.[1];
      const label = (container ? container.replace(/(?:es|s)$/i, (m) => (/^(?:box|bunch)/i.test(container) ? "" : m === "es" ? "e" : "")) : label0.replace(/\s*\(.*$/, "").replace(/,.*$/, "")).trim().toLowerCase();
      const count = lines.reduce((s, l) => s + l.quantity.amount, 0);
      buy = { kind: "each", label, count: Math.ceil(count - 1e-9), eachGrams: usableGrams / count, verified: false };
    } else if (pkg && pkg.rule.kind === "package") {
      const size = quantityGrams(pkg.rule.size, first, db);
      const count = packagesNeeded(purchaseGrams, size);
      buy = { kind: "package", label: pkg.rule.label, packageGrams: size, count, totalGrams: count * size, leftoverGrams: count * size - purchaseGrams, verified: pkg.verified };
      const overflow = purchaseGrams - (count - 1) * size;
      if (count > 1 && overflow < size * 0.02) {
        notes.push(`Only ${Math.round(overflow * 10) / 10} g more than ${count - 1} package${count > 2 ? "s" : ""}: check whether the recipe amount was rounded.`);
      }
    } else if (pkg && pkg.rule.kind === "by_weight") {
      // Rounded up to the next ¼ lb, the way it's sold; the recipe weight is what goes in.
      const quarter = LB / 4;
      const grams = Math.ceil(purchaseGrams / quarter - 1e-6) * quarter;
      buy = { kind: "by_weight", grams, verified: pkg.verified };
      if (grams - purchaseGrams > 1) notes.push(`The recipe uses ${Math.round(usableGrams)} g; weigh it out after trimming.`);
    } else if (pkg && pkg.rule.kind === "each") {
      const each = quantityGrams({ kind: "count", amount: 1, portionLabel: pkg.rule.portionLabel }, first, db);
      buy = { kind: "each", label: pkg.rule.label, count: packagesNeeded(purchaseGrams, each), eachGrams: each, verified: pkg.verified };
    } else if (pkg?.rule.kind === "pantry" || lines.every((l) => PANTRY_ROLES.has(l.role))) {
      buy = { kind: "pantry", grams: purchaseGrams };
    } else {
      buy = { kind: "unknown_package", grams: purchaseGrams };
      notes.push("Package size not set: buy at least this amount.");
    }
    if (lines.some((l) => l.substituteFor)) notes.push(`Buy the real ${lines.find((l) => l.substituteFor)!.substituteFor}; nutrition is estimated with a stand-in.`);
    const desc = first.food.kind === "usda" ? db.get(first.food.fdcId).description : "";
    items.push({
      key,
      ...(/\bdrained\b/i.test(desc) ? { drained: true as const } : {}),
      name: specifiedName(lines.length > 1 ? shortestName(lines) : first.name, desc),
      category: categoryFor(first, db),
      lineIds: lines.map((l) => l.id),
      usableGrams,
      purchaseGrams,
      buy,
      notes,
    });
  }
  const order: ShoppingCategory[] = ["Meat & seafood", "Produce", "Dairy & eggs", "Frozen", "Grains & pasta", "Sauces & condiments", "Oils", "Spices & seasonings", "Other"];
  items.sort((a, b) => (a.buy.kind === "pantry" ? 1 : 0) - (b.buy.kind === "pantry" ? 1 : 0) || order.indexOf(a.category) - order.indexOf(b.category) || a.name.localeCompare(b.name));
  return { recipeId: recipe.id, items, purchase };
}

function shortestName(lines: IngredientLine[]): string {
  return lines.map((l) => l.name.replace(/\s*\(.*\)\s*$/, "")).sort((a, b) => a.length - b.length)[0]!;
}

// ---------- cooked weight and portioning ----------
export interface CookedLine {
  lineId: string;
  name: string;
  rawGrams: number;
  cookedGrams: number;
  low: number;
  high: number;
  basis: string;
  assumed: boolean;
}

export interface Portioning {
  lines: CookedLine[];
  batchCookedGrams: number;
  batchLow: number;
  batchHigh: number;
  portions: number;
  perContainerGrams: number;
  /** True when you weighed the finished batch; containers use that weight. */
  measured: boolean;
  assumptions: string[];
  /** What goes on top of each container ("top each with cheese") or beside it ("salsa in a separate container"): portioned by amount, not by weight. */
  addOns: { lineId: string; name: string; where: "top" | "side"; grams: number }[];
  /** Per container, the main dish only (the batch less the add-ons), for "divide into containers, about X g each". */
  perContainerMainGrams: number;
}

export function cookedLine(line: IngredientLine, rawGrams: number, yields: YieldDb): CookedLine {
  const cook = line.cook;
  if (!cook || cook.kind === "unchanged") {
    return { lineId: line.id, name: line.name, rawGrams, cookedGrams: rawGrams, low: rawGrams, high: rawGrams, basis: "Weight assumed unchanged by cooking", assumed: true };
  }
  if (cook.kind === "absorbed") {
    return { lineId: line.id, name: line.name, rawGrams, cookedGrams: 0, low: 0, high: 0, basis: "Absorbed or evaporated; counted in other ingredients' cooked weight", assumed: false };
  }
  const y: YieldEntry = yields.get(cook.yieldId);
  if (y.kind === "bone") throw new Error(`${y.id} is a bone yield, not a cooking yield`);
  const f = y.percent / 100;
  return {
    lineId: line.id,
    name: line.name,
    rawGrams,
    cookedGrams: rawGrams * f,
    low: rawGrams * ((y.min ?? y.percent) / 100),
    high: rawGrams * ((y.max ?? y.percent) / 100),
    basis: `${y.kind === "hydration" ? "Grows" : "Cooks down"} to ${pct(y.percent)}${y.min !== null && y.max !== null ? ` (${pct(y.min)}–${pct(y.max)})` : ""}: ${y.description}, ${y.method}${cook.match === "closest" ? " (closest USDA match)" : ""}`,
    assumed: cook.match === "closest",
  };
}

/** Lines the steps put on top of each container or in a separate container, not mixed into the batch. */
export function addOnsOf(recipe: Recipe): { lineId: string; name: string; where: "top" | "side" }[] {
  const out: { lineId: string; name: string; where: "top" | "side" }[] = [];
  for (const l of recipe.lines) {
    // Every distinctive word of the name ("sweet onion" isn't the "green onions" on top).
    const words = (l.name.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => !/^(?:shredded|grated|chopped|sliced|diced|minced|fresh|reduced|fat|low|light|the|and|of|canned|dry|raw)$/.test(w) && w.length > 2);
    const word = words.at(-1);
    if (!word) continue;
    const re = new RegExp(`\\b${word.replace(/(?:es|s)$/, "")}(?:e?s)?\\b`, "i");
    const all = (t: string) => words.every((w) => new RegExp(`\\b${w.replace(/(?:es|s)$/, "")}`, "i").test(t));
    for (const n of l.usedInSteps ?? []) {
      const text = recipe.steps[n - 1]?.text ?? "";
      for (const sentence of text.split(/(?<=[.!?])\s+/)) {
        const at = sentence.search(re);
        if (at < 0 || !all(sentence)) continue;
        if (/\b(?:separate|own|small)\s+(?:small\s+)?(?:container|bowl|cup|tub)s?\b|\bon the side\b/i.test(sentence)) out.push({ lineId: l.id, name: l.name, where: "side" });
        else if (/\b(?:top|sprinkle|garnish|finish)\w*\s+(?:each|every|the containers?|them|it)?\s*(?:\w+\s+)?with\b/i.test(sentence.slice(0, at)) && /\b(?:each|containers?|portions?|servings?|bowls?)\b/i.test(sentence)) out.push({ lineId: l.id, name: l.name, where: "top" });
        else continue;
        break;
      }
      if (out.some((o) => o.lineId === l.id)) break;
    }
  }
  return out;
}

export function portionRecipe(recipe: Recipe, calc: CalcResult, yields: YieldDb): Portioning {
  // A line saved without a cooking yield (older imports) gets the default for its food: ground meat browns down.
  const lines = recipe.lines.map((line, i) => {
    const cook = !line.cook || line.cook.kind === "unchanged" ? defaultCookForDescription(calc.lines[i]!.food.description, line.state) : line.cook;
    return cookedLine(cook === line.cook ? line : { ...line, cook }, calc.lines[i]!.grams, yields);
  });
  // One-pot pasta takes its water from the broth and tomatoes it cooks in: that water is already
  // counted in them, so it's taken off the liquids instead of being added twice.
  const liquids = new Set(onePotLiquids(recipe));
  if (liquids.size) {
    const grown = recipe.lines.reduce((sum, l, i) => sum + (isDryGrain(l) ? Math.max(0, lines[i]!.cookedGrams - lines[i]!.rawGrams) : 0), 0);
    const pool = lines.filter((l) => liquids.has(l.lineId)).reduce((sum, l) => sum + l.cookedGrams, 0);
    if (grown > 0 && pool > 0) {
      const keep = Math.max(0, pool - grown) / pool;
      for (const l of lines) {
        if (!liquids.has(l.lineId)) continue;
        l.cookedGrams *= keep;
        l.low *= keep;
        l.high *= keep;
        l.basis = "Cooked into the pasta or rice (its water comes from here, so it isn't counted twice)";
      }
    }
  }
  const batchCookedGrams = lines.reduce((s, l) => s + l.cookedGrams, 0);
  const measured = recipe.measuredCookedBatchGrams !== undefined && recipe.measuredCookedBatchGrams > 0;
  const assumptions = lines.filter((l) => l.assumed && l.rawGrams > 0).map((l) => `${l.name}: ${l.basis.toLowerCase()}`);
  const batch = measured ? recipe.measuredCookedBatchGrams! : batchCookedGrams;
  const addOns = addOnsOf(recipe).map((a) => ({ ...a, grams: lines.find((l) => l.lineId === a.lineId)?.cookedGrams ?? 0 }));
  const addOnGrams = addOns.reduce((sum, a) => sum + a.grams, 0);
  return {
    addOns,
    perContainerMainGrams: Math.max(0, batch - addOnGrams) / recipe.portions,
    lines,
    batchCookedGrams,
    batchLow: lines.reduce((s, l) => s + l.low, 0),
    batchHigh: lines.reduce((s, l) => s + l.high, 0),
    portions: recipe.portions,
    perContainerGrams: batch / recipe.portions,
    measured,
    assumptions,
  };
}

/**
 * Several recipes as one, for a combined shopping list: every ingredient line
 * kept (IDs prefixed by the recipe's place in the list), steps dropped. Lines
 * for the same USDA food and package then become one shopping item.
 */
export function combineRecipes(recipes: Recipe[]): Recipe {
  return {
    id: "shopping-list",
    name: "Shopping list",
    portions: 1,
    steps: [],
    lines: recipes.flatMap((r, k) =>
      r.lines.map((l) => {
        const { usedInSteps: _u, stepsInferred: _s, ...rest } = l;
        return { ...rest, id: `${k}~${l.id}` };
      }),
    ),
  };
}

/**
 * The name with the detail the nutrition depends on, when the recipe's own name leaves it
 * out: "lean ground beef" counted as USDA's 97% lean becomes "97% lean ground beef", so
 * nobody buys 90% for it.
 */
export function specifiedName(name: string, description: string): string {
  const lean = /\b(\d{2})% lean\b/i.exec(description)?.[1];
  // "93/7 ground beef" says it already; written the way the label does.
  if (lean && /\b\d{2}\s*\/\s*\d{1,2}\b/.test(name)) return name.replace(/\b(\d{2})\s*\/\s*\d{1,2}\b\s*/, `${lean}% lean `).trim();
  if (lean && !/\d+\s*%/.test(name)) {
    if (/\b(?:extra[- ])?lean\b/i.test(name)) return name.replace(/\b(?:extra[- ])?lean\b/i, `${lean}% lean`);
    if (/\bground\b/i.test(name)) return `${lean}% lean ${name}`;
  }
  // A generic name gets the kind the numbers use, so the shopper buys the same thing.
  const d = description.toLowerCase();
  if (/^(?:shredded |grated |sliced )?cheese$/i.test(name.trim())) {
    const kind = /^cheese, ([a-z ]+?)(?:,|$)/.exec(d)?.[1];
    if (kind && !/\b(?:food|product|spread|processed)\b/.test(kind)) return name.trim().replace(/cheese$/i, `${kind} cheese`);
  }
  if (/^milk$/i.test(name.trim())) {
    const kind = /\b(\d(?:\.\d+)?)% milkfat\b/.exec(d)?.[1];
    if (/\bnonfat|fat free|skim\b/.test(d)) return "skim milk";
    if (kind === "3.25" || /\bwhole\b/.test(d)) return "whole milk";
    if (kind) return `${kind}% milk`;
  }
  if (/^(?:(?:low|reduced)[- ]sodium\s+)?(?:broth|stock)$/i.test(name.trim())) {
    const kind = /\b(chicken|beef|vegetable|bone)\b/.exec(d)?.[1];
    if (kind) return `${kind} ${name.trim()}`;
  }
  if (/^(?:cooking |vegetable )?oil$/i.test(name.trim())) {
    if (/^oil, soybean\b/.test(d)) return "vegetable (soybean) oil";
    const kind = /^oil, ([a-z]+)/.exec(d)?.[1];
    if (kind) return `${kind} oil`;
  }
  return name;
}
