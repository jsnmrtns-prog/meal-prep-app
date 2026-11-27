/**
 * Only the sauce you eat. A recipe often makes a whole batch of sauce but says
 * how much goes on each meal ("Drizzle with ~50 g jalapeño ranch per serving").
 * Counting the whole batch would count sauce nobody eats, so the sauce's
 * ingredients are scaled down to what the steps use, in the same proportions:
 * the recipe then makes just that much, and the nutrition and shopping list
 * match what's eaten.
 */
import type { FoodDb } from "./fooddb.ts";
import { SAUCE_GROUP } from "./optimizer.ts";
import type { Recipe } from "./recipe.ts";
import { quantityGrams } from "./shopping.ts";

export interface SauceFit {
  group: string;
  /** What each serving gets, as the steps say it, in grams. */
  perServingGrams: number;
  /** The whole batch the recipe makes, in grams. */
  madeGrams: number;
  /** What's kept: per serving × servings. */
  keptGrams: number;
  /** The words in the step that set it, e.g. "~50g (~4 Tbsp) jalapeño ranch per serving". */
  said: string;
}

const plain = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const GRAMS_PER: Record<string, number> = { g: 1, gram: 1, grams: 1, ml: 1, oz: 28.349523125, ounce: 28.349523125, ounces: 28.349523125, tbsp: 15, tablespoon: 15, tablespoons: 15, tsp: 5, teaspoon: 5, teaspoons: 5, cup: 240, cups: 240 };
const AMOUNT = /(?:~|≈|about|approx(?:imately)?\.?)?\s*(\d+(?:\.\d+)?|\d+\/\d+)\s*(g|grams?|ml|oz|ounces?|tbsp|tablespoons?|tsp|teaspoons?|cups?)\b/gi;
const PER_SERVING = /\b(?:per|each|a|for each)\s+(?:serving|portion|container|bowl|meal|plate|wrap|burrito|taco)\b|\bper person\b/i;

const num = (s: string) => (s.includes("/") ? Number(s.split("/")[0]) / Number(s.split("/")[1]) : Number(s));

/** The step words that say how much of this sauce each serving gets, in grams. */
export function servingOfGroup(steps: string[], group: string): { grams: number; said: string } | null {
  const words = plain(group).replace(/[^a-z ]+/g, " ").split(/\s+/).filter((w) => w.length >= 3 && !["the", "and", "for", "sauce", "dressing", "mix"].includes(w));
  if (words.length === 0) return null;
  for (const step of steps) {
    for (const sentence of step.split(/(?<=[.!?])\s+/)) {
      const s = plain(sentence);
      if (!PER_SERVING.test(s) || !words.every((w) => new RegExp(`\\b${w}`).test(s))) continue;
      const amounts = [...s.matchAll(AMOUNT)];
      if (amounts.length === 0) continue;
      // "~50g (~4 Tbsp)": the weight if there is one, else the first amount.
      const a = amounts.find((m) => /^(?:g|grams?|oz|ounces?)$/.test(m[2]!)) ?? amounts[0]!;
      const grams = num(a[1]!) * GRAMS_PER[a[2]!.toLowerCase()]!;
      if (!(grams > 0)) continue;
      return { grams, said: sentence.trim() };
    }
  }
  return null;
}

export function fitSauceToSteps(recipe: Recipe, db: FoodDb): { recipe: Recipe; fits: SauceFit[] } {
  const steps = recipe.steps.map((s) => s.text);
  const groups = [...new Set(recipe.lines.map((l) => l.group).filter((g): g is string => !!g && SAUCE_GROUP.test(g)))];
  const fits: SauceFit[] = [];
  let lines = recipe.lines;
  for (const group of groups) {
    const serving = servingOfGroup(steps, group);
    if (!serving) continue;
    const inGroup = lines.filter((l) => l.group === group);
    let made = 0;
    try {
      for (const l of inGroup) made += quantityGrams(l.quantity, l, db);
    } catch {
      continue;
    }
    const kept = serving.grams * recipe.portions;
    // Only when the batch is clearly more than what's eaten (more than 10% left over).
    if (!(made > 0) || kept >= made * 0.9) continue;
    const f = kept / made;
    lines = lines.map((l) =>
      l.group === group
        ? {
            ...l,
            quantity: { ...l.quantity, amount: l.quantity.amount * f },
            assumptions: [...(l.assumptions ?? []), `Scaled to the ${group.toLowerCase()} the steps use (${Math.round(serving.grams)} g per serving); the original batch made ${Math.round(made)} g.`],
          }
        : l,
    );
    fits.push({ group, perServingGrams: serving.grams, madeGrams: made, keptGrams: kept, said: serving.said });
  }
  return { recipe: fits.length ? { ...recipe, lines } : recipe, fits };
}
