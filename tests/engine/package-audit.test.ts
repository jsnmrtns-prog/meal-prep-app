// Regression tests from an outside audit of a recipe package (2026-11-27). The recipes here are
// invented, in the same shape as the audited ones: a sauce batch bigger than what the steps put on each
// meal, Greek yogurt in that sauce, excluded garnishes still in the steps, center-cut bacon by the slice,
// "uncooked rice", and a second recipe with cooked rice that has to be bought dry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FoodDb, YieldDb, applyPreferences, buildShoppingList, calculateRecipe, combineRecipes, cookingSteps, defaultSettings, fitSauceToSteps,
  guessRole, guessState, linkSteps, optimizeRecipe, parseRecipeText, quantityFor, recipeFromImport, suggestFoods, wantFor,
  type FoodDbFile, type Recipe, type YieldsFile,
} from "../../src/engine/index.ts";

const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const db = new FoodDb(read("../../public/data/fooddb.json") as FoodDbFile);
const yields = new YieldDb(read("../../public/data/yields.json") as YieldsFile);
const settings = defaultSettings();

/** Text → saved recipe, the way the import screen does it when every line is read without help. */
function importText(text: string): Recipe {
  const p = parseRecipeText(text);
  const links = linkSteps(p.ingredients.map((i) => ({ name: i.name, group: i.group })), p.steps);
  const lines = p.ingredients.flatMap((i, k) => {
    const food = suggestFoods(i.name, db, 1, wantFor(i))[0] ?? null;
    const q = quantityFor(i, food);
    assert.ok(food && q.quantity, `"${i.raw}" needs the user: ${q.problem}`);
    return [{ name: i.name, food: food!, quantity: q.quantity!, state: guessState(food!, i.name), role: guessRole(food!, i.name), optional: i.optional, group: i.group, usedInSteps: links[k]!.steps, ...(links[k]!.inferred ? { stepsInferred: true } : {}), confirmed: [] }];
  });
  return recipeFromImport({ id: "t", title: p.title!, servings: p.servings!, lines, steps: p.steps, notes: [], source: { kind: "paste", text, importedAt: "2026-11-27T00:00:00Z" } });
}

const RANCH_BOWL = `Bacon Ranch Chicken Rice Bowls
Serves 4
Ingredients
Chicken and Bacon
600 g boneless skinless chicken thighs
16 slices center cut bacon
Seasoning
20 g ranch seasoning
1/4 tsp salt
Creamy Herb Ranch
300 g nonfat greek yogurt
200 g low-fat buttermilk
1 tsp onion powder
1 tbsp chives
Rice
1 1/2 cups uncooked rice
Instructions
1. Season the chicken thighs with ranch seasoning, smoked paprika and salt, then air fry for 18 minutes.
2. Cook the center cut bacon until crispy. Remove most of the grease, leaving a bit for flavor. Add the whites of the green onions and sauté for 2 minutes. Add the uncooked rice, cooked the day before, and stir-fry.
3. Blend the yogurt, buttermilk, onion powder, chives and chopped cilantro until smooth.
4. Top the rice with the chicken. Drizzle with ~40g creamy herb ranch per serving. Garnish with the greens of the green onions. Divide into 4 servings.`;

test("the sauce: only what the steps put on each meal is counted, and its yogurt isn't a protein lever", () => {
  const recipe = importText(RANCH_BOWL);
  const prep = applyPreferences(recipe, settings.profile.preferences).recipe;
  const fit = fitSauceToSteps(prep, db);
  assert.equal(fit.fits.length, 1);
  assert.equal(fit.fits[0]!.perServingGrams, 40);
  assert.ok(Math.abs(fit.fits[0]!.keptGrams - 160) < 1e-9, "40 g × 4 servings");
  const sauceGrams = (r: Recipe) => {
    const c = calculateRecipe(r, db);
    return r.lines.reduce((s, l, i) => s + (l.group === "Creamy Herb Ranch" ? c.lines[i]!.grams : 0), 0);
  };
  assert.ok(sauceGrams(prep) > 500, "the recipe as written makes a big batch");
  assert.ok(Math.abs(sauceGrams(fit.recipe) - 160) < 2, `${sauceGrams(fit.recipe)} g of sauce counted`);
  // Scaled to 6 meals at 850 kcal: the sauce stays 40 g a meal, protein comes from the chicken.
  const preset = settings.presets.find((p) => p.id === "higher-850")!;
  const r = optimizeRecipe(fit.recipe, preset, db, { bounds: settings.bounds });
  const plan = r.ok ? r.plan : r.options.find((o) => o.keepsTargets)!.plan;
  assert.ok(plan, "a plan that meets the targets");
  assert.ok(Math.abs(sauceGrams(plan.recipe) / plan.recipe.portions - 40) < 1.5, `sauce per meal ${sauceGrams(plan.recipe) / plan.recipe.portions}`);
  const pm = plan.perMeal;
  assert.ok(pm.kcal >= 833 && pm.kcal <= 867, `${pm.kcal} kcal`);
  assert.ok(pm.protein >= 75, `${pm.protein} g protein`);
  // Independent recheck: the plan's own recipe, recalculated from scratch, gives the same numbers.
  const again = calculateRecipe(plan.recipe, db).perPortion;
  assert.ok(Math.abs(again.kcal.value - pm.kcal) < 1e-6 && Math.abs(again.protein.value - pm.protein) < 1e-6);
});

