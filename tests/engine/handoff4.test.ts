// Fourth outside review (2026-12-07): a one-pot taco mac and a sweet potato turkey skillet,
// imported from web recipes that give a weight beside each count ("1 can (420g)"), six
// containers, green onions excluded, the beef swapped for 97% lean. One test (or more) for
// each finding; the recipes are written in the same layout, in our own words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FoodDb,
  YieldDb,
  STARTING_PROFILE,
  applyPreferences,
  auditRecipe,
  buildShoppingList,
  calculateRecipe,
  cookingSteps,
  defaultSettings,
  fitSauceToSteps,
  guessRole,
  guessState,
  linkSteps,
  onePotLiquids,
  optimizeRecipe,
  parseRecipeText,
  portionRecipe,
  quantityFor,
  recipeFromImport,
  specifiedName,
  suggestFoods,
  wantFor,
  type FoodDbFile,
  type Recipe,
  type ReviewedLine,
} from "../../src/engine/index.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const db = new FoodDb(JSON.parse(read("../../public/data/fooddb.json")) as FoodDbFile);
const yields = new YieldDb(JSON.parse(read("../../public/data/yields.json")));
const settings = defaultSettings();
const prefs = STARTING_PROFILE.preferences; // includes "No green onions"

/** Import as the review screen does when every line is accepted (the broth set to beef where a test says so). */
function importText(text: string, pick: Record<string, number> = {}): Recipe {
  const parsed = parseRecipeText(text);
  const links = linkSteps(parsed.ingredients.map((p) => ({ name: p.name, group: p.group })), parsed.steps);
  const lines: ReviewedLine[] = [];
  parsed.ingredients.forEach((p, i) => {
    const food = pick[p.name] ? db.get(pick[p.name]!) : suggestFoods(p.name, db, 1, wantFor(p))[0];
    const q = food ? quantityFor(p, food) : null;
    if (!food || !q?.quantity) return;
    lines.push({ name: p.name, food, quantity: q.quantity, state: guessState(food, p.name), role: guessRole(food, p.name), optional: p.optional, group: p.group, usedInSteps: links[i]!.steps, ...(links[i]!.inferred ? { stepsInferred: true } : {}), confirmed: [] });
  });
  return recipeFromImport({ id: "r", title: parsed.title ?? "Recipe", servings: parsed.servings!, lines, steps: parsed.steps, notes: parsed.notes, source: { kind: "paste", text, importedAt: "2026-12-07T00:00:00Z" } });
}
const prepared = (r: Recipe) => fitSauceToSteps(applyPreferences(r, prefs).recipe, db).recipe;
const tacoText = read("../fixtures/import-files/one-pot-taco-mac.txt");
const skilletText = read("../fixtures/import-files/sweet-potato-turkey-skillet.txt");
const taco = importText(tacoText, { broth: 171538 }); // you pick beef broth for a beef dish
const skillet = importText(skilletText);
const line = (r: Recipe, re: RegExp) => r.lines.find((l) => re.test(l.name))!;
const gramsOf = (r: Recipe, re: RegExp) => calculateRecipe(r, db).lines.find((l) => l.lineId === line(r, re).id)!.grams;
const p750 = settings.presets.find((p) => p.kcal === 750)!;
const tacoPlan = () => {
  const res = optimizeRecipe(prepared(taco), p750, db, { bounds: settings.bounds });
  const opts = res.ok ? res.alternatives : res.options;
  return (opts.find((o) => /97% lean/.test(o.title)) ?? opts[0])!.plan;
};
const stepText = (r: Recipe, containers = r.portions) =>
  cookingSteps(r, containers).map((st) => st.parts.map((p) => (p.kind === "text" ? p.text : ` (${p.lineId}${p.each ? ` each/${p.each}` : ""}${p.with ? ` +${p.with.join("+")}` : ""})`)).join("") + (st.also.length ? ` ALSO:${st.also.join(",")}` : ""));

// ---------- 1. Missing cooking actions ----------

