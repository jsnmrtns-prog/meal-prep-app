/**
 * Applies the user's ingredient preferences to a recipe, by rule (no AI).
 * Every change is recorded so the user can see exactly what was altered.
 */
import type { IngredientLine, IngredientPreference, Recipe } from "./recipe.ts";
import { upgradeSavedLines } from "./importer/match.ts";

export interface PreferenceChange {
  lineId: string;
  ingredient: string;
  preference: string;
  action: "removed" | "reduced";
  detail: string;
  /** Removing a required (non-optional) ingredient changes the dish; the user should know. */
  needsAttention: boolean;
}

function normalise(text: string): string {
  return ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
}

export function preferenceMatches(pref: IngredientPreference, ingredientName: string): boolean {
  const text = normalise(ingredientName);
  if ((pref.unless ?? []).some((u) => text.includes(normalise(u)))) return false;
  return pref.matches.some((m) => text.includes(normalise(m)));
}

export function applyPreferences(
  recipe: Recipe,
  preferences: IngredientPreference[],
): { recipe: Recipe; changes: PreferenceChange[] } {
  const changes: PreferenceChange[] = [];
  const lines: IngredientLine[] = [];

  for (const line of recipe.lines) {
    const pref = preferences.find((p) => p.mode !== "allow" && preferenceMatches(p, line.name));
    if (!pref) {
      lines.push(line);
      continue;
    }
    if (pref.mode === "exclude") {
      changes.push({
        lineId: line.id,
        ingredient: line.name,
        preference: pref.label,
        action: "removed",
        detail: line.optional ? "Optional ingredient left out" : "Required ingredient left out; flavor may change",
        needsAttention: !line.optional,
      });
      continue;
    }
    const keep = pref.keepPercent ?? 50;
    if (!(keep > 0 && keep <= 100)) throw new Error(`Invalid keepPercent ${keep} for "${pref.label}"`);
    const amount = line.quantity.amount * (keep / 100);
    lines.push({ ...line, quantity: { ...line.quantity, amount } });
    changes.push({
      lineId: line.id,
      ingredient: line.name,
      preference: pref.label,
      action: "reduced",
      detail: `Kept ${keep}%: ${line.quantity.amount} → ${amount}`,
      needsAttention: false,
    });
  }
  // An ingredient you leave out shouldn't still be in the steps ("garnish with the green onions").
  const excluded = preferences.filter((p) => p.mode === "exclude");
  const steps = recipe.steps.map((st) => {
    let text = st.text;
    for (const pref of excluded) {
      const next = withoutIngredient(text, pref.matches, pref.unless ?? []);
      if (next !== text) {
        text = next;
        if (!changes.some((c) => c.preference === pref.label)) {
          changes.push({ lineId: "", ingredient: pref.matches[0] ?? pref.label, preference: pref.label, action: "removed", detail: "Left out of the steps", needsAttention: false });
        }
      }
    }
    return text === st.text ? st : { ...st, text };
  });
  // A line linked to a step only through the words just taken out ("onion powder" to the
  // step with the green onions) is linked again to the steps that still name it.
  const cleaned = { ...recipe, lines, steps };
  return { recipe: steps.some((st, i) => st !== recipe.steps[i]) ? upgradeSavedLines(cleaned) : cleaned, changes };
}

const VERB_AFTER = /^(?:saut|cook|stir|mix|toss|serve|combine|set|let|simmer|fry|bake|blend|heat|season|add|top|garnish|enjoy|transfer|place|pour|sprinkle|divide)/i;

/**
 * The step without an ingredient: taken out of a list ("chives, chopped cilantro, lime" →
 * "chives, lime"), or the whole sentence dropped when it's only about that ingredient
 * ("Garnish with the greens of the green onions.").
 */
/** A sentence only about an onion's or leek's parts: "Separate the tops for garnishing and the whites for cooking." */
const PARTS_ONLY = /^\W*(?:\w+\s+){0,3}(?:the\s+)?(?:green\s+|white\s+)?(?:tops|whites|greens|bulbs|white parts|green parts)\b[^.]*\.?\s*$/i;

