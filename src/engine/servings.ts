/**
 * Making a different number of meals: the original recipe scaled straight up or down
 * (every ingredient by the same factor), or a plan with its meal count changed.
 */
import type { MacroPreset } from "./presets.ts";
import type { Recipe } from "./recipe.ts";
import { practicalQuantity } from "./optimizer.ts";

/** The recipe for n servings: every amount × n / its servings, rounded to kitchen sizes (¼ tsp, ⅛ cup, half a can). Weights given by the recipe stay per piece. */
const scaled = new WeakSet<Recipe>();
/** True for a recipe made by scaleToServings (its step text still has the original amounts). */
export const isScaled = (r: Recipe): boolean => scaled.has(r);

export function scaleToServings(recipe: Recipe, n: number): Recipe {
  if (!Number.isFinite(n) || n < 1 || n === recipe.portions) return recipe;
  const f = n / recipe.portions;
  const out: Recipe = {
    ...recipe,
    portions: n,
    lines: recipe.lines.map((l) => ({ ...l, quantity: practicalQuantity({ ...l.quantity, amount: l.quantity.amount * f } as typeof l.quantity) })),
    ...(recipe.measuredCookedBatchGrams ? { measuredCookedBatchGrams: recipe.measuredCookedBatchGrams * f } : {}),
  };
  scaled.add(out);
  return out;
}

/** A plan making a different number of meals (the targets per meal stay the same). */
export function withMeals(preset: MacroPreset, meals: number | undefined | null): MacroPreset {
  return meals && meals !== preset.meals ? { ...preset, meals } : preset;
}
