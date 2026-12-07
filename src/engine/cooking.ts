/**
 * The cookable recipe: the original steps with each ingredient's amount
 * written in where the step first uses it, e.g. "combine chicken breast
 * (1 lb 9 oz) with soy sauce (2 Tbsp)". The wording stays the recipe's own;
 * only amounts are added. Amounts come from the recipe being shown (the
 * original or a scaled plan), so a scaled plan reads with its new amounts.
 *
 * Each ingredient's amount is written once: in the first step that uses it
 * that another ingredient of the same name hasn't taken ("soy sauce" in the
 * marinade goes in step 1, the second "soy sauce" in the rice step). When the
 * step doesn't name the ingredient (the app worked out where it goes), the
 * amount is listed after the step instead: "Also: avocado oil (1 Tbsp)".
 */
import { BLACK_PEPPER, WORD_ALIASES, stepMentionsLine } from "./audit.ts";
import type { IngredientLine, Recipe } from "./recipe.ts";
import { isMassUnit, massToGrams } from "./units.ts";
import { SAUCE_GROUP } from "./optimizer.ts";
import { servingOfGroup } from "./sauce.ts";

/**
 * An amount written into a step. `share` is set when the steps use one listed amount in
 * several places ("season with salt" twice): "part" is the first (k of `of` places), "rest" a later one.
 */
export type StepPart =
  | { kind: "text"; text: string }
  | {
      kind: "amount";
      lineId: string;
      share?: { at: number; of: number };
      /** "Top each with cheese": the amount for one container (the batch amount ÷ each). */
      each?: number;
      /** Other lines the same words name ("the bell peppers" = the red and the green one): their amounts go here too. */
      with?: string[];
    };

export interface CookingStep {
  parts: StepPart[];
  /** Ingredients for this step that the wording doesn't name. */
  also: string[];
  /** A step the app added (cooking the rice ahead, storing the containers), not one of the recipe's own. */
  added?: "prep" | "store";
}

/**
 * Which step carries each line's amount (1-based), or null if none: the first
 * linked step that names it in full ("bell peppers", not the "black pepper" of
 * another line), else the first that names it at all, else the first linked step;
 * a step another line of the same name already took is skipped.
 */
export function amountSteps(recipe: Recipe): Map<string, number | null> {
  const taken = new Map<string, Set<number>>();
  const out = new Map<string, number | null>();
  for (const line of recipe.lines) {
    const steps = (line.usedInSteps ?? []).filter((n) => n >= 1 && n <= recipe.steps.length);
    const key = line.name.toLowerCase().trim();
    const used = taken.get(key) ?? new Set<number>();
    const open = steps.filter((n) => !used.has(n));
    const text = (n: number) => recipe.steps[n - 1]!.text;
    const pick =
      (line.stepsInferred ? undefined : open.find((n) => mentionPass(text(n), line.name, [], true))) ??
      (line.stepsInferred ? undefined : open.find((n) => mentionPass(text(n), line.name, [], false))) ??
      open[0] ?? steps[0] ?? null;
    if (pick !== null) used.add(pick);
    taken.set(key, used);
    out.set(line.id, pick);
  }
  return out;
}

