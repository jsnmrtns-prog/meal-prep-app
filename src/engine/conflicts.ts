// Conflicting quantities: a step that states a different amount of an ingredient than the
// ingredient list ("add 2 cups of broth" when the list says 3 cups). Only meaningful for a recipe
// at its own amounts; once the app scales a recipe it rewrites the step amounts itself.
import type { Recipe } from "./recipe.ts";

const UNIT: Array<[RegExp, string]> = [
  [/^(?:tsp|teaspoons?)$/i, "tsp"],
  [/^(?:tbsp|tbs|tablespoons?)$/i, "tbsp"],
  [/^cups?$/i, "cup"],
  [/^(?:oz|ounces?)$/i, "oz"],
  [/^(?:lbs?|pounds?)$/i, "lb"],
  [/^(?:g|grams?)$/i, "g"],
  [/^(?:ml|milliliters?)$/i, "ml"],
];
const FRACTION: Record<string, number> = { "½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3, "⅛": 0.125 };
const NUMBER = String.raw`(\d+\s+\d+\/\d+|\d+\/\d+|\d*\.\d+|\d+(?:\s*[½¼¾⅓⅔⅛])?|[½¼¾⅓⅔⅛])`;
const STATED = new RegExp(`${NUMBER}\\s*(teaspoons?|tsp|tablespoons?|tbsp|tbs|cups?|ounces?|oz|pounds?|lbs?|grams?|g|ml)\\.?\\s+(?:of\\s+)?(?:the\\s+)?((?:[a-z-]+\\s+){0,3}[a-z-]+)`, "gi");
/** Words that mean the step uses only part of the ingredient on purpose. */
const SPLIT = /\b(?:divided|half|halves|remaining|rest of|reserved?|separated|portion of|some of|more|another|additional|each|per)\b/i;

function num(t: string): number {
  t = t.trim();
  const mixed = /^(\d+)\s+(\d+)\/(\d+)$/.exec(t);
  if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  const frac = /^(\d+)\/(\d+)$/.exec(t);
  if (frac) return Number(frac[1]) / Number(frac[2]);
  const glyph = /^(\d+)?\s*([½¼¾⅓⅔⅛])$/.exec(t);
  if (glyph) return Number(glyph[1] ?? 0) + FRACTION[glyph[2]!]!;
  return Number(t);
}

const unitOf = (u: string) => UNIT.find(([re]) => re.test(u))?.[1] ?? null;

/** The distinctive word of an ingredient's name ("low-sodium beef broth" → "broth"). */
function headWord(name: string): string | null {
  const words = name.toLowerCase().replace(/\(.*?\)|,.*$/g, "").match(/[a-z]+/g) ?? [];
  return words.at(-1) ?? null;
}

const plural = (w: string) => [w, `${w}s`, `${w}es`, w.replace(/y$/, "ies")];

/** Plain-language findings, one per conflict; empty when the steps agree with the list. */
export function stepAmountConflicts(recipe: Recipe): string[] {
  const out: string[] = [];
  for (const line of recipe.lines) {
    const q = line.quantity;
    if (q.kind === "count") continue;
    const head = headWord(line.name);
    if (!head || head.length < 3) continue;
    const used = line.usedInSteps ?? [];
    if (used.length !== 1) continue; // used across steps: each step may take a share
    if (SPLIT.test(`${line.name} ${line.note ?? ""}`)) continue;
    const n = used[0]!;
    const step = recipe.steps[n - 1]?.text;
    if (!step || SPLIT.test(step)) continue;
    const heads = plural(head);
    for (const m of step.matchAll(STATED)) {
      const words: string[] = m[3]!.toLowerCase().split(/\s+/);
      if (!words.some((w) => heads.includes(w))) continue;
      const unit = unitOf(m[2]!);
      if (unit !== q.unit) continue; // different units: can't compare without a weight, so say nothing
      const stated = num(m[1]!);
      if (!Number.isFinite(stated) || stated <= 0) continue;
      if (Math.abs(stated - q.amount) / q.amount > 0.15) {
        out.push(`Conflicting amounts: step ${n} says ${m[1]!.trim()} ${m[2]} of "${line.name}", but the ingredient list says ${+q.amount.toFixed(2)} ${q.unit}. Check the original recipe and fix one of them.`);
      }
      break;
    }
  }
  return out;
}