test("1. a web page printed to PDF: the print header, footer and '1/2' don't break the step that runs onto page 2", () => {
  const p = parseRecipeText(read("../fixtures/import-files/one-pot-taco-mac-web-print.txt"));
  assert.equal(p.title, "One-Pot Taco Mac");
  assert.equal(p.steps.length, 7);
  assert.match(p.steps[3]!, /bring to a boil\. Stir in the dry macaroni\.$/);
  assert.ok(!p.steps.some((s) => /https?:|\b1\/2\b|\d{1,2}:\d{2}\s*[AP]M/i.test(s)), p.steps.join(" | "));
  assert.deepEqual(p.ingredients.map((i) => i.name), parseRecipeText(tacoText).ingredients.map((i) => i.name));
});

test("1. the method is kept in order, with every required ingredient used where the steps say", () => {
  const steps = stepText(prepared(taco));
  assert.equal(steps.length, 8); // 7 of the recipe's own + storage
  assert.match(steps[3]!, /crushed tomatoes \(canned-crushed-tomatoes\) and broth \(broth\) and bring to a boil\. Stir in the dry macaroni \(dry-macaroni\)/);
  assert.match(steps[4]!, /cook for 10-12 minutes until the pasta is tender, stirring once at about 5-6 minutes/);
  assert.match(steps[5]!, /Turn off the heat, stir in the milk \(milk\)/);
  assert.ok(!steps.some((s) => /ALSO:/.test(s)), "nothing listed under 'Also'");
});

test("1. regression: without the cook-pasta step, the macro sums still pass but the recipe can't be verified", () => {
  const cut = tacoText.replace(/^Add the crushed tomatoes and broth.*\n/m, "").replace(/^Cover, turn the heat to low.*\n/m, "");
  const r = importText(cut, { broth: 171538 });
  const calc = calculateRecipe(r, db);
  const plan = { yields, packages: settings.packages, shopping: buildShoppingList(r, calc, db, yields, settings.packages), portioning: portionRecipe(r, calc, yields) };
  const report = auditRecipe(r, calc, db, settings.profile, { plan });
  assert.equal(report.audits.find((a) => a.id === 2)!.status, "pass", "nutrition arithmetic is fine");
  const consistency = report.audits.find((a) => a.id === 5)!;
  assert.equal(consistency.status, "fail");
  for (const name of ["dry macaroni", "canned crushed tomatoes", "broth"]) assert.ok(consistency.findings.some((f) => f.startsWith("Method:") && f.includes(`"${name}"`)), `${name}: ${consistency.findings.join(" / ")}`);
  assert.equal(report.status, "needs_review");
});

// ---------- 2. Source weights ----------

test("2. the recipe's own weights are kept with the count: 420 g can, 750 g of sweet potatoes, 100 g half onion, 150 g peppers", () => {
  assert.equal(gramsOf(taco, /crushed tomatoes/), 420);
  assert.equal(gramsOf(taco, /^red bell pepper/), 150);
  assert.equal(gramsOf(taco, /^broth/), 480);
  assert.equal(gramsOf(taco, /^cumin/), 6);
  assert.equal(gramsOf(skillet, /sweet potatoes/), 750);
  assert.equal(gramsOf(skillet, /sweet onion/), 100);
  assert.equal(gramsOf(skillet, /poblano/), 250);
  // The count stays the count: "1 can", "3 sweet potatoes", "½ onion".
  assert.deepEqual(line(taco, /crushed tomatoes/).quantity, { kind: "count", amount: 1, portionLabel: "can", gramsEach: 420 });
  assert.equal(line(skillet, /sweet potatoes/).quantity.amount, 3);
  assert.equal(line(skillet, /sweet onion/).quantity.amount, 0.5);
});

test("2. regression: changing the nutrient record never replaces the recipe's weight with a USDA household size", () => {
  const swapped: Recipe = { ...taco, lines: taco.lines.map((l) => (/crushed tomatoes/.test(l.name) ? { ...l, food: { kind: "usda", fdcId: 170051 } } : l)) };
  assert.equal(gramsOf(swapped, /crushed tomatoes/), 420, "still 420 g, not USDA's 190 g can");
});

