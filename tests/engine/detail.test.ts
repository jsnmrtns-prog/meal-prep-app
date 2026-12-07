// 0.14.0: "More nutrition", library filters by main protein, hand-adjusted copies.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FoodDb,
  STARTING_PROFILE,
  applyPreferences,
  calculateRecipe,
  checkTargets,
  nutritionDetail,
  summarizeSaved,
  withoutPreferenceReductions,
  DEFAULT_PRESETS,
  type FoodDbFile,
  type Recipe,
} from "../../src/engine/index.ts";

const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const db = new FoodDb(read("../../public/data/fooddb.json") as FoodDbFile);
const teriyaki = read("../fixtures/recipes/teriyaki-fried-rice.json").recipe as Recipe;
const taco = read("../fixtures/recipes/taco-mac-and-cheese.json").recipe as Recipe;

test("the database carries vitamins and minerals, copied from USDA, without changing the core values", () => {
  assert.equal(db.hasMicros, true);
  const breast = db.get(171077); // SR Legacy chicken breast, raw
  assert.equal(breast.per100g.kcal, 120);
  assert.equal(breast.per100g.protein, 22.5);
  assert.equal(breast.micros.potassium, 334);
  assert.equal(breast.micros.cholesterol, 73);
  assert.equal(breast.micros.vitaminB12, 0.21);
});

test("more nutrition: extras are the calculator's own per-meal totals; breakdown shares add up to 100%", () => {
  const calc = calculateRecipe(taco, db);
  const d = nutritionDetail(calc, db);
  const sodium = d.extras.find((r) => r.key === "sodium")!;
  assert.equal(sodium.value, calc.perPortion.sodium.value);
  assert.ok(Math.abs(sodium.pctDaily! - (sodium.value / 2300) * 100) < 1e-9);
  for (const m of d.breakdown) {
    const sum = m.parts.reduce((s, p) => s + p.grams, 0);
    assert.ok(Math.abs(sum - m.total) < 0.15, `${m.key}: parts ${sum} vs total ${m.total}`);
    assert.ok(m.parts.length <= 6);
  }
  assert.match(d.breakdown.find((m) => m.key === "protein")!.parts[0]!.name, /beef/);
  // Vitamins: every line with a USDA value counts; per meal = batch / portions.
  const pot = d.micros.find((r) => r.key === "potassium")!;
  let batch = 0;
  for (const l of calc.lines) {
    const v = l.food.fdcId !== undefined && db.has(l.food.fdcId) ? db.get(l.food.fdcId).micros.potassium : null;
    if (typeof v === "number") batch += (v * l.grams) / 100;
  }
  assert.ok(Math.abs(pot.value - batch / calc.portions) < 1e-9);
});

test("library filter: the main protein's group comes from the summary", () => {
  assert.equal(summarizeSaved(teriyaki).proteinGroup, "Chicken");
  assert.equal(summarizeSaved(taco).proteinGroup, "Beef");
});

test("hand-adjusted copy: saving undoes 'light' reductions so re-applying preferences gives back exactly what was typed", () => {
  const prefs = STARTING_PROFILE.preferences;
  const prepared = applyPreferences(teriyaki, prefs).recipe;
  const typed = { ...prepared, lines: prepared.lines.map((l) => ({ ...l, quantity: { ...l.quantity, amount: l.quantity.amount * 1.3 } })) };
  const stored = withoutPreferenceReductions(typed, prefs);
  const reopened = applyPreferences(stored, prefs).recipe;
  for (const l of typed.lines) {
    const again = reopened.lines.find((x) => x.id === l.id)!;
    assert.ok(Math.abs(again.quantity.amount - l.quantity.amount) < 1e-9, l.name);
  }
});

test("checkTargets: the same rule the optimizer uses", () => {
  const p = DEFAULT_PRESETS[0]!;
  const ok = checkTargets({ kcal: p.kcal, protein: p.protein.grams + 2, carbs: 60, fat: 20 }, p);
  assert.ok(ok.every((t) => t.ok));
  const low = checkTargets({ kcal: p.kcal, protein: p.protein.grams - 5, carbs: 60, fat: 20 }, p);
  assert.equal(low.find((t) => t.key === "protein")!.ok, false);
});
