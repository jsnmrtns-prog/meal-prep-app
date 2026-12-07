/**
 * The optional "more nutrition" detail for a calculated recipe: fiber, sugars,
 * sodium and saturated fat per meal; which ingredients supply the protein,
 * carbs and fat; and vitamins and minerals from USDA. Display only: nothing
 * here feeds scaling or the checks.
 */
import type { CalcResult } from "./calculate.ts";
import { MICRO_NUTRIENTS, type FoodDb, type MicroKey } from "./fooddb.ts";

/** Daily Values used on U.S. Nutrition Facts labels (21 CFR 101.9), adults. */
export const DAILY_VALUES = { fiber: 28, sugars: null, sodium: 2300, satFat: 20 } as const;

export interface DetailRow {
  key: string;
  label: string;
  unit: string;
  /** Per meal (per portion of the calculated batch). */
  value: number;
  /** % of the Daily Value per meal, when there is one. */
  pctDaily: number | null;
  /** Ingredients USDA has no value for (they count as 0, so the total may be low). */
  missing: string[];
}

export interface BreakdownPart {
  name: string;
  /** Grams of the macro per meal from this ingredient. */
  grams: number;
  /** Share of the meal's total, 0–1. */
  share: number;
}

export interface MacroBreakdown {
  key: "protein" | "carbs" | "fat";
  label: string;
  total: number;
  /** Largest first; small contributors are folded into "Everything else". */
  parts: BreakdownPart[];
}

export interface NutritionDetail {
  extras: DetailRow[];
  breakdown: MacroBreakdown[];
  /** Empty when the food database has no vitamins and minerals. */
  micros: DetailRow[];
}

const EXTRA_LABELS = [
  { key: "fiber", label: "Fiber", unit: "g" },
  { key: "sugars", label: "Sugars", unit: "g" },
  { key: "satFat", label: "Saturated fat", unit: "g" },
  { key: "sodium", label: "Sodium", unit: "mg" },
] as const;

export function nutritionDetail(calc: CalcResult, db: FoodDb, maxParts = 5): NutritionDetail {
  const portions = calc.portions;
  const named = (lineId: string) => calc.lines.find((l) => l.lineId === lineId)!.name;

  const extras: DetailRow[] = EXTRA_LABELS.map(({ key, label, unit }) => {
    const missing = calc.lines.filter((l) => l.grams > 0 && l.nutrients[key] === null).map((l) => l.name);
    const value = calc.perPortion[key].value;
    const daily = DAILY_VALUES[key];
    return { key, label, unit, value, pctDaily: daily ? (value / daily) * 100 : null, missing };
  });

  const breakdown: MacroBreakdown[] = (["protein", "carbs", "fat"] as const).map((key) => {
    const total = calc.perPortion[key].value;
    const all = calc.lines
      .map((l) => ({ lineId: l.lineId, grams: (l.nutrients[key] ?? 0) / portions }))
      .filter((p) => p.grams > 0.05)
      .sort((a, b) => b.grams - a.grams);
    const top = all.slice(0, maxParts);
    const rest = all.slice(maxParts).reduce((s, p) => s + p.grams, 0);
    const parts: BreakdownPart[] = top.map((p) => ({ name: named(p.lineId), grams: p.grams, share: total > 0 ? p.grams / total : 0 }));
    if (rest > 0.05) parts.push({ name: "Everything else", grams: rest, share: total > 0 ? rest / total : 0 });
    return { key, label: key === "protein" ? "Protein" : key === "carbs" ? "Carbs" : "Fat", total, parts };
  });

  const micros: DetailRow[] = !db.hasMicros
    ? []
    : MICRO_NUTRIENTS.map(({ key, label, unit, daily }) => {
        let sum = 0;
        const missing: string[] = [];
        for (const l of calc.lines) {
          if (l.grams <= 0) continue;
          const id = l.food.fdcId;
          const v = id !== undefined && db.has(id) ? db.get(id).micros[key as MicroKey] : undefined;
          if (v === null || v === undefined) {
            // Water and zero-calorie sweetener carry none worth counting.
            if (l.food.trust !== "builtin") missing.push(l.name);
            continue;
          }
          sum += (v * l.grams) / 100;
        }
        const value = sum / portions;
        return { key, label, unit, value, pctDaily: (value / daily) * 100, missing };
      });

  return { extras, breakdown, micros };
}