test("2. six servings start from the proportional weights; the cooking liquid follows the pasta", () => {
  const plan = tacoPlan();
  const calc = plan.calc;
  const g = (re: RegExp) => calc.lines.find((l) => l.lineId === line(taco, re).id)!.grams;
  // Proportional baseline for 6 is 504 g of tomatoes; a deliberate whole-can or half-can amount, never USDA's 190 g can.
  assert.ok([420, 630].includes(Math.round(g(/crushed tomatoes/))), `tomatoes ${g(/crushed tomatoes/)}`);
  assert.deepEqual(onePotLiquids(prepared(taco)).sort(), [line(taco, /^broth/).id, line(taco, /crushed tomatoes/).id].sort());
  const pastaFactor = g(/macaroni/) / (283.5 * 6 / 5);
  const brothFactor = g(/^broth/) / (480 * 6 / 5);
  assert.ok(Math.abs(brothFactor - pastaFactor) < 0.08, `broth ×${brothFactor.toFixed(2)} vs pasta ×${pastaFactor.toFixed(2)}`);
});

// ---------- 3. Food matches ----------

test("3. broth with no kind asks you to pick (chicken offered first, never fish broth); crushed tomatoes are crushed; cumin uses its stated weight", () => {
  const broth = parseRecipeText(tacoText).ingredients.find((p) => p.name === "broth")!;
  assert.ok(broth.flags.some((f) => f.code === "which_kind" && f.severity === "fix"));
  const first = suggestFoods("broth", db, 6);
  assert.match(first[0]!.description, /chicken broth/i);
  assert.ok(!first.some((f) => /fish/i.test(f.description)));
  assert.match(db.get((line(taco, /crushed tomatoes/).food as { fdcId: number }).fdcId).description, /^Tomatoes, crushed, canned/);
  assert.match(db.get((line(taco, /93\/7 ground beef/).food as { fdcId: number }).fdcId).description, /93% lean/);
  assert.match(db.get((line(skillet, /ground turkey/).food as { fdcId: number }).fdcId).description, /93% lean/);
});

test("3. the variety the numbers use is carried into the names the shopper and cook see", () => {
  assert.equal(specifiedName("shredded cheese", "Cheese, cheddar"), "shredded cheddar cheese");
  assert.equal(specifiedName("milk", "Milk, reduced fat, fluid, 2% milkfat, with added vitamin A and vitamin D"), "2% milk");
  assert.equal(specifiedName("broth", "Soup, beef broth or bouillon canned, ready-to-serve"), "beef broth");
  assert.equal(specifiedName("93/7 ground turkey", "Turkey, ground, 93% lean/ 7% fat, raw"), "93% lean ground turkey");
  const items = buildShoppingList(taco, calculateRecipe(taco, db), db, yields, settings.packages).items.map((i) => i.name);
  for (const n of ["shredded cheddar cheese", "2% milk", "beef broth"]) assert.ok(items.includes(n), `${n} in ${items.join(", ")}`);
});

// ---------- 4. Exclusions and ingredient references ----------

test("4. leaving out green onions removes their whole prep sentence and garnish, and nothing else", () => {
  const steps = prepared(taco).steps.map((s) => s.text);
  assert.equal(steps[0], "Dice the bell peppers.");
  assert.match(steps[1]!, /then add the bell peppers and cook until softened\.$/);
  assert.match(steps[6]!, /top each with shredded cheese\.$/);
  for (const s of steps) assert.ok(!/green onion|\bwhites\b|\btops\b|garnish|Slice the keeping/i.test(s), s);
  const sk = prepared(skillet).steps.map((s) => s.text);
  assert.match(sk[8]!, /Top each with cheese and 1\/4 cup salsa\.$/);
});

test("4. 'the peppers' are the poblanos or bell peppers, never the black pepper; 'the bell peppers' carry both amounts", () => {
  const sk = stepText(prepared(skillet));
  const pepper = line(skillet, /^pepper$/).id;
  assert.ok(!sk[2]!.includes(`(${pepper}`), sk[2]);
  assert.match(sk[2]!, /Wash the peppers \(poblano-peppers\)/);
  assert.match(sk[5]!, new RegExp(`pepper \\(${pepper}\\)`));
  const tc = stepText(prepared(taco));
  assert.match(tc[0]!, /Dice the bell peppers \(red-bell-pepper \+green-bell-pepper\)\./);
});