export function withoutIngredient(text: string, terms: string[], unless: string[] = []): string {
  const sorted = [...terms].sort((a, b) => b.length - a.length).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (sorted.length === 0) return text;
  const term = `(?:${sorted.join("|")})`;
  // An amount, "the", a part ("the whites of"), modifiers, the name, a part after it ("green onion tops"), a note in brackets.
  const QTY = `(?:(?:\\d+(?:[./]\\d+)?|[½¼¾⅓⅔⅛])\\s*(?:tsp|teaspoons?|tbsp|tablespoons?|cups?|g|grams?)?\\.?\\s+(?:of\\s+)?)?`;
  const PART = `(?:whites?|greens?|tops?|bottoms?|bulbs?|white parts?|green parts?)`;
  const P = `${QTY}(?:(?:the|some)\\s+)?(?:(?:the )?${PART} of (?:the )?)?(?:(?:some|a little|a handful of|a pinch of|a sprinkle of|fresh(?:ly)?|finely|roughly|thinly|coarsely)\\s+)*(?:\\(optional\\)\\s*)?(?:chopped |minced |sliced |diced |torn |grated |fresh )?${term}(?:\\s+${PART})?(?:\\s*\\([^)]*\\))?`;
  // "Slice the green onions, keeping the tops for garnish.": a sentence that prepares only this ingredient goes.
  const prepOnly = new RegExp(`^\\W*(?:(?:first|then|next|also),?\\s+)?(?:wash|rinse|trim|slice|thinly slice|chop|finely chop|roughly chop|dice|mince|cut|prepare|separate)\\s+(?:(?:the|thinly|finely|roughly)\\s+)*${term}\\b(?!\\s*(?:,\\s*\\w+\\s*)*(?:and|&)\\s+(?:the\\s+)?\\w)`, "i");
  const has = new RegExp(`\\b${term}\\b`, "i");
  const blocked = (t: string) => unless.some((u) => t.toLowerCase().includes(u.toLowerCase()));
  const sentences = text.split(/(?<=[.!?])\s+/);
  const out: string[] = [];
  let droppedPrep = false;
  for (const sentence of sentences) {
    // "Cut the green onions. Separate the tops for garnish and the whites for cooking.": the next
    // sentence about its parts goes with it.
    if (droppedPrep && PARTS_ONLY.test(sentence)) {
      droppedPrep = false;
      continue;
    }
    if (!has.test(sentence) || blocked(sentence)) {
      droppedPrep = false;
      out.push(sentence);
      continue;
    }
    if (prepOnly.test(sentence)) {
      droppedPrep = true;
      continue;
    }
    droppedPrep = false;
    let s = sentence;
    let removed = false;
    const tryRemove = (re: RegExp, by: string | ((...m: string[]) => string)) => {
      const next = s.replace(re, by as string);
      if (next !== s) {
        s = next;
        removed = true;
      }
    };
    // "…, and garnish with the green onion tops." / "Garnish with cilantro and serve."
    tryRemove(new RegExp(`(?:,\\s*|\\s+)(?:and\\s+)?(?:garnish|sprinkle|top|finish)(?:\\s+(?:each|it|them|everything))?\\s+with\\s+${P}(?=\\s*[.!;]|$)`, "gi"), "");
    // ", chopped cilantro," / ", and cilantro." in a list
    tryRemove(new RegExp(`,\\s*(?:and\\s+)?${P}(?=\\s*(?:[,.;:)!]|$|\\s+and\\b))`, "gi"), "");
    // "onion powder, chives and chopped cilantro" → "onion powder and chives"
    tryRemove(new RegExp(`,\\s*(?!\\s|(?:then|and|add|stir|cook|mix|toss|top)\\b)([^,]{1,30}?)\\s+(?:and|&)\\s+${P}\\b`, "gi"), " and $1");
    // "arugula and cilantro"
    tryRemove(new RegExp(`\\s+(?:and|&)\\s+${P}\\b`, "gi"), "");
    // "cilantro, salt" / "cilantro and lime" (not "the green onions and sauté")
    tryRemove(new RegExp(`\\b${P}\\s*(?:,\\s*|\\s+(?:and|&)\\s+)(?=([a-z]+))`, "gi"), (m: string, next: string) => (VERB_AFTER.test(next) ? m : ""));
    // Not in a list: drop the sentence only when it's short or only about this ingredient; else take out just the words.
    if (!removed && (sentence.split(/\s+/).length > 9 || /,/.test(sentence))) {
      tryRemove(new RegExp(`(?:,\\s*|\\s+(?:and|&)\\s+)?${P}`, "i"), "");
    }
    if (!removed || has.test(s) || /^\W*(?:add|garnish(?: with)?|sprinkle(?: with)?|top(?: with)?|stir in|toss in|mix in|serve with|finish with)\W*(?:and\b.*)?$/i.test(s.trim())) continue; // only about it: drop the sentence
    let tidy = s.replace(/\s{2,}/g, " ").replace(/\s+([,.;])/g, "$1").replace(/,\s*,/g, ",");
    // Two things left of a list of three: "with cheese, and salsa" → "with cheese and salsa".
    if ((tidy.match(/,/g) ?? []).length === 1) tidy = tidy.replace(/,(\s+and\s)/, "$1");
    out.push(tidy);
  }
  const result = out.join(" ").trim();
  return result || "Skip this step: it's only for an ingredient you leave out.";
}

/**
 * The reverse of the "reduce" part of applyPreferences, for saving a recipe whose
 * amounts already have your preferences in them (hand-adjusted amounts): a
 * "light garlic" line is stored at 2× what you typed, so opening the saved copy
 * (which applies preferences again) shows exactly what you typed. Excluded lines
 * are already gone and stay gone.
 */
export function withoutPreferenceReductions(recipe: Recipe, preferences: IngredientPreference[]): Recipe {
  return {
    ...recipe,
    lines: recipe.lines.map((line) => {
      const pref = preferences.find((p) => p.mode === "reduce" && preferenceMatches(p, line.name));
      if (!pref) return line;
      const keep = pref.keepPercent ?? 50;
      return { ...line, quantity: { ...line.quantity, amount: line.quantity.amount / (keep / 100) } };
    }),
  };
}
