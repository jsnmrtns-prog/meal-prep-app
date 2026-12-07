// 0.16: meal counts, the conflicting-amounts check, and that the fixture recipes don't trip it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FoodDb,
  guessRole,
  guessState,
  isScaled,
  linkSteps,
  parseRecipeText,
  quantityFor,
  recipeFromImport,
  scaleToServings,
  stepAmountConflicts,
  suggestFoods,
  wantFor,
  withMeals,
  type FoodDbFile,
  type Recipe,
  type ReviewedLine,
} from "../../src/engine/index.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const db = new FoodDb(JSON.parse(read("../../public/data/fooddb.json")) as FoodDbFile);

function importText(text: string): Recipe {
  const parsed = parseRecipeText(text);
  const links = linkSteps(parsed.ingredients.map((p) => ({ name: p.name, group: p.group })), parsed.steps);
  const lines: ReviewedLine[] = [];
  parsed.ingredients.forEach((p, i) => {
    const food = suggestFoods(p.name, db, 1, wantFor(p))[0];
    const q = food ? quantityFor(p, food) : null;
    if (!food || !q?.quantity) return;
    lines.push({ name: p.name, food, quantity: q.quantity, state: guessState(food, p.name), role: guessRole(food, p.name), optional: p.optional, group: p.group, usedInSteps: links[i]!.steps, ...(links[i]!.inferred ? { stepsInferred: true } : {}), confirmed: [] });
  });
  return recipeFromImport({ id: "r", title: parsed.title ?? "Recipe", servings: parsed.servings!, lines, steps: parsed.steps, notes: parsed.notes, source: { kind: "paste", text, importedAt: "2026-12-07T00:00:00Z" } });
}

const SOUP = `Simple Rice Soup
Serves 4
Ingredients
3 cups chicken broth
1 cup white rice
Instructions
1. Bring 2 cups of chicken broth to a boil.
2. Stir in the rice and simmer 20 minutes.`;

test("a step that states a different amount than the list is a conflict", () => {
  const r = importText(SOUP);
  const found = stepAmountConflicts(r);
  assert.equal(found.length, 1);
  assert.match(found[0]!, /step 1 says 2 cups of "chicken broth".*3 cup/);
});

test("matching amounts, or a step that uses part on purpose, are not conflicts", () => {
  assert.deepEqual(stepAmountConflicts(importText(SOUP.replace("Bring 2 cups", "Bring 3 cups"))), []);
  assert.deepEqual(stepAmountConflicts(importText(SOUP.replace("Bring 2 cups of chicken broth", "Bring 2 cups of the broth, reserving the rest,"))), []);
});

test("the fixture recipes have no conflicting amounts", () => {
  for (const f of ["one-pot-taco-mac.txt", "one-pot-taco-mac-web-print.txt", "sweet-potato-turkey-skillet.txt"]) {
    assert.deepEqual(stepAmountConflicts(importText(read(`../fixtures/import-files/${f}`))), [], f);
  }
});

test("scaling to a number of meals multiplies every amount and is marked as scaled", () => {
  const r = importText(SOUP);
  const six = scaleToServings(r, 6);
  assert.equal(six.portions, 6);
  assert.equal(six.lines[0]!.quantity.amount, 4.5);
  assert.ok(isScaled(six));
  assert.ok(!isScaled(r));
  assert.equal(scaleToServings(r, 4), r);
  assert.equal(withMeals({ meals: 5 } as never, 8).meals, 8);
});