// ---------- 5. Conflicting quantities ----------

test("5. one amount per action: the step's own '1 Tbsp' and '1/4 cup' give way to the plan's; toppings are per container; the plan's serving count throughout", () => {
  const res = optimizeRecipe(prepared(skillet), settings.presets.find((p) => p.kcal === 850)!, db, { bounds: settings.bounds });
  const plan = res.ok ? res.plan : res.options[0]!.plan;
  const steps = stepText(plan.recipe, 6);
  assert.match(steps[3]!, /^Heat olive oil \(olive-oil\) in a skillet/);
  assert.match(steps[8]!, /between 6 containers/);
  assert.match(steps[8]!, /Top each with cheese \(shredded-cheese each\/6\) and salsa \(salsa each\/6\)\.$/);
  for (const s of steps) assert.ok(!/\b5 (?:containers|servings)\b/.test(s), s);
});

// ---------- 6. Arithmetic and cooked yield ----------

test("6. cooked weight: ground meat browns down, and one-pot pasta takes its water from the broth and tomatoes (not counted twice)", () => {
  const calc = calculateRecipe(taco, db);
  const por = portionRecipe(taco, calc, yields);
  assert.ok(por.batchCookedGrams < calc.batchGrams, `cooked ${por.batchCookedGrams} vs raw ${calc.batchGrams}`);
  const beef = por.lines.find((l) => /beef/.test(l.name))!;
  assert.ok(Math.abs(beef.cookedGrams / beef.rawGrams - 0.69) < 0.005);
  const sk = portionRecipe(prepared(skillet), calculateRecipe(prepared(skillet), db), yields);
  const turkey = sk.lines.find((l) => /turkey/.test(l.name))!;
  assert.ok(turkey.cookedGrams < turkey.rawGrams * 0.75);
  // Salsa in its own container and cheese on top are portioned by amount, not by weight.
  assert.deepEqual(sk.addOns.map((a) => `${a.name}:${a.where}`).sort(), ["salsa:side", "shredded cheese:top"]);
  assert.ok(sk.perContainerMainGrams < sk.perContainerGrams);
});

test("6. targets are checked on unrounded values, recomputed from full-precision USDA values", () => {
  const plan = tacoPlan();
  const again = calculateRecipe(plan.recipe, db);
  assert.equal(again.perPortion.kcal.value, plan.perMeal.kcal);
  for (const t of plan.targets) assert.equal(t.ok, t.value >= t.range.min - 1e-9 && t.value <= t.range.max + 1e-9);
});

// ---------- 7. Shopping ----------

test("7. packages from aggregated usable weights: 433 g macaroni = one 16 oz box, 157.5 g cheddar = one 8 oz bag, 3 lb 8.3 oz beef = four 1 lb packs", () => {
  const mass = (id: string, name: string, fdcId: number, g: number) => ({ id, name, food: { kind: "usda" as const, fdcId }, quantity: { kind: "mass" as const, amount: g, unit: "g" as const }, state: "raw" as const, role: "other" as const });
  const r: Recipe = {
    id: "x", name: "x", portions: 6, steps: [],
    lines: [mass("mac", "dry macaroni", 169736, 433), mass("ch1", "shredded cheese", 328637, 91.9), mass("ch2", "shredded cheese", 328637, 65.6), mass("beef", "97% lean ground beef", 2514743, 1596.2)],
  };
  const items = buildShoppingList(r, calculateRecipe(r, db), db, yields, settings.packages).items;
  const count = (re: RegExp) => { const it = items.find((i) => re.test(i.name))!; return it.buy.kind === "package" ? it.buy.count : -1; };
  assert.equal(count(/macaroni/), 1);
  assert.equal(count(/cheese/), 1);
  assert.equal(count(/beef/), 4);
  // Ground turkey has a package size too, so it isn't "at least 5 lb 2 oz".
  assert.ok(settings.packages.some((p) => p.key === "ground-turkey-1lb"));
});

// ---------- the real web print: two pages, the browser's header on each ----------