test("foods: center-cut bacon is cooked pork bacon by the slice, 'uncooked rice' is white rice, grease left in the pan is counted", () => {
  const recipe = importText(RANCH_BOWL);
  const desc = (name: RegExp) => { const l = recipe.lines.find((x) => name.test(x.name))!; return l.food.kind === "usda" ? db.get(l.food.fdcId).description : ""; };
  assert.equal(desc(/^center cut bacon$/), "Pork, cured, bacon, cooked, restaurant");
  assert.equal(desc(/uncooked rice/), "Rice, white, long-grain, regular, raw, enriched");
  assert.equal(desc(/grease/), "Pork, bacon, rendered fat, cooked");
  assert.match(desc(/buttermilk/), /^Buttermilk, low fat/);
});

test("excluded ingredients are gone from the steps too", () => {
  const prep = applyPreferences(importText(RANCH_BOWL), settings.profile.preferences).recipe;
  const all = prep.steps.map((s) => s.text).join(" ");
  assert.doesNotMatch(all, /green onion|cilantro|smoked paprika/i);
  assert.match(all, /Season the chicken thighs with ranch seasoning and salt/);
  assert.match(all, /Blend the yogurt, buttermilk, onion powder and chives until smooth/);
  assert.match(all, /Drizzle with ~40g creamy herb ranch per serving\. Divide into 4 servings/);
});

const BEEF = `Beef Bean Bowls
Serves 6
Ingredients
4 1/2 cups cooked rice
3 tbsp olive oil
1 medium onion diced
1500 g 97% lean ground beef
2 cans kidney beans drained and rinsed well
1/2 cup tamari
2 tsp sesame oil
1 red bell pepper diced
1 zucchini diced
Instructions
1. Cook rice according to the package.
2. In a large pan heat oil. Add onion and cook until soft.
3. Add the ground beef and season with salt and cracked pepper.
4. Whisk the tamari and sesame oil, then add the kidney beans, zucchini and red pepper to the beef with the sauce.
5. Divide rice into bowls and top with the beef.`;

test("steps: the cooking oil goes where the oil is heated, and 'cracked pepper' isn't the bell pepper", () => {
  const recipe = importText(BEEF);
  const steps = cookingSteps(recipe, 6);
  const at = (name: string) => steps.findIndex((s) => s.parts.some((p) => p.kind === "amount" && recipe.lines.find((l) => l.id === p.lineId)!.name === name));
  assert.equal(at("olive oil"), 1);
  assert.equal(at("red bell pepper"), 3);
  assert.ok(steps.every((s) => s.also.length === 0), "every amount is written into its step");
  const beans = recipe.lines.find((l) => /kidney/.test(l.name))!;
  assert.match(beans.food.kind === "usda" ? db.get(beans.food.fdcId).description : "", /^Beans, kidney/);
});

test("shopping: cooked rice is bought as dry rice and adds up with the other recipe's uncooked rice; bacon is bought by the slice", () => {
  const ranch = importText(RANCH_BOWL);
  const beef = importText(BEEF);
  const merged = combineRecipes([ranch, beef]);
  const list = buildShoppingList(merged, calculateRecipe(merged, db), db, yields, settings.packages);
  const rice = list.items.filter((i) => /rice/i.test(i.name));
  assert.equal(rice.length, 1, rice.map((i) => i.name).join(", "));
  assert.equal(rice[0]!.category, "Grains & pasta");
  // 1½ cups dry (277.5 g) + 4½ cups cooked (711 g ÷ 2.80) ≈ 532 g dry.
  assert.ok(Math.abs(rice[0]!.purchaseGrams - (277.5 + 711 / 2.800380228136882)) < 1, `${rice[0]!.purchaseGrams} g`);
  const bacon = list.items.find((i) => /center cut bacon/.test(i.name))!;
  assert.equal(bacon.buy.kind, "each");
  assert.equal(bacon.buy.kind === "each" ? bacon.buy.count : 0, 16);
});