const WORD = /[A-Za-zÀ-ÿ0-9%']+(?:-[A-Za-zÀ-ÿ]+)*/g;

/** Where in the step text the ingredient is named: [start, end) of the run of its words, avoiding spans already taken. */
const QUALIFIER = /^(?:black|white|red|green|yellow|orange|bell|sweet|brown|cayenne|chili|chilli|sesame|olive|coconut|peanut|soy|fish|hot|lemon|lime|garlic|onion|chicken|beef|turkey|pork|cracked|ground|crushed|freshly|avocado|canola|vegetable|truffle)$/i;

/** strict: the run must hold every distinctive word of the name ("bell pepper", not just "pepper"). */
function mentionPass(text: string, name: string, taken: [number, number][], strict: boolean): [number, number] | null {
  if (!stepMentionsLine(text, name)) return null;
  const distinctive = (name.toLowerCase().match(WORD) ?? []).filter((w) => w.length >= 3 && !/^(?:and|with|the|for|of|or|red|green|yellow|white|black|fresh|large|small|medium|lean|light|low|fat|free|raw|cooked|uncooked|dry|dried|frozen|chopped|diced|sliced|minced|grated|shredded|boneless|skinless)$/.test(w));
  const nameWords = new Set((name.toLowerCase().match(WORD) ?? []).flatMap((w) => [w, w.replace(/(?:es|s)$/, ""), ...(WORD_ALIASES[w] ?? []).filter((a) => !a.includes(" "))]));
  const words = [...text.matchAll(WORD)];
  const same = (w: string) => nameWords.has(w.toLowerCase()) || nameWords.has(w.toLowerCase().replace(/(?:es|s)$/, ""));
  const free = (a: number, b: number) => !taken.some(([x, y]) => a < y && b > x);
  for (let i = 0; i < words.length; i++) {
    const before = words[i - 1];
    const pair = before ? text.slice(before.index!, words[i]!.index! + words[i]![0].length) : words[i]![0];
    const blackPepper = BLACK_PEPPER.test(name.trim());
    const around = text.slice(Math.max(0, words[i]!.index! - 40), words[i]!.index! + words[i]![0].length + 14);
    if (!same(words[i]![0]) || !(blackPepper ? stepMentionsLine(around, name) : stepMentionsLine(words[i]![0], name) || stepMentionsLine(pair, name))) continue;
    // Back up and run forward over the ingredient's own words ("sauce" → "soy sauce").
    let s0 = i;
    while (s0 > 0 && same(words[s0 - 1]![0]) && text.slice(words[s0 - 1]!.index! + words[s0 - 1]![0].length, words[s0]!.index!).trim() === "") s0--;
    let j = i;
    while (j + 1 < words.length && same(words[j + 1]![0]) && text.slice(words[j]!.index! + words[j]![0].length, words[j + 1]!.index!).trim() === "") j++;
    // A run followed by another food word belongs to that food ("egg" in "egg whites" isn't the eggs).
    const start = words[s0]!.index!;
    const end = words[j]!.index! + words[j]![0].length;
    const nextWord = words[j + 1];
    const glued = nextWord && text.slice(end, nextWord.index!).trim() === "" && /^(?:whites?|yolks?|noodles|sauce|paste|powder|oil|juice|stock|broth|milk|cream|cheese|butter|flakes|seeds)$/i.test(nextWord[0]) && !same(nextWord[0]);
    const run = text.slice(start, end).toLowerCase();
    const prev = words[s0 - 1];
    const qualified = prev && text.slice(prev.index! + prev[0].length, start).trim() === "" && QUALIFIER.test(prev[0]) && !same(prev[0]);
    const covers = distinctive.every((w) => new RegExp(`\\b${w.replace(/(?:es|s)$/, "")}`).test(run));
    // "the peppers" are the vegetables, not the black pepper.
    if (BLACK_PEPPER.test(name.trim()) && (/peppers$/i.test(run) || !stepMentionsLine(text.slice(Math.max(0, start - 30), end + 12), name))) {
      i = j;
      continue;
    }
    if (glued || qualified || !free(start, end) || (strict && !covers)) {
      i = j;
      continue;
    }
    return [start, end];
  }
  return null;
}

/** An amount written just before an ingredient's name in a step: "1 Tbsp ", "1/4 cup ", "2 ", "½ cup of the ". */
const STATED_AMOUNT = /(?:^|[\s(])((?:\d+\s+)?(?:\d+(?:[./]\d+)?|[½¼¾⅓⅔⅛])(?:\s*(?:-|–|to)\s*(?:\d+(?:[./]\d+)?|[½¼¾⅓⅔⅛]))?\s*(?:tsp|teaspoons?|tbsp|tablespoons?|cups?|oz|ounces?|g|grams?|lbs?|pounds?|ml|cloves?|cans?|large|medium|small)?\.?\s+(?:of\s+)?(?:the\s+)?)$/i;
/** "Top each with cheese", "add to each container": the amounts after it are per container. */
const EACH_BEFORE = /\b(?:(?:top|sprinkle|garnish|spoon|drizzle|add|put|place|finish)\w*\s+each\b|\beach\s+(?:container|serving|portion|meal|bowl|box)\b)/i;
/** "the shredded cheese and divide it evenly over each dish". */
const EACH_AFTER = /^[^.]{0,30}\b(?:divide|split|spread|sprinkle)\w*\s+(?:it|them)\b[^.]{0,20}\b(?:over|between|among|on(?:to)?)\s+(?:each|every|the|your)\s+(?:dish|dishes|containers?|bowls?|portions?|servings?|meals?)\b/i;
const PER_CONTAINER_AFTER = /^[^.]{0,12}\b(?:each|per (?:container|serving|portion|meal|bowl))\b/i;

/** "Divide the contents evenly between your containers" (no number): the plan's count goes in. */
const DIVIDE_ANY = /\b((?:divide|split|portion|distribute)\w*\b[^.]*?\b(?:into|between|among|amongst)\s+(?:each of\s+)?(?:your|the)\s+(?:meal[- ]prep\s+)?(?:containers|bowls|boxes|dishes))\b/i;
/** "This recipe makes 5 servings.": the plan makes a different number. */
const MAKES = /\b(?:this|the) recipe makes \d+\s+(?:servings|portions|meals|containers)\b\.?\s*/i;
/** "the spices", "all of the seasonings": every spice the steps don't name on its own. */
const SPICES = /\b(?:all (?:of )?(?:the|your) |the |your )?(?:spices|seasonings|spice mix|spice blend)\b/i;

const DIVIDE = /\b((?:divide|split|portion|distribute|share)\w*\b[^.]*?\b(?:into|between|among)\s+)(\d+)(\s+(?:equal\s+)?(?:portions|containers|servings|meals|bowls|boxes|parts|equal))/i;

/** "leaving a bit for flavor": where the grease that stays in the pan is named. */
const LEAVE = /\bleav(?:e|ing)\s+(?:a (?:bit|little|tablespoon|teaspoon|splash)|some|about \d[^.,]*?|just enough|a thin layer)\b/i;

/** The meat's own word ("chicken", "beef", "shrimp"), for steps that don't repeat its whole name. */
const meatWord = (l: IngredientLine) => {
  const w = /\b(chicken|turkey|duck|beef|steak|pork|lamb|veal|salmon|tuna|cod|tilapia|fish|shrimp|prawns?|meatballs?|sausages?|burgers?|patties|mince|meat)\b/i.exec(l.name)?.[1] ?? "meat";
  return new RegExp(`\\b(?:${w.replace(/s$/, "")}s?|meat)\\b`, "i");
};

/** A step split into sentences, each keeping its trailing space. */
const sentencesOf = (t: string) => t.match(/[^.!?]+(?:[.!?]+|$)\s*/g) ?? [t];

const gramsOfMass = (l: IngredientLine) => (l.quantity.kind === "mass" && isMassUnit(l.quantity.unit) ? massToGrams(l.quantity.amount, l.quantity.unit) : 0);

/** USDA safe minimum internal temperature for a raw meat, or null (bacon, cooked or canned meat, eggs, tofu…). */
export function safeTemperature(line: IngredientLine): { text: string; f: number } | null {
  const n = line.name.toLowerCase();
  if (line.role !== "protein" || /\b(?:cooked|rotisserie|canned|deli|smoked|jerky|bacon|ham|prosciutto|salami|pepperoni|chorizo|eggs?|egg whites?|tofu|tempeh|beans?|lentils?|cottage|yogurt|protein powder|whey|surimi|imitation)\b/.test(n)) return null;
  if (/\b(?:chicken|turkey|duck|poultry|hens?)\b/.test(n)) return { f: 165, text: "It's done when a thermometer in the thickest piece reads 165°F (74°C)." };
  if (/\b(?:ground|mince|minced|burgers?|patties|sausages?|meatballs?)\b/.test(n)) return { f: 160, text: "It's done when a thermometer reads 160°F (71°C)." };
  if (/\b(?:salmon|tuna|cod|tilapia|fish|shrimp|prawns?|halibut|trout|mahi|scallops?|crab|lobster)\b/.test(n)) return { f: 145, text: "It's done at 145°F (63°C) on a thermometer, or when it flakes easily." };
  if (/\b(?:beef|steak|sirloin|pork|lamb|veal|chops?|loin|tenderloin|roast|brisket|venison)\b/.test(n)) return { f: 145, text: "It's done at 145°F (63°C) or more on a thermometer; rest it 3 minutes." };
  return null;
}

const COOKS = /\b(?:cook(?:s|ing)?|fry|fries|frying|air[ -]?fr(?:y|ies|ying)|bake[s]?|baking|roast(?:s|ing)?|grill(?:s|ing)?|sear(?:s|ing)?|brown(?:s|ing)?|saut(?:e|é|ee|é|eing|éing)|simmer(?:s|ing)?|broil(?:s|ing)?|poach(?:es|ing)?)\b/i;
const DONE = /\b(?:no (?:longer )?pink|cooked through|until (?:done|cooked|browned|golden)|juices run clear|internal temp)/i;
const AIR_FRYER = /\bair[ -]?fr(?:y|ier|yer)/i;
/** About 2 lb: more than most air fryer baskets hold in one layer. */
const AIR_FRYER_BATCH_G = 900;
const RICE_COOKED_IN_STEPS = /\b(?:cook|boil|steam|prepare|make)(?:ing|s)?\s+(?:the\s+|your\s+)?(?:\w+\s+){0,2}rice\b|\brice\b[^.]*\b(?:according to|per)\b[^.]*\b(?:package|packet|instructions)|\brice cooker\b|\b(?:add|stir in|pour in)\s+(?:the\s+)?(?:uncooked|dry|raw)\s+rice\b(?![^.]*\bcooked\b)/i;

/** Salt, pepper and other seasonings the steps add more than once from one listed amount. */
const SPLITTABLE = (l: IngredientLine) => /^(?:(?:sea |kosher |table |fine )?salt|(?:(?:cracked|ground|freshly ground) )?(?:black )?pepper|salt and pepper)$/i.test(l.name.trim());

/**
 * `grams` (the calculated grams of each line) lets a sauce step say how much each serving
 * really gets when rounding made the batch a little more or less than the step's figure.
 */
export function cookingSteps(recipe: Recipe, containers = recipe.portions, grams?: Map<string, number>): CookingStep[] {
  const where = amountSteps(recipe);
  // A seasoning whose amount is written in one step but that later steps add again
  // ("season with salt and pepper" in steps 3 and 5): those steps share the listed amount.
  const laterUses = new Map<number, string[]>();
  const shareCount = new Map<string, number>();
  for (const l of recipe.lines) {
    const n = where.get(l.id);
    if (!n || !SPLITTABLE(l) || l.stepsInferred) continue;
    const key = l.name.toLowerCase().trim();
    const twins = recipe.lines.filter((o) => o.id !== l.id && o.name.toLowerCase().trim() === key);
    for (let k = n + 1; k <= recipe.steps.length; k++) {
      if (twins.some((o) => where.get(o.id) === k || (where.get(o.id) ?? 0) > n)) break;
      if (!mentionPass(recipe.steps[k - 1]!.text, l.name, [], true) && !mentionPass(recipe.steps[k - 1]!.text, l.name, [], false)) continue;
      laterUses.set(k, [...(laterUses.get(k) ?? []), l.id]);
      shareCount.set(l.id, (shareCount.get(l.id) ?? 1) + 1);
    }
  }
  const shareSeen = new Map<string, number>();
  const sauceGroups = [...new Set(recipe.lines.map((l) => l.group).filter((g): g is string => !!g && SAUCE_GROUP.test(g)))];
  const sauceSaid = new Map(sauceGroups.map((g) => [g, servingOfGroup(recipe.steps.map((st) => st.text), g)] as const));
  // Where each raw meat is cooked: the first step from its amount on that names it and cooks it.
  const cookStep = new Map<string, number>();
  const sayTemp = (t: string) => /\d{3}\s*°?\s*F\b[^.]*\b(?:internal|thermometer|inside|center|centre)|\b(?:internal|thermometer)[^.]*\d{3}\s*°?\s*F\b/i.test(t);
  if (!recipe.steps.some((s) => sayTemp(s.text))) {
    for (const l of recipe.lines) {
      const from = where.get(l.id);
      if (!from || !safeTemperature(l)) continue;
      const named = (x: string) => stepMentionsLine(x, l.name) || meatWord(l).test(x);
      const cooks = (x: string) => DONE.test(x) || COOKS.test(x);
      // A sentence that cooks something else ("cook the rice", "while the pasta cooks") isn't the meat's.
      const other = (x: string) => recipe.lines.some((o) => o.id !== l.id && !safeTemperature(o) && o.role !== "seasoning" && stepMentionsLine(x, o.name));
      for (let n = from; n <= recipe.steps.length; n++) {
        const all = sentencesOf(recipe.steps[n - 1]!.text);
        const start = n === from ? Math.max(0, all.findIndex(named)) : 0;
        const ss = all.slice(start);
        const ok = ss.some((x) => named(x) && cooks(x) && !/\bwhile\b/i.test(x)) || (ss.some(named) && ss.some((x) => DONE.test(x))) || (n === from + 1 && COOKS.test(ss[0] ?? "") && !other(ss[0]!));
        if (ok) {
          cookStep.set(l.id, n);
          break;
        }
      }
      // No step says "cook" for it: the step that puts it in the pan.
      if (!cookStep.has(l.id)) cookStep.set(l.id, from);
    }
  }
  const out = recipe.steps.map((step, si): CookingStep => {
    const n = si + 1;
    // "Divide into 5 portions" follows the plan's number of containers.
    // The container weights are a forecast; weighing the cooked batch makes the split exact.
    let text = step.text.replace(DIVIDE, (_m, a: string, num: string, b: string) => `${a}${num === String(containers) ? num : String(containers)}${b} (weigh the finished batch and split it evenly)`);
    if (!DIVIDE.test(step.text)) text = text.replace(DIVIDE_ANY, (m: string) => `${m} (${containers} containers: weigh the finished batch and split it evenly)`);
    text = text.replace(MAKES, `This makes ${containers} containers. `).trim();
    // "Drizzle with ~50 g ranch per serving" when rounding made the batch a little more or less:
    // say what each serving really gets, so the whole batch (what's counted) is used.
    if (grams) {
      for (const g of sauceGroups) {
        const said = sauceSaid.get(g);
        if (!said || !text.includes(said.said)) continue;
        const made = recipe.lines.filter((l) => l.group === g).reduce((sum, l) => sum + (grams.get(l.id) ?? 0), 0);
        const each = made / containers;
        if (!(made > 0) || Math.abs(each - said.grams) <= said.grams * 0.03) continue;
        const base = said.said.trim();
        const end = /[.!?]$/.test(base) ? base.slice(-1) : "";
        text = text.replace(said.said, `${end ? base.slice(0, -1) : base} (the batch makes about ${Math.round(each)} g per serving: use it all)${end}`);
      }
    }
    // Food safety: the steps say how long; a thermometer says when it's done. The note goes
    // right after the sentence that cooks the meat.
    const extra: string[] = [];
    for (const l of recipe.lines) {
      if (cookStep.get(l.id) !== n) continue;
      const t = safeTemperature(l)!;
      const batches = "Cook it in batches in a single layer so the pieces don't crowd the basket.";
      if (AIR_FRYER.test(text) && gramsOfMass(l) >= AIR_FRYER_BATCH_G && !extra.includes(batches)) extra.push(batches);
      if (!extra.includes(t.text)) extra.push(t.text);
    }
    if (extra.length) {
      const sentences = sentencesOf(text);
      const meats = recipe.lines.filter((l) => cookStep.get(l.id) === n);
      const names = (x: string) => meats.some((l) => stepMentionsLine(x, l.name) || meatWord(l).test(x));
      const cooks = (x: string) => DONE.test(x) || COOKS.test(x);
      const other = (x: string) => recipe.lines.some((o) => !meats.includes(o) && !safeTemperature(o) && o.role !== "seasoning" && stepMentionsLine(x, o.name));
      let k = sentences.findIndex((x) => names(x) && DONE.test(x));
      if (k < 0) k = sentences.findIndex((x) => names(x) && cooks(x) && !other(x) && !/\b(?:marinates?|marinating|while)\b/i.test(x));
      if (k < 0) k = sentences.findIndex((x) => names(x) && cooks(x) && !/\b(?:marinates?|marinating|while)\b/i.test(x));
      if (k < 0) k = sentences.findIndex((x) => DONE.test(x));
      if (k < 0) k = sentences.findIndex((x) => cooks(x) && !other(x));
      if (k < 0) k = sentences.length - 1;
      const head = sentences.slice(0, k + 1).join("").replace(/\s+$/, "");
      const tail = sentences.slice(k + 1).join("");
      text = `${head}${/[.!?]$/.test(head) ? "" : "."} ${extra.join(" ")}${tail ? ` ${tail}` : ""}`;
    }
    // Longer names first, so "egg whites" claims its words before "eggs".
    const here = recipe.lines.filter((l) => where.get(l.id) === n).sort((a, b) => b.name.split(/\s+/).length - a.name.split(/\s+/).length);
    const inserts: { at: number; from?: number; lineId: string; share?: { at: number; of: number }; each?: number; with?: string[] }[] = [];
    const taken: [number, number][] = [];
    const also: string[] = [];
    // Full-name matches for every ingredient first, then single words, so "pepper" goes to the black pepper.
    const placed = new Set<string>();
    // The grease left in the pan gets its amount where the step says how much to leave
    // ("leaving a bit (5.5 g) for flavor"), not next to the grease being poured off.
    for (const line of here) {
      if (!/\b(?:grease|drippings|fat)\b/i.test(line.name) || !/left in the pan/i.test(line.name)) continue;
      const m = LEAVE.exec(text);
      if (!m) continue;
      const span: [number, number] = [m.index, m.index + m[0].length];
      taken.push(span);
      inserts.push({ at: span[1], lineId: line.id });
      placed.add(line.id);
    }
    for (const strict of [true, false]) {
      for (const line of here) {
        if (placed.has(line.id) || line.stepsInferred) continue;
        const span = mentionPass(text, line.name, taken, strict);
        if (span) {
          taken.push(span);
          inserts.push({ at: span[1], from: span[0], lineId: line.id });
          placed.add(line.id);
        }
      }
    }
    // "Dice the bell peppers" names the red and the green one together: both amounts go there.
    for (const line of here) {
      if (placed.has(line.id) || line.stepsInferred) continue;
      const tail = ((line.name.toLowerCase().match(WORD) ?? []).at(-1) ?? "").replace(/(?:es|s)$/, "");
      if (tail.length < 4 || BLACK_PEPPER.test(line.name.trim())) continue;
      // The words cover both (plural): "the bell peppers", "your peppers".
      const host = inserts.find((ins) => {
        if (ins.from === undefined) return false;
        const hostLine = recipe.lines.find((l) => l.id === ins.lineId)!;
        const hostTail = ((hostLine.name.toLowerCase().match(WORD) ?? []).at(-1) ?? "").replace(/(?:es|s)$/, "");
        return hostTail === tail && new RegExp(`\\b${tail}(?:e?s)\\b`, "i").test(text.slice(ins.from, ins.at));
      });
      if (!host) continue;
      host.with = [...(host.with ?? []), line.id];
      placed.add(line.id);
    }
    // "dump in all of the spices": the spices this step adds go right there.
    const spiceWord = SPICES.exec(text);
    if (spiceWord) {
      const spices = here.filter((l) => !placed.has(l.id) && l.role === "seasoning" && !SPLITTABLE(l));
      const at = spiceWord.index + spiceWord[0].length;
      if (spices.length && !taken.some(([x, y]) => at > x && at <= y)) {
        inserts.push({ at, lineId: spices[0]!.id, ...(spices.length > 1 ? { with: spices.slice(1).map((l) => l.id) } : {}) });
        for (const l of spices) placed.add(l.id);
      }
    }
    for (const line of here) if (!placed.has(line.id)) also.push(line.id);
    // "Top each with … ¼ cup salsa" when the salsa's amount was written in an earlier step: the plan's amount per container here too.
    for (const line of recipe.lines) {
      const at = where.get(line.id);
      if (!at || at >= n || here.includes(line) || SPLITTABLE(line) || containers <= 1) continue;
      const span = mentionPass(text, line.name, taken, true) ?? mentionPass(text, line.name, taken, false);
      if (!span) continue;
      const sentence = sentencesOf(text).reduce<{ start: number; s: string } | null>((acc, x, k, all) => {
        const start = all.slice(0, k).join("").length;
        return span[0] >= start && span[0] < start + x.length ? { start, s: x } : acc;
      }, null);
      if (!sentence || !EACH_BEFORE.test(sentence.s.slice(0, span[0] - sentence.start))) continue;
      taken.push(span);
      inserts.push({ at: span[1], from: span[0], lineId: line.id, each: containers });
    }
    for (const id of laterUses.get(n) ?? []) {
      const line = recipe.lines.find((l) => l.id === id)!;
      const span = mentionPass(text, line.name, taken, true) ?? mentionPass(text, line.name, taken, false);
      if (!span) continue;
      taken.push(span);
      inserts.push({ at: span[1], lineId: id });
    }
    for (const ins of inserts) {
      const of = shareCount.get(ins.lineId);
      if (!of) continue;
      const at = (shareSeen.get(ins.lineId) ?? 0) + 1;
      shareSeen.set(ins.lineId, at);
      ins.share = { at, of };
    }
    // An amount the step already writes ("Heat 1 Tbsp olive oil", "¼ cup salsa") is replaced by the
    // plan's amount, so each action shows one amount. "Top each with…" gets the amount per container.
    const cuts: [number, number][] = [];
    for (const ins of inserts) {
      if (ins.from === undefined) continue;
      const before = text.slice(0, ins.from);
      const adj = /(?:^|\s)((?:minced|chopped|diced|sliced|grated|shredded|fresh|ground|dried|crushed|melted|softened)\s+)$/i.exec(before);
      const upTo = adj ? ins.from - adj[1]!.length : ins.from;
      const m = STATED_AMOUNT.exec(text.slice(0, upTo));
      if (m) cuts.push([upTo - m[1]!.length, upTo]);
      const sentence = sentencesOf(text).reduce<{ start: number; s: string } | null>((acc, x, k, all) => {
        const start = all.slice(0, k).join("").length;
        return ins.from! >= start && ins.from! < start + x.length ? { start, s: x } : acc;
      }, null);
      if (sentence && containers > 1) {
        const inSentence = sentence.s.slice(0, ins.from! - sentence.start);
        const after = sentence.s.slice(ins.at - sentence.start);
        if (EACH_BEFORE.test(inSentence) || PER_CONTAINER_AFTER.test(text.slice(ins.at, ins.at + 30)) || EACH_AFTER.test(after)) ins.each = containers;
      }
    }
    const cut = (a: number, b: number) => {
      let out = "";
      let p0 = a;
      for (const [x, y] of [...cuts].sort((u, v) => u[0] - v[0])) {
        if (y <= a || x >= b) continue;
        out += text.slice(p0, Math.max(p0, x));
        p0 = Math.max(p0, y);
      }
      return out + text.slice(Math.min(p0, b), b);
    };
    inserts.sort((a, b) => a.at - b.at);
    const parts: StepPart[] = [];
    let pos = 0;
    for (const ins of inserts) {
      parts.push({ kind: "text", text: cut(pos, ins.at) });
      const part: StepPart = { kind: "amount", lineId: ins.lineId };
      if (ins.share) part.share = ins.share;
      if (ins.each) part.each = ins.each;
      if (ins.with) part.with = ins.with;
      parts.push(part);
      pos = ins.at;
    }
    parts.push({ kind: "text", text: cut(pos, text.length) });
    // Keep the recipe's order for the extra list.
    also.sort((a, b) => recipe.lines.findIndex((l) => l.id === a) - recipe.lines.findIndex((l) => l.id === b));
    return { parts: parts.filter((p) => p.kind !== "text" || p.text !== ""), also };
  });

  // Rice the steps use already cooked ("day-old cooked rice") but never say to cook.
  const allText = recipe.steps.map((s) => s.text).join(" ");
  const rice = recipe.lines.find((l) => /\brice\b/i.test(l.name) && !/\b(?:vinegar|wine|paper|noodles?|flour|cakes?|milk|bran)\b/i.test(l.name) && l.role === "carb");
  const AHEAD = /\b(?:day[- ]old|leftover|cold)\s+(?:\w+\s+)?rice\b|\brice\b[^.]{0,40}\b(?:cooked|made) (?:the )?(?:day|night) before\b/i;
  if (rice && (/\b(?:cooked|day[- ]old|leftover|cold)\s+(?:\w+\s+)?rice\b/i.test(allText) || AHEAD.test(allText)) && !RICE_COOKED_IN_STEPS.test(allText)) {
    const dayOld = AHEAD.test(allText);
    out.unshift({
      added: "prep",
      also: [],
      parts: [
        { kind: "text", text: `${dayOld ? "A day ahead, cook the rice" : "Cook the rice"}` },
        { kind: "amount", lineId: rice.id },
        {
          kind: "text",
          text: dayOld
            ? " according to the package. Spread it on a tray to cool quickly, then cover and refrigerate within 2 hours (40°F / 4°C or colder) until you use it."
            : " according to the package.",
        },
      ],
    });
  }
  // Meal prep keeps for days, so say how.
  out.push({
    added: "store",
    also: [],
    parts: [{ kind: "text", text: "Let the containers cool, then refrigerate within 2 hours. Eat within 4 days, or freeze. Reheat until steaming hot all the way through (165°F / 74°C)." }],
  });
  return out;
}

/** True when some step already says how to divide the batch. */
export function stepsDivide(recipe: Recipe): boolean {
  return recipe.steps.some((s) => DIVIDE.test(s.text) || DIVIDE_ANY.test(s.text));
}