test("1. a two-page web print (date + page title header, address + '1/2' footer) is one recipe with every step", async () => {
  const { findRecipes } = await import("../../src/engine/index.ts");
  const page1 = [
    "12/7/26, 10:05 AM", "Skillet Mac", "", "A quick one pot dinner.", "Prep Time 10 mins", "Servings: 5 Calories: 600kcal", "",
    "Ingredients", "2 lbs ground beef 93/7", "1 tbsp oil", "10 oz macaroni", "1 medium red bell pepper", "1 medium green bell pepper",
    "1 bunch green onions", "1 can crushed tomatoes", "2 cups broth", "1 cup milk", "2 tbsp chili powder", "2 tsp ground cumin",
    "0.75 cup shredded cheese", "salt and pepper to taste", "", "Instructions", "For the Pasta",
    "1. Wash and dice your peppers. Slice the green onions.", "Separate the tops for garnishing and the whites for cooking.",
    "2. In a large pot, heat the oil and brown the ground beef with a little salt.",
    "3. Add your peppers and green onion whites and cook until soft.",
    "4. Measure out all of your spices. Dump in the spices and cook for a minute.",
    "https://example.com/wprm_print/skillet-mac", "1/2",
  ].join("\n");
  const page2 = [
    "12/7/26, 10:05 AM", "", "Skillet Mac - THE RECIPE SITE",
    "5. Add the crushed tomatoes and broth. Bring to a boil and add in the pasta.",
    "6. Cover and cook on low for 10-12 minutes until the pasta is cooked.",
    "7. Turn off the heat and stir in the milk. Adjust with salt and pepper as needed.",
    "Plating", "1. This recipe makes 5 servings. Divide the contents of the pot evenly between your containers.",
    "2. Measure out the shredded cheese and divide it evenly over each dish. Finish by garnishing with the green onion tops.",
    "Nutrition", "Calories: 600kcal | Carbohydrates: 50g | Protein: 50g | Fat: 20g",
    "https://example.com/wprm_print/skillet-mac", "2/2",
  ].join("\n");
  const found = findRecipes([page1, page2]);
  assert.equal(found.length, 1);
  assert.deepEqual(found[0]!.pages, [1, 2]);
  const p = parseRecipeText(found[0]!.text);
  assert.equal(p.title, "Skillet Mac");
  assert.equal(p.steps.length, 9);
  assert.match(p.steps[4]!, /^Add the crushed tomatoes and broth/);
  assert.ok(!p.steps.some((s) => /https?:|THE RECIPE SITE|\b[12]\/2\b|10:05/.test(s)), p.steps.join(" | "));

  // Through preferences and cooking: one divide step with the plan's count, cheese per dish, spices at "the spices",
  // the green onions' parts sentence gone, black pepper only where it seasons.
  const r = importText(found[0]!.text, { broth: 171538 });
  const steps = stepText(prepared(r), 6);
  const macaroni = line(r, /macaroni/).id;
  assert.ok(!line(r, /macaroni/).stepsInferred, "\"the pasta\" is the macaroni");
  assert.match(steps[4]!, new RegExp(`add in the pasta \\(${macaroni}\\)`));
  assert.equal(steps[0], "Wash and dice your peppers (red-bell-pepper +green-bell-pepper).");
  assert.match(steps[3]!, /all of your spices \(chili-powder \+ground-cumin\)/);
  assert.match(steps[7]!, /^This makes 6 containers\. Divide the contents of the pot evenly between your containers \(6 containers:/);
  assert.match(steps[8]!, /shredded cheese \(shredded-cheese each\/6\) and divide it evenly over each dish\.$/);
  assert.match(steps[6]!, /salt \(salt\) and pepper \(pepper\) as needed/);
  const { stepsDivide } = await import("../../src/engine/index.ts");
  assert.equal(stepsDivide(prepared(r)), true, "no extra 'Divide into 6 containers' step");
});

test("4. a recipe card's grey note after the name stays out of it: '2 poblano peppers green peppers work fine'", () => {
  const p = parseRecipeText("Ingredients\n2 poblano peppers green peppers work fine\n1 Tbsp garlic minced\nInstructions\nDice the peppers.").ingredients;
  assert.equal(p[0]!.name, "poblano peppers");
  assert.equal(p[0]!.prep, "green peppers work fine");
  assert.equal(p[1]!.name, "garlic");
});
