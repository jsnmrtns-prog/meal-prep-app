/**
 * One-pot grains: dry pasta or rice that cooks in the dish's own liquid (stirred into the
 * broth and tomatoes and simmered) instead of being boiled in water and drained. The
 * liquid moves with the grain when a plan changes the carbs, and the grain's water comes
 * from that liquid, so the cooked weight doesn't count it twice.
 */
import type { Recipe } from "./recipe.ts";

export const GRAIN = /\b(?:pasta|macaroni|elbows?|penne|rotini|fusilli|spaghetti|linguine|noodles?|orzo|rice|quinoa|couscous|farro|barley)\b/i;
const LIQUID = /\b(?:broth|stock|water|crushed tomato(?:es)?|tomato sauce|passata|tomato puree|salsa|coconut milk)\b/i;
const BOILED_AND_DRAINED = /\bdrain\w*\b[^.]*\b(?:pasta|macaroni|noodles?|rice)\b|\b(?:pasta|macaroni|noodles?|rice)\b[^.]*\bdrain\w*\b|\b(?:according to|per) (?:the )?package\b|\bpot of (?:salted )?(?:boiling )?water\b/i;

export const isDryGrain = (l: Recipe["lines"][number]) => GRAIN.test(l.name) && l.role === "carb" && l.state === "dry";

/** Liquid lines a dry grain cooks in, when the steps cook them together; [] when the grain is boiled and drained. */
export function onePotLiquids(recipe: Recipe): string[] {
  const grains = recipe.lines.filter(isDryGrain);
  if (grains.length === 0 || recipe.steps.length === 0) return [];
  if (BOILED_AND_DRAINED.test(recipe.steps.map((st) => st.text).join(" "))) return [];
  const out: string[] = [];
  for (const g of grains) {
    const at = new Set(g.usedInSteps ?? []);
    for (const l of recipe.lines) {
      if (l.id === g.id || !LIQUID.test(l.name) || out.includes(l.id)) continue;
      // Added in the grain's step or the one just before it ("add the tomatoes and broth… stir in the macaroni").
      if ((l.usedInSteps ?? []).some((m) => at.has(m) || at.has(m + 1))) out.push(l.id);
    }
  }
  return out;
}
