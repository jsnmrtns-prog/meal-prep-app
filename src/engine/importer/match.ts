/**
 * Suggests USDA foods for an imported ingredient and turns a reviewed import
 * into a recipe. Suggestions are only suggestions: the review screen asks you
 * to confirm every food before the recipe is saved.
 */
import { gramsForAmount, type Food, type FoodDb } from "../fooddb.ts";
import type { IngredientLine, IngredientRole, LineCook, MeasuredState, Quantity, Recipe, RecipeSource } from "../recipe.ts";
import type { ParsedIngredient, ParsedUnit } from "./parse.ts";
import { stepMentionsLine } from "../audit.ts";

const PREP_WORDS = new Set([
  "chopped", "diced", "minced", "sliced", "shredded", "grated", "crushed", "cubed", "halved", "quartered", "julienned",
  "fresh", "freshly", "finely", "thinly", "roughly", "coarsely", "peeled", "trimmed", "rinsed", "drained", "packed",
  "softened", "melted", "divided", "optional", "about", "approximately", "of", "the", "a", "an", "for", "to", "taste",
  "uncooked", "dry", "choice", "your", "favorite", "organic", "large", "medium", "small", "extra", "day", "old", "in", "florets",
]);
const COOKED = /\b(cooked|boiled|roasted|fried|baked|grilled|braised|broiled|stewed|steamed|microwaved|simmered|pan-browned|canned|smoked|cured)\b/i;
const NOT_WANTED = /\b(with added solution|babyfood|baby food|infant|imitation|dehydrated|freeze-dried|restaurant|fast foods?)\b/i;

/** Names people use that USDA words differently. */
const SYNONYMS: [RegExp, string][] = [
  [/\bground beef (\d{2})\s*\/\s*\d{1,2}\b/i, "beef ground $1% lean meat raw"],
  [/\b(\d{2})\s*\/\s*\d{1,2}\s+(?:lean\s+)?(?:ground|mince|minced) beef\b/i, "beef ground $1% lean meat raw"],
  [/\b(\d{2})\s*\/\s*\d{1,2}\s+(?:lean\s+)?(?:ground|mince|minced) turkey\b|\bground turkey,? (\d{2})\s*\/\s*\d{1,2}\b/i, "turkey ground $1$2% lean raw"],
  [/\bcrushed tomato(?:es)?\b/i, "tomatoes crushed canned"],
  // "Broth" or "stock" with no kind: chicken broth is offered first, and the line asks you to confirm (see parse.ts).
  [/^(?:(?:low|reduced)[- ]sodium\s+)?(?:broth|stock)$/i, "soup chicken broth ready-to-serve"],
  [/\bpoblanos?\b(?: peppers?)?/i, "peppers poblano raw"],
  [/\b(\d{2})%(?: lean)?(?: \w+)?(?: (?:ground|mince|minced))+(?:\/(?:ground|mince|minced))? beef\b/i, "beef ground $1% lean meat raw"],
  [/\b(\d{2})% (?:lean )?ground beef\b/i, "beef ground $1% lean meat raw"],
  [/\b(\d{2})% (?:lean )?ground turkey\b/i, "turkey ground $1% lean raw"],
  [/\bground turkey (\d{2})%/i, "turkey ground $1% lean raw"],
  [/\b(?:scallions?|green onions?)\b/i, "onions spring or scallions raw"],
  [/\b(?:chili|chilli|red pepper) flakes\b|\bcrushed red pepper\b/i, "spices pepper red or cayenne"],
  [/\b(red|yellow|green|orange) (?:bell )?peppers?\b(?! flakes)/i, "peppers sweet $1 raw"],
  [/(?<!(?:peanut|almond|nut|cashew|seed|apple|cocoa|shea) )\b(?:reduced[- ]fat|light|lite|low[- ]fat|half[- ]fat) butter\b/i, "butter light stick with salt"],
  [/\bsesame seeds?\b/i, "seeds sesame seeds whole dried"],
  [/^(?!.*\bcooked\b).*\b(?:mixed frozen|frozen mixed|stir[- ]fry|mixed) (?:vegetables|veggies|veg)\b/i, "vegetables mixed frozen unprepared"],
  // Staples USDA files under a different word, checked against the USDA list (2026-11-27):
  // a wrong match here silently changes the macros, so the plain kitchen meaning wins.
  [/^(?!.*\b(?:brown|wild|cauliflower|black|red|arborio|sushi|(?<!un)cooked)\b).*\b(?:uncooked|raw|dry|dried)\b.*\brice\b/i, "rice white long-grain regular raw enriched"],
  [/\b(?:rolled|old[- ]fashioned|quick|quick[- ]cooking|instant|steel[- ]cut)? ?oats\b|\boatmeal\b(?!.*cookie)/i, "oats"],
  [/\bcenter[- ]cut bacon\b/i, "pork cured bacon cooked restaurant"],
  [/\braw bacon\b|\bbacon, raw\b/i, "pork cured bacon unprepared"],
  [/^(?!.*\b(?:turkey|canadian|bits|grease|fat|drippings|imitation|meatless|vegan|raw|center[- ]cut)\b).*\bbacon\b/i, "pork cured bacon pre-sliced cooked pan-fried"],
  [/\bbacon (?:grease|fat|drippings)\b/i, "pork bacon rendered fat cooked"],
  [/^(?!.*\b(?:breaded|frozen|fried|nuggets?|crispy)\b).*\bchicken (?:breast )?(?:tenders|tenderloins?|strips)\b/i, "chicken breast boneless skinless raw"],
  [/^(?!.*\b(?:powder|powdered|dried|dry|whole)\b).*\bbuttermilk\b/i, "buttermilk low fat"],
  [/^(?!.*\b(?:light|lite|reduced[- ]fat|low[- ]fat|fat[- ]free|nonfat|non[- ]fat)\b).*\bsour cream\b/i, "cream sour full fat"],
  [/^(?!.*\b(?:light|lite|reduced[- ]fat|low[- ]fat|fat[- ]free|nonfat|vegan|tofu|olive oil)\b).*\b(?:mayo|mayonnaise)\b/i, "salad dressing mayonnaise regular"],
  [/\b(?:light|lite|reduced[- ]fat|low[- ]fat|neufchatel)\b.*\bcream cheese\b|\bneufchatel\b/i, "cheese cream low fat"],
  [/\b(?:fat[- ]free|nonfat)\b.*\bcream cheese\b/i, "cheese cream fat free"],
  [/^(?!.*\bcream(?:ed|[- ]style)?\b).*\b(?:canned (?:sweet )?corn|corn,? canned|can(?:ned)? (?:of )?(?:sweet ?)?corn)\b/i, "corn sweet yellow canned whole kernel drained solids"],
  [/\bfrozen (?:green )?peas\b|\bpeas,? frozen\b/i, "peas green frozen unprepared"],
  [/^(?!.*\b(?:sweet|chips?|fries|pancakes?|salad|mashed|instant|flakes|starch)\b).*\b(?:russet |yukon gold |red |white |gold |baby )?potato(?:es)?\b/i, "potatoes flesh and skin raw"],
  [/^(?!.*\b(?:jam|jelly|syrup|topping|preserves|dried|freeze[- ]dried)\b).*\bstrawberr(?:y|ies)\b/i, "strawberries raw"],
  [/\bcorn tortillas?\b/i, "tortillas ready-to-bake or -fry corn"],
  [/\b(?:powdered|powder(?:ed)?) peanut butter\b|\bpeanut butter powder\b|\bpb2\b|\bpb fit\b/i, "peanut flour low fat"],
  [/\bchia(?: seeds?)?\b/i, "seeds chia seeds dried"],
  [/\bchocolate chips?\b|\bchocolate morsels\b/i, "candies semisweet chocolate"],
  [/\b(?:light|lite|reduced[- ]fat|low[- ]fat)\b.*\branch dressing\b/i, "salad dressing ranch dressing reduced fat"],
  [/\b(?:fat[- ]free|nonfat)\b.*\branch dressing\b/i, "salad dressing ranch dressing fat-free"],
  [/^(?!.*\b(?:soy|pea|plant|vegan|casein|egg)\b).*\bprotein powder\b/i, "beverages protein powder whey based"],
  // Names cookbooks use that USDA files under another word.
  [/\btamari\b/i, "soy sauce made from soy tamari"],
  [/^(?!.*\bbaby\b).*\bzucchini\b/i, "squash summer zucchini includes skin raw"],
  [/\b(?:low|reduced|less)[- ]sodium\b.*\b(?:chicken )?(?:bone )?(?:broth|stock)\b/i, "soup chicken broth less/reduced sodium ready to serve"],
  [/\bchicken (?:bone )?(?:broth|stock)\b|\bbone broth\b/i, "soup chicken broth ready-to-serve"],
  [/\b(?:light|lite|reduced[- ]fat|low[- ]fat)\b.*\blaughing cow\b|\blaughing cow\b.*\b(?:light|lite)\b/i, "cheese cream low fat"],
  [/^(?!.*\b(?:light|lite|reduced[- ]fat|low[- ]fat)\b).*\blaughing cow\b/i, "cheese spread cream cheese base"],
  [/\b(?:chicken )?leg quarters?\b/i, "chicken broilers or fryers leg meat and skin raw"],
  [/\bcelery (?:ribs?|stalks?|sticks?)\b|\b(?:ribs?|stalks?|sticks?) (?:of )?celery\b/i, "celery raw"],
  [/\b(thyme|rosemary|sage|parsley|cilantro|dill|mint|basil|oregano|tarragon) sprigs?\b/i, "$1 fresh"],
  [/\bsprigs? (?:of )?(?:fresh )?(thyme|rosemary|sage|parsley|cilantro|dill|mint|basil|oregano|tarragon)\b/i, "$1 fresh"],
  [/\bparmigiano(?:[- ]+reggiano)?\b|\bparmesan\b/i, "cheese parmesan grated"],
  [/\blemon zest\b|\bzest of (?:\d+ |a |one )?lemons?\b/i, "lemon peel raw"],
  [/\borange zest\b|\bzest of (?:\d+ |a |one )?(?:large )?oranges?\b/i, "orange peel raw"],
  [/\blime zest\b|\bzest of (?:\d+ |a |one )?limes?\b/i, "lemon peel raw"],
  [/^(?!.*\b(?<!un)cooked\b).*\b(?:basmati|jasmine)\b/i, "rice white long-grain regular raw enriched"],
  [/^(?=.*\b(?<!un)cooked\b).*\b(?:basmati|jasmine)\b/i, "rice white long-grain regular enriched cooked"],
  [/\b(?:linguine|fettuccine|rigatoni|lasagna sheets?|lasagne|tagliatelle|pappardelle|fusilli|farfalle|orecchiette|bucatini|ziti|cavatappi|conchiglie|shells)\b/i, "pasta dry enriched"],
  [/\b(?:tomato )?passata\b/i, "tomato puree canned"],
  [/\bsweetcorn\b|\bsweet corn\b/i, "corn sweet yellow canned whole kernel drained solids"],
  [/\bgherkins?\b|\bdill pickles?\b/i, "pickles cucumber dill"],
  [/\bpickle juice\b/i, "pickles cucumber dill"],
  [/\bcorn ?flakes\b/i, "cereals corn flakes"],
  [/\b(?:italian |panko |seasoned )?bread ?crumbs\b|\bpanko\b/i, "bread crumbs dry grated seasoned"],
  [/\bmirin\b/i, "sake"],
  [/^(?!.*\b(?:mix|dry|powder)\b)(?=.*\b(?:light|lite|reduced[- ]fat|low[- ]fat)\b).*\balfredo(?: sauce)?\b/i, "alfredo sauce light jarred"],
  [/^(?!.*\b(?:mix|dry|powder|light|lite|reduced[- ]fat|low[- ]fat)\b).*\balfredo(?: sauce)?\b/i, "alfredo sauce jarred ragu classic"],
  [/\branch (?:seasoning|mix|dressing mix|dip mix|packet|powder)\b|\bdry ranch\b/i, "ranch seasoning mix dry"],
  [/\bpico de gallo\b|\bpico\b/i, "sauce salsa ready-to-serve"],
  [/\barrabbiata\b|\bmarinara\b/i, "sauce pasta spaghetti marinara ready-to-serve"],
  [/\bandouille\b|\bsmoked sausage\b/i, "sausage smoked link sausage pork"],
  [/\bturkey rashers?\b|\bturkey bacon\b/i, "bacon turkey unprepared"],
  [/\b(?:wholemeal|whole wheat|wholewheat) (?:tortillas?|wraps?)\b/i, "tortillas whole wheat"],
  [/^(?!.*\bcorn\b).*\b(?:flour |plain )?(?:tortillas?|wraps?)\b/i, "tortillas flour shelf stable"],
  [/\bgochujang\b|\bsiracha\b|\bsriracha\b/i, "sauce hot chile sriracha"],
  [/\bgochugaru\b|\b(?:ancho|guajillo|dried) chil(?:e|i|li)e?s\b/i, "spices pepper red or cayenne"],
  [/\bsumac\b/i, "spices paprika"],
  [/\btzatziki\b/i, "yogurt greek plain nonfat"],
  [/\bstrawberries\b|\bsrawberries\b/i, "strawberries raw"],
  [/\bpasta water\b|\bboiled water\b/i, "water tap drinking"],
  [/\bolive o\|?il+\b|\bolive oill\b/i, "oil olive salad or cooking"],
  [/^(?!.*\b(?:powder|powdered|pb2)\b).*\bpea(?:u|nu)t butter\b/i, "peanut butter smooth style without salt"],
  [/\b(?:ginger powder|ground ginger|dried ginger)\b/i, "spices ginger ground"],
  [/^(?:any |regular |dairy |cow'?s )?milk(?: of choice)?$/i, "milk reduced fat fluid 2% milkfat with added vitamin a and vitamin d"],
  [/\blime wedges?\b/i, "limes raw"],
  [/\blemon wedges?\b/i, "lemons raw without peel"],
  [/\bparsley flakes\b|\bdried parsley\b/i, "spices parsley dried"],
  [/^(?:fresh |chopped |flat[- ]leaf |italian )*parsley$/i, "parsley fresh"],
  [/\bitalian seasoning\b|\bmixed herbs\b|\bherbes de provence\b/i, "spices oregano dried"],
  [/\b(?:tandoori|garam) masala\b/i, "spices curry powder"],
  [/\b(?:ground coriander|coriander powder|coriander seeds?)\b/i, "spices coriander seed"],
  [/(?:\bfat[- ]free|\bskim|\bnonfat|\bnon-fat|\b0%)\s+milk\b/i, "milk nonfat fluid with added vitamin a and vitamin d fat free or skim"],
  [/\b(?:low[- ]fat|1%)\s+milk\b/i, "milk lowfat fluid 1% milkfat with added vitamin a and vitamin d"],
  [/\b(?:reduced[- ]fat|2%)\s+milk\b/i, "milk reduced fat fluid 2% milkfat with added vitamin a and vitamin d"],
  [/\bwhole milk\b/i, "milk whole 3.25% milkfat with added vitamin d"],
  [/\b(?:light|lite|reduced[- ]fat|low[- ]fat)\s+mayo(?:nnaise)?\b/i, "salad dressing mayonnaise light"],
  [/\btomato paste\b/i, "tomato products canned paste without salt added"],
  [/\bgarlic salt\b/i, "salt table"],
  [/\bheavy (?:whipping )?cream\b|\bdouble cream\b/i, "cream fluid heavy whipping"],
  [/\bswiss cheese\b/i, "cheese swiss"],
  [/\bcajun seasoning\b|\bcreole seasoning\b/i, "spices paprika"],
  [/\bbell peppers?\b/i, "peppers sweet raw"],
  [/\b(onion|garlic|chili|curry) powder\b/i, "spices $1 powder"],
  [/\bchilli powder\b/i, "spices chili powder"],
  [/\bchipotle\b/i, "peppers hot chili red canned"],
  [/\b(?:buffalo |louisiana |cayenne )?hot sauce\b|\bbuffalo sauce\b|\bfrank'?s\b/i, "sauce ready-to-serve pepper or hot"],
  [/^(?:fresh |ripe |plum |vine )?tomato(?:e?s)?$/i, "tomatoes red ripe raw year round average"],
  [/\b(lime|lemon) juice\b/i, "$1 juice raw"],
  [/\bjalape[nñ]os?\b/i, "peppers jalapeno raw"],
  [/\bchicken breasts?\b/i, "chicken breast boneless skinless raw"],
  [/\bchicken thighs?\b/i, "chicken thigh boneless skinless raw"],
  [/\begg whites?\b/i, "egg white raw"],
  [/^(?:large |whole )?eggs?$/i, "egg whole raw fresh"],
  [/\bgreek yogurt\b/i, "yogurt greek plain nonfat"],
  [/\bwhite rice\b|^rice$|\bjasmine rice\b/i, "rice white long-grain regular raw"],
  [/\bcooked (?:white |jasmine )?rice\b/i, "rice white long-grain regular cooked"],
  [/\bbrown rice\b/i, "rice brown long-grain raw"],
  [/\bcooked brown rice\b/i, "rice brown long-grain cooked"],
  [/\b(?:penne|spaghetti|rotini|macaroni|elbow|orzo|pasta)\b/i, "pasta dry enriched"],
  [/\b(olive|avocado|sesame|canola|coconut) oil\b/i, "oil $1"],
  [/\bvegetable oil\b|^oil$|^(?:cooking|neutral|frying) oil$/i, "oil soybean salad or cooking"],
  [/\bgarlic cloves?\b|\bcloves? (?:of )?garlic\b|^garlic\b(?! (?:powder|salt))/i, "garlic raw"],
  [/\bshrimp\b/i, "crustaceans shrimp raw"],
  [/(?:\b0%|\bfat[- ]free\b|\bnon-?fat\b).*\bcottage cheese\b/i, "cheese cottage nonfat uncreamed dry large or small curd"],
  [/\bcottage cheese\b/i, "cheese cottage lowfat 2% milkfat"],
  [/\bpart[- ]skim ricotta\b/i, "cheese ricotta part skim milk"],
  [/\bpart[- ]skim mozzarella\b|\bmozzarella\b/i, "cheese mozzarella low moisture part-skim"],
  [/\blettuce\b/i, "lettuce iceberg raw"],
  [/\b(?:canned (?:chopped |diced |whole |plum )?|diced )(?<!crushed )tomato(?:e?s)?\b(?! (?:sauce|paste|puree|purée|juice))/i, "tomatoes red ripe canned packed in tomato juice"],
  [/\b(?:beef |chicken |vegetable )?(?:stock|bouillon) cubes?\b/i, "soup bouillon cubes and granules"],
  [/\bwalnuts?\b(?! (?:oil|butter|milk|flour|extract))/i, "nuts walnuts english"],
  [/\balmonds?\b(?! (?:oil|butter|milk|flour|extract))/i, "nuts almonds"],
  [/\bpecans?\b(?! (?:oil|butter|milk|flour|extract))/i, "nuts pecans"],
  [/\bcashews?\b(?! (?:oil|butter|milk|flour|extract))/i, "nuts cashew nuts raw"],
  [/\bpistachios?\b(?! (?:oil|butter|milk|flour|extract))/i, "nuts pistachio nuts raw"],
  [/\bpeanuts?\b(?! (?:oil|butter|flour))/i, "peanuts all types raw"],
  [/^(?:white |granulated |caster |cane )?sugar$/i, "sugars granulated"],
  [/\bcorn ?starch\b|\bcornflour\b/i, "cornstarch"],
  [/\b(?:hamburger |burger )?buns?\b/i, "rolls hamburger or hotdog"],
  [/^water$|^(?:cold|warm|hot|boiling) water$/i, "water tap"],
  [/^(?:black )?pepper$|\bground black pepper\b/i, "spices pepper black"],
  [/\b(?:chili|red pepper) flakes\b|\bcrushed red pepper\b/i, "spices pepper red or cayenne"],
  [/\b(?:frozen )?corn\b(?! ?(?:starch|meal|tortillas?|flour|syrup))/i, "corn sweet yellow"],
  [/\bsnap peas\b|\bsnow peas\b/i, "peas edible-podded raw"],
  [/\bchicken (?:broth|stock)\b/i, "soup chicken broth ready-to-serve"],
  [/\bbeef (?:broth|stock)\b/i, "soup beef broth ready-to-serve"],
  [/\bvegetable (?:broth|stock)\b/i, "soup vegetable broth ready to serve"],
  [/\bbay lea(?:f|ves)\b/i, "spices bay leaf"],
  [/\bsalmon\b/i, "fish salmon atlantic farmed raw"],
  [/\bbananas?\b/i, "bananas raw"],
  [/\bblueberries\b/i, "blueberries raw"],
  [/\b(?:rolled |old-fashioned )?oats\b/i, "oats rolled"],
  [/\bsweet potato(?:e?s)?\b/i, "sweet potato raw unprepared"],
  [/(?<!sweet )\bpotato(?:e?s)\b/i, "potatoes flesh and skin raw"],
  [/\bcarrots?\b/i, "carrots raw"],
  [/^onions?\b/i, "onions raw"],
  [/\bflour\b/i, "wheat flour white all-purpose enriched"],
  [/\bdijon\b/i, "mustard prepared"],
  [/\bbroccoli\b/i, "broccoli raw"],
];

/** Foods USDA doesn't have, where the suggestion is only the closest stand-in. */
const APPROXIMATE: [RegExp, string][] = [
  [/\bchipotle\b/i, "USDA has no chipotle paste"],
  [/\bcajun seasoning\b|\bcreole seasoning\b/i, "USDA has no Cajun seasoning"],
  [/\bitalian seasoning\b|\bmixed herbs\b|\bherbes de provence\b/i, "USDA has no Italian seasoning blend"],
  [/\b(?:tandoori|garam) masala\b/i, "USDA has no masala blend"],
  [/\bgarlic salt\b/i, "USDA has no garlic salt"],
  [/\bprotein pasta\b|\bchickpea pasta\b|\blentil pasta\b/i, "USDA has no protein pasta"],
  [/\bhollandaise\b/i, "USDA has no hollandaise"],
  [/\bgochujang\b/i, "USDA has no gochujang (sriracha used)"],
  [/\bgochugaru\b|\b(?:ancho|guajillo) chil/i, "USDA has no gochugaru or dried Mexican chiles (cayenne used)"],
  [/\bsumac\b/i, "USDA has no sumac (paprika used)"],
  [/\btzatziki\b/i, "USDA has no tzatziki (Greek yogurt used)"],
  [/\bmirin\b/i, "USDA has no mirin (sake used)"],

  [/\blime zest\b|\bzest of (?:\d+ |a |one )?limes?\b/i, "USDA has no lime peel (lemon peel used)"],
];

/** A note when the suggested food can only be a stand-in, so it isn't accepted without a look. */
export function approximateNote(name: string): string | null {
  const hit = APPROXIMATE.find(([re]) => re.test(name));
  return hit ? `${hit[1]}: the food picked is the closest stand-in. Change it, or add the product's label under Settings → Label foods.` : null;
}

/** How well a USDA description matches the search words: earlier, fuller matches score higher. */
function matchScore(description: string, terms: string[]): number {
  const w = description.toLowerCase().replace(/[^a-z0-9%]+/g, " ").trim().split(/\s+/);
  let score = 0;
  for (const t of terms) {
    const i = w.findIndex((x) => x === t || x === `${t}s` || x === `${t}es` || (t.length >= 4 && x.startsWith(t) && x.length - t.length <= 3));
    score += i === -1 ? -6 : 10 - Math.min(i, 6);
  }
  return score - 0.6 * Math.max(0, w.length - terms.length);
}

function singularWord(w: string): string {
  if (w.length <= 3 || /(?:ss|us|is)$/.test(w)) return w;
  if (/oes$/.test(w)) return w.slice(0, -2);
  if (/ies$/.test(w)) return `${w.slice(0, -3)}y`;
  if (/s$/.test(w)) return w.slice(0, -1);
  return w;
}

/** The search words for an ingredient name, most important last (names usually end in the food). */
export function searchTerms(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9%\- ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !PREP_WORDS.has(w))
    .map(singularWord);
}

/** What the recipe needs from a food: a portion for counts, a volume weight for cups and spoons. */
export interface MatchWant {
  countWords?: string[];
  volume?: boolean;
}

function hasPortion(food: Food, want: MatchWant | undefined): boolean {
  if (!want) return true;
  if (want.volume) return food.portions.some((p) => p.unit !== null && ["cup", "tbsp", "tsp", "fl_oz", "ml"].includes(p.unit));
  if (want.countWords?.length) return food.portions.some((p) => want.countWords!.some((w) => new RegExp(`\\b${w}s?\\b`, "i").test(p.label)));
  return true;
}

/**
 * Up to `limit` USDA foods for an ingredient name, best first. Tries known
 * USDA wording first, then the name itself, then the name with leading words
 * dropped; prefers raw foods (unless the name says cooked) and records that
 * have the portion the recipe uses.
 */
export function suggestFoods(rawName: string, db: FoodDb, limit = 6, want?: MatchWant): Food[] {
  const name = rawName.replace(/yoghurt/gi, "yogurt").replace(/\bchilli\b/gi, "chili").replace(/\bmince\b/gi, "ground").replace(/\bveg(?:gies|gie|ies|e?s)?\b/gi, "vegetables");
  const queries: string[] = [];
  for (const [re, q] of SYNONYMS) {
    const m = name.match(re);
    if (m) queries.push(m[0].replace(re, q));
  }
  const synonymCount = queries.length;
  // "cornstarch/cornflour", "scallions/shallots": each name on its own, the first one first.
  const alts = name.split(/(?<=[a-z])\s*\/\s*(?=[a-z])/i);
  if (alts.length > 1) {
    for (const [re, q] of SYNONYMS) {
      const m = alts[0]!.match(re);
      if (m) queries.push(m[0].replace(re, q));
    }
    for (const a of alts) if (searchTerms(a).length) queries.push(searchTerms(a).join(" "));
  }
  const terms = searchTerms(name);
  if (terms.length) queries.push(terms.join(" "));
  for (let k = 1; k < terms.length; k++) queries.push(terms.slice(k).join(" "));
  const wantsCooked = COOKED.test(name);
  const best = new Map<number, { food: Food; score: number }>();
  queries.forEach((q, qi) => {
    const qTerms = searchTerms(q);
    for (const f of db.search(q, 40)) {
      if (!f.usableForMacros) continue;
      let score = matchScore(f.description, qTerms) - qi * 4;
      // A synonym names the record's own words ("tomatoes crushed canned"): a record with every one of them is the one meant,
      // even words the plain search skips as preparation ("crushed").
      if (qi < synonymCount) {
        const d = f.description.toLowerCase();
        if (q.toLowerCase().split(/\s+/).every((w) => d.includes(w.replace(/%$/, "")))) score += 6;
      }
      // Fish broth or stock only when the recipe says fish or seafood.
      if (/\bfish\b/i.test(f.description) && /\b(?:broth|stock)\b/i.test(f.description) && !/\b(?:fish|seafood|dashi|shrimp|clam)\b/i.test(name)) score -= 30;
      // Unless the recipe's own name asks for exactly this record (center-cut bacon → USDA's restaurant bacon, the lean cooked slice).
      if (NOT_WANTED.test(f.description) && !(qi < synonymCount && NOT_WANTED.test(q))) score -= 40;
      // A soup or a condensed product is never what "black beans" means.
      if (/^soup\b|\bcondensed\b/i.test(f.description) && !/\b(?:soup|broth|stock|bouillon|condensed)\b/i.test(name)) score -= 20;
      if (COOKED.test(f.description) !== wantsCooked) score -= 8;
      if (!hasPortion(f, want)) score -= 15;
      if (f.dataset === "foundation") score += 0.5;
      // A brand's label record only when the synonym asks for that product.
      if (f.dataset === "branded" && !(qi < synonymCount)) score -= 30;
      // Brand-name records (UNCLE BENS, SILK) and snacks are rarely what a recipe means.
      if (/\b[A-Z]{3,}\b/.test(f.description.replace(/\bUSDA\b/g, "")) || /^snacks\b/i.test(f.description)) score -= 10;
      const prev = best.get(f.fdcId);
      if (!prev || prev.score < score) best.set(f.fdcId, { food: f, score });
    }
  });
  return [...best.values()].sort((a, b) => b.score - a.score || a.food.description.length - b.food.description.length).slice(0, limit).map((x) => x.food);
}

/** What `suggestFoods` should prefer for a parsed line. */
export function wantFor(p: Pick<ParsedIngredient, "unit" | "sizeWord" | "packageSize" | "name">): MatchWant | undefined {
  if (p.packageSize || p.unit?.kind === "mass") return undefined;
  // "1 package of shredded swiss cheese": you'll enter the package weight, so any record will do.
  if (p.unit?.kind === "count" && /^(?:package|packet|can|tin|jar|bag|box|carton|tub|bottle|pouch|container|block|envelope)$/.test(p.unit.noun)) return undefined;
  if (p.unit?.kind === "volume") return { volume: true };
  const words = [p.unit?.kind === "count" ? p.unit.noun : null, p.sizeWord].filter((w): w is string => Boolean(w));
  // "3 garlic cloves": the count word is the last word of the name. "1 red pepper" with no size: any whole-item size will do.
  if (words.length === 0) {
    const last = searchTerms(p.name.split(/\s*\/\s*/)[0]!).at(-1);
    if (last) words.push(last, "whole", "large", "medium", "small");
  }
  return { countWords: words };
}

/** A sensible role for a food, which you can change. */
export function guessRole(food: Food, name = ""): IngredientRole {
  const c = food.category;
  const d = `${food.description} ${name}`.toLowerCase();
  if (/\begg\b|\begg white/.test(d)) return "protein";
  if (/protein powder|whey/.test(d)) return "protein";
  if (["Poultry Products", "Beef Products", "Pork Products", "Finfish and Shellfish Products", "Lamb, Veal, and Game Products", "Sausages and Luncheon Meats"].includes(c)) return "protein";
  if (c === "Cereal Grains and Pasta" || c === "Baked Products" || c === "Breakfast Cereals") return "carb";
  // USDA files soy sauce and miso with the beans; in a recipe they're sauces.
  if (/\bsoy sauce\b|\btamari\b|\bshoyu\b|\bmiso\b|\bteriyaki\b/.test(d)) return "sauce";
  if (c === "Legumes and Legume Products") return /tofu|tempeh/.test(d) ? "protein" : "carb";
  if (c === "Fats and Oils") return "fat";
  if (c === "Vegetables and Vegetable Products") return /potato|corn\b/.test(d) ? "carb" : "vegetable";
  if (c === "Fruits and Fruit Juices") return "vegetable";
  if (c === "Dairy and Egg Products") return "dairy";
  if (c === "Spices and Herbs") return "seasoning";
  if (c === "Soups, Sauces, and Gravies") return "sauce";
  return "other";
}

export function guessState(food: Food, name: string): MeasuredState {
  // Canned foods are weighed as they come out of the can, like the USDA "canned" records.
  if (/\bcanned\b/i.test(food.description) && !/\bcooked\b/i.test(name)) return "as_packaged";
  if (COOKED.test(name) || /\bcooked\b/i.test(food.description)) return COOKED.test(food.description) ? "cooked" : "raw";
  if (/frozen/i.test(food.description) || /\bfrozen\b/i.test(name)) return "frozen";
  if (food.category === "Cereal Grains and Pasta" && /\b(raw|dry)\b/i.test(food.description)) return "dry";
  if (food.category === "Vegetables and Vegetable Products" || food.category === "Poultry Products" || /\braw\b/i.test(food.description)) return "raw";
  return "as_packaged";
}

export interface QuantityChoice {
  label: string;
  quantity: Quantity;
}

/**
 * How a parsed amount becomes a recipe quantity for a chosen food. Counts
 * ("3 cloves", "2 large eggs") need a matching USDA portion. When the app
 * can't tell, `quantity` is null, `problem` says why, and `options` lists the
 * USDA sizes to choose from (you can always enter grams instead).
 */
export function quantityFor(
  p: Pick<ParsedIngredient, "amount" | "unit" | "sizeWord" | "packageSize" | "name"> & { prep?: string | null; statedGrams?: number | null },
  food: Food | null,
): { quantity: Quantity | null; problem: string | null; options: QuantityChoice[]; /** A size or weight the app picked itself, to mention on the line. */ assumed?: string } {
  // The recipe gives its own weight beside the count or cups ("1 can (420g)"): keep both, and the weight wins.
  const stated = p.statedGrams ?? null;
  if (stated && stated > 0 && p.amount !== null && p.amount > 0 && !p.packageSize && p.unit?.kind !== "mass") {
    const base = quantityFor({ ...p, statedGrams: null }, food);
    const gramsEach = stated / p.amount;
    const q = base.quantity;
    const noun = p.unit?.kind === "count" ? p.unit.noun : searchTerms(p.name.split(/\s*\/\s*/)[0]!).at(-1) ?? "item";
    const quantity: Quantity =
      q && q.kind === "count" ? { ...q, gramsEach }
      : q && q.kind === "volume" ? { ...q, gramsEach }
      : p.unit?.kind === "volume" ? { kind: "volume", amount: p.amount, unit: p.unit.unit, gramsEach }
      : { kind: "count", amount: p.amount, portionLabel: noun, gramsEach };
    return { quantity, problem: null, options: base.options };
  }
  const none = (problem: string, options: QuantityChoice[] = []) => ({ quantity: null, problem, options });
  const g1 = (n: number) => Math.round(n * 10) / 10;
  if (p.amount === null) return none("Enter an amount.");
  const amount = p.amount;
  if (p.packageSize) return { quantity: { kind: "mass", amount: amount * p.packageSize.amount, unit: p.packageSize.unit }, problem: null, options: [] };
  const u: ParsedUnit | null = p.unit;
  if (u?.kind === "mass") return { quantity: { kind: "mass", amount, unit: u.unit }, problem: null, options: [] };
  if (u?.kind === "volume") {
    if (food) {
      const r = gramsForAmount(food, 1, u.unit);
      if (!r.ok && r.reason === "ambiguous") {
        // The recipe's own words pick the form ("ground cumin", "whole peppercorns"); black pepper
        // measured by the spoon is ground unless it says otherwise.
        const hint = ["ground", "whole", "leaves", "leaf", "mashed", "whipped", "chopped", "sliced", "diced", "minced", "shredded", "grated", "crushed"].find((w) => new RegExp(`\\b${w}\\b`, "i").test(`${p.name} ${p.prep ?? ""}`) && r.options.some((o) => new RegExp(`\\b${w}`, "i").test(o.label)));
        const words = `${p.name} ${p.prep ?? ""}`;
        const want = hint ?? (/\bdiced\b/i.test(words) ? "chopped" : /\bdried\b/i.test(words) ? "leaves" : undefined);
        const pick =
          (want ? r.options.filter((o) => new RegExp(`\\b${want}`, "i").test(o.label)) : []).at(0) ??
          // Cream by the cup is liquid unless the recipe says whipped.
          (!/\bwhipped\b/i.test(p.name) ? r.options.find((o) => /\bfluid\b/i.test(o.label)) : undefined) ??
          (/\bpepper, black\b/i.test(food.description) ? r.options.find((o) => /\bground\b/i.test(o.label)) : undefined);
        if (pick) return { quantity: { kind: "volume", amount, unit: u.unit, portionLabel: pick.label }, problem: null, options: [] };
        // Nothing in the recipe says which: use the middle weight (close enough for a spoonful) and say so.
        const byWeight = [...r.options].sort((a, b) => a.grams / a.amount - b.grams / b.amount);
        const mid = byWeight[Math.floor((byWeight.length - 1) / 2)]!;
        // Two USDA weights can share a name ("cup"): then the chosen weight is written in grams.
        const unique = r.options.filter((o) => o.label === mid.label).length === 1;
        return {
          quantity: unique ? { kind: "volume", amount, unit: u.unit, portionLabel: mid.label } : { kind: "mass", amount: Math.round(((amount * mid.grams) / mid.amount) * 10) / 10, unit: "g" },
          problem: null,
          options: r.options.map((o) => ({ label: `${o.amount} ${o.label} (${g1(o.grams / o.amount)} g)`, quantity: { kind: "volume", amount, unit: u.unit, portionLabel: o.label } })),
          assumed: `USDA has more than one weight per ${u.unit}; used "${mid.label}" (${g1(mid.grams / mid.amount)} g).`,
        };
      }
      if (!r.ok) return none(`USDA has no ${u.unit === "tbsp" ? "tablespoon" : u.unit === "tsp" ? "teaspoon" : u.unit} weight for this food: choose another USDA food or enter grams.`);
    }
    return { quantity: { kind: "volume", amount, unit: u.unit }, problem: null, options: [] };
  }
  if (!food) return none("Choose the USDA food first.");
  // Count: find a USDA portion matching the noun or size ("clove", "large", "medium").
  const portions = food.portions.filter((x) => x.grams > 0 && (x.unit === null || !["cup", "tbsp", "tsp", "ml", "l", "fl_oz", "g", "oz", "lb", "kg"].includes(x.unit)));
  const words = [u?.kind === "count" ? u.noun : null, p.sizeWord, ...searchTerms(p.name.split(/\s*\/\s*/)[0]!).slice(-1)].filter((w): w is string => Boolean(w));
  for (const w of words) {
    // Best label first: exactly the word, then starting with it, then containing it.
    const re = new RegExp(`\\b${w}s?\\b`, "i");
    const hit =
      portions.find((x) => x.label.toLowerCase() === w || x.label.toLowerCase() === `${w}s`) ??
      portions.find((x) => new RegExp(`^${w}s?\\b`, "i").test(x.label)) ??
      portions.find((x) => re.test(x.label) && !/^serving\b/i.test(x.label));
    if (hit) return { quantity: { kind: "count", amount, portionLabel: hit.label }, problem: null, options: [] };
  }
  const options = portions.map((x) => ({ label: `${x.label} (${Math.round((x.grams / x.amount) * 10) / 10} g each)`, quantity: { kind: "count" as const, amount, portionLabel: x.label } }));
  // "1 bunch asparagus", "6 lasagna sheets", "juice of 1 lemon": USDA has no weight for that, but it's a
  // known kitchen amount. Use the typical weight and say so.
  // The count word can also end the name: "6 Lasagna Sheets", "2 Celery Stalks".
  const lastWord = p.name.trim().split(/\s+/).at(-1)?.toLowerCase().replace(/(?:es|s)$/, "") ?? null;
  const typical = typicalWeight(u?.kind === "count" ? u.noun : lastWord, `${p.name} ${food.description}`);
  if (typical) {
    return {
      quantity: { kind: "mass", amount: g1(amount * typical.grams), unit: "g" },
      problem: null,
      options,
      assumed: `${typical.what} is usually about ${typical.shown}: used ${fmtGrams(amount * typical.grams)}.`,
    };
  }
  // No size given: large eggs (what U.S. recipes mean), medium for anything else, or the middle size.
  if (portions.length > 0) {
    const sized = portions.filter((x) => /\b(?:small|medium|large|extra large|jumbo)\b/i.test(x.label));
    const pool = sized.length ? sized : portions.filter((x) => !/\b(?:serving|package|container|nlea|cup|slice|piece|strip)\b/i.test(x.label));
    const isEgg = /^egg\b/i.test(food.description);
    const pick =
      (isEgg ? pool.find((x) => /^large\b/i.test(x.label)) : undefined) ??
      pool.find((x) => /^medium\b/i.test(x.label)) ??
      [...pool].sort((a, b) => a.grams / a.amount - b.grams / b.amount)[Math.floor((pool.length - 1) / 2)];
    if (pick) {
      const noun = u?.kind === "count" ? u.noun : searchTerms(p.name.split(/\s*\/\s*/)[0]!).at(-1) ?? "item";
      return { quantity: { kind: "count", amount, portionLabel: pick.label }, problem: null, options, assumed: `${p.sizeWord ? `USDA has no "${p.sizeWord}" size` : "No size given"}: used USDA "${pick.label}" (${g1(pick.grams / pick.amount)} g each) for ${noun}.` };
    }
  }
  const what = u?.kind === "count" ? `one ${u.noun}` : `one ${p.sizeWord ? `${p.sizeWord} ` : ""}${searchTerms(p.name.split(/\s*\/\s*/)[0]!).at(-1) ?? "item"}`;
  return none(options.length ? `Which USDA size is ${what}? Choose one, or enter grams.` : `USDA has no weight for ${what} of this food: enter grams.`, options);
}

/**
 * Typical weights for amounts USDA doesn't measure: a bunch, a head, a sheet, the
 * juice of a lemon. U.S. grocery-store averages, close enough for meal prep.
 * [count noun (null = any), food words, grams each, how it reads].
 */
const TYPICAL: [RegExp | null, RegExp, number, string][] = [
  // Juice and zest (when USDA's fruit has no "juice of one" weight).
  [/^(?:lemon|lime|orange)$/, /\blemon juice\b|\blemons?, juice\b|\bjuice of\b.*\blemon/, 48, "the juice of a lemon|3 tbsp (48 g)"],
  [/^(?:lemon|lime|orange)$/, /\blime juice\b|\blimes?, juice\b/, 31, "the juice of a lime|2 tbsp (31 g)"],
  [/^(?:lemon|lime|orange)$/, /\borange juice\b|\boranges?, juice\b/, 86, "the juice of an orange|⅓ cup (86 g)"],
  [/^(?:wedge|serving|portion)$/, /laughing cow|cheese wedge/, 21, "a Laughing Cow wedge|¾ oz (21 g)"],
  [/^wedge$/, /\blemon|\blime/, 8, "a lemon or lime wedge's juice|½ tbsp (8 g)"],
  // A poblano (USDA weighs only chopped ones).
  [null, /\bpoblano\b/, 125, "a poblano pepper|4.4 oz (125 g)"],
  // Bunches.
  [/^bunch$/, /asparagus/, 450, "a bunch of asparagus|1 lb (450 g)"],
  [/^bunch$/, /broccolini/, 225, "a bunch of broccolini|8 oz (225 g)"],
  [/^bunch$/, /broccoli/, 600, "a bunch of broccoli|1⅓ lb (600 g)"],
  [/^bunch$/, /cilantro|coriander/, 80, "a bunch of cilantro|3 oz (80 g)"],
  [/^bunch$/, /parsley/, 60, "a bunch of parsley|2 oz (60 g)"],
  [/^bunch$/, /basil|mint|dill|chives|tarragon/, 30, "a bunch of soft herbs|1 oz (30 g)"],
  [/^bunch$/, /thyme|rosemary|sage|oregano/, 15, "a bunch of woody herbs|½ oz (15 g)"],
  [/^bunch$/, /green onions?|scallions?|spring onions?|onions?, (?:spring|young)/, 100, "a bunch of green onions|3½ oz (100 g)"],
  [/^bunch$/, /spinach/, 340, "a bunch of spinach|12 oz (340 g)"],
  [/^bunch$/, /kale|chard|collard/, 250, "a bunch of leafy greens|9 oz (250 g)"],
  [/^bunch$/, /celery/, 450, "a bunch of celery|1 lb (450 g)"],
  [/^bunch$/, /carrots?|beets?|radish/, 450, "a bunch of root vegetables|1 lb (450 g)"],
  [/^bunch$/, /bananas?/, 600, "a bunch of bananas|5 bananas (600 g)"],
  [/^bunch$/, /grapes?/, 450, "a bunch of grapes|1 lb (450 g)"],
  [/^bunch$/, /bok choy|pak choi/, 450, "a bunch of bok choy|1 lb (450 g)"],
  // Heads.
  [/^head$/, /garlic/, 50, "a head of garlic|10–12 cloves (50 g)"],
  [/^head$/, /cauliflower/, 600, "a head of cauliflower|1⅓ lb (600 g)"],
  [/^head$/, /broccoli/, 600, "a head of broccoli|1⅓ lb (600 g)"],
  [/^head$/, /cabbage/, 900, "a head of cabbage|2 lb (900 g)"],
  [/^head$/, /iceberg/, 750, "a head of iceberg lettuce|1⅔ lb (750 g)"],
  [/^head$/, /lettuce|romaine/, 600, "a head of lettuce|1⅓ lb (600 g)"],
  [/^head$/, /bok choy|pak choi/, 450, "a head of bok choy|1 lb (450 g)"],
  [/^head$/, /celery/, 450, "a head of celery|1 lb (450 g)"],
  // Sheets, stalks, sprigs and other pieces.
  [/^sheet$/, /lasagn/, 20, "a dried lasagna sheet|20 g"],
  [/^sheet$/, /nori|seaweed/, 3, "a nori sheet|3 g"],
  [/^sheet$/, /rice paper/, 9, "a rice paper sheet|9 g"],
  [/^sheet$/, /filo|phyllo/, 19, "a filo sheet|19 g"],
  [/^sheet$/, /puff pastry/, 245, "a puff pastry sheet|8½ oz (245 g)"],
  [/^(?:stalk|rib|stick)$/, /celery/, 40, "a celery stalk|40 g"],
  [/^quarter$/, /chicken|leg/, 210, "a chicken leg quarter|300 g with the bone (210 g of meat and skin)"],
  [/^stalk$/, /lemongrass/, 20, "a lemongrass stalk|20 g"],
  [/^stalk$/, /broccoli/, 150, "a broccoli stalk|150 g"],
  [/^sprig$/, /./, 1, "a sprig of herbs|1 g"],
  [/^(?:knob|thumb|piece)$/, /ginger/, 15, "a thumb of ginger|15 g"],
  [/^knob$/, /butter/, 14, "a knob of butter|1 tbsp (14 g)"],
  [/^scoop$/, /protein|whey|casein|powder/, 30, "a scoop of protein powder|30 g"],
  [/^fillet$/, /salmon|cod|tilapia|fish|haddock|halibut|trout|basa|pollock/, 170, "a fish fillet|6 oz (170 g)"],
  [/^(?:packet|envelope|sachet)$/, /taco|fajita|chili|seasoning mix|ranch|gravy/, 28, "a seasoning packet|1 oz (28 g)"],
  [/^(?:can|tin)$/, /tuna|salmon|chicken/, 142, "a small can of tuna or chicken|5 oz (142 g)"],
  [/^(?:can|tin)$/, /beans?|chickpeas?|garbanzo|lentils?|corn/, 250, "a drained 15 oz can of beans or corn|1½ cups (250 g)"],
  [/^(?:can|tin)$/, /tomato/, 411, "a can of tomatoes|14½ oz (411 g)"],
  [/^(?:can|tin)$/, /coconut milk|coconut cream/, 400, "a can of coconut milk|13½ fl oz (400 g)"],
  [/^(?:can|tin)$/, /broth|stock/, 411, "a can of broth|14½ oz (411 g)"],
];

function typicalWeight(noun: string | null, words: string): { grams: number; what: string; shown: string } | null {
  const w = words.toLowerCase();
  for (const [n, re, grams, text] of TYPICAL) {
    if (n && !(noun && n.test(noun))) continue;
    if (!re.test(w)) continue;
    const [what, shown] = text.split("|") as [string, string];
    return { grams, what: what.charAt(0).toUpperCase() + what.slice(1), shown };
  }
  return null;
}

const fmtGrams = (g: number) => (g >= 100 ? `${Math.round(g)} g` : `${Math.round(g * 10) / 10} g`);

/** Which steps mention an ingredient (by its main words). */
export function stepsMentioning(name: string, steps: string[], group?: string | null): number[] {
  const hits: number[] = [];
  steps.forEach((s, i) => {
    if (stepMentionsLine(s, name)) hits.push(i + 1);
  });
  if (hits.length) return hits;
  // "Season with 1 serving of taco spice mix", "blend yogurt, mayo…": the section's name or another name for the food.
  steps.forEach((s, i) => {
    if (stepMentionsLine(s, name, group)) hits.push(i + 1);
  });
  return hits;
}

const OIL = /\b(?:oil|butter|ghee|spray|lard)\b/i;
const SEASONING = /\b(?:salt|pepper|paprika|cumin|oregano|thyme|basil|rosemary|chili|chilli|cayenne|garlic powder|onion powder|seasoning|spice|spices|cinnamon|turmeric|coriander|curry|flakes|powder|msg|bouillon)\b/i;
const GARNISH = /\b(?:garnish|parsley|cilantro|coriander leaves|chives|green onions?|scallions?|spring onions?|sesame seeds|lime wedges?|lemon wedges?|microgreens)\b/i;
const HEAT_STEP = /\b(?:heat|preheat|pan|skillet|wok|fry|saute|sauté|sear|cook|grill|bake|oven|air fryer|roast)\b/i;
const SEASON_STEP = /\b(?:season|seasoning|spices?|marinade|marinate|sprinkle|rub|toss|coat|combine|mix)\b/i;
const FINISH_STEP = /\b(?:garnish|top|serve|sprinkle|finish)\b/i;

/**
 * Steps for every ingredient. Where the recipe names it, those steps; where it
 * doesn't, the app works out the likely step: where the rest of its section is
 * used, where the oil goes in the pan, where things are seasoned, or where it's
 * served. `inferred` marks the ones the app chose.
 */
export function linkSteps(lines: { name: string; group: string | null }[], steps: string[]): { steps: number[]; inferred: boolean }[] {
  const named = lines.map((l) => stepsMentioning(l.name, steps, l.group));
  if (steps.length === 0) return named.map((s) => ({ steps: s, inferred: false }));
  const first = (re: RegExp) => steps.findIndex((s) => re.test(s)) + 1 || null;
  const last = (re: RegExp) => {
    for (let i = steps.length - 1; i >= 0; i--) if (re.test(steps[i]!)) return i + 1;
    return null;
  };
  return lines.map((l, i) => {
    if (named[i]!.length) return { steps: named[i]!, inferred: false };
    // Where the rest of its section is used first.
    const siblings = l.group ? lines.map((o, j) => (j !== i && o.group === l.group ? named[j]! : [])).flat() : [];
    let pick: number | null = null;
    if (GARNISH.test(l.name)) pick = last(FINISH_STEP) ?? steps.length;
    else if (siblings.length) pick = Math.min(...siblings);
    else if (OIL.test(l.name)) pick = first(HEAT_STEP);
    else if (SEASONING.test(l.name)) pick = (/^(?:(?:sea |kosher )?salt|(?:black )?pepper)\b/i.test(l.name) ? null : first(/\b(?:spices|seasonings|spice mix|spice blend)\b/i)) ?? first(SEASON_STEP) ?? first(HEAT_STEP);
    pick ??= first(/\b(?:add|combine|mix|stir|toss)\b/i) ?? 1;
    return { steps: [pick], inferred: true };
  });
}

/** Notes about how import tidied the text; not worth keeping on a saved line. */
const TIDY_NOTE = /^(?:Joined two lines into one ingredient|Split from "|Read ".*" as|Combined )/;

/**
 * Brings a saved recipe up to the current import rules without changing any
 * amount or food: an ingredient with no step, or linked to a step that doesn't
 * mention it, gets the step the app works out (marked as worked out), and
 * import tidy-up notes are dropped. Returns the same object when nothing changes.
 */
export function upgradeSavedLines(recipe: Recipe): Recipe {
  const steps = recipe.steps.map((s) => s.text);
  let links: { steps: number[]; inferred: boolean }[] | null = null;
  let changed = false;
  const lines = recipe.lines.map((line, i) => {
    let next = line;
    const notes = line.assumptions?.map((a) => a.replace(/^Checked on import:\s*/, "")).filter((a) => !TIDY_NOTE.test(a));
    if (notes && JSON.stringify(notes) !== JSON.stringify(line.assumptions)) {
      next = { ...next, assumptions: notes };
      if (notes.length === 0) delete next.assumptions;
    }
    const used = line.usedInSteps ?? [];
    const ok = line.optional || (used.length > 0 && used.every((n) => steps[n - 1] !== undefined && (line.stepsInferred || stepMentionsLine(steps[n - 1]!, line.name, line.group))));
    if (!ok && steps.length > 0) {
      links ??= linkSteps(recipe.lines.map((l) => ({ name: l.name, group: l.group ?? null })), steps);
      const l = links[i]!;
      next = { ...next, usedInSteps: l.steps };
      if (l.inferred) next.stepsInferred = true;
      else delete next.stepsInferred;
    }
    // Soy sauce was once read as a carb (USDA files it with the beans): it's a sauce, kept as the recipe says.
    if (next.role === "carb" && /\bsoy sauce\b|\btamari\b|\bshoyu\b|\bmiso\b/i.test(next.name)) next = { ...next, role: "sauce" };
    // Names once kept with the package size or the juice wording in them.
    const cleaned = next.name.replace(/^\(\s*\d[^)]*\)\s*(?:of\s+)?/i, "").replace(/^juice (?:of|from) (?:½|1\/2|half) an? (lime|lemon|orange)$/i, "$1 juice");
    if (cleaned !== next.name && cleaned.length >= 3) next = { ...next, name: cleaned };
    // Foods once matched wrongly: pork bacon read as turkey bacon, "uncooked rice" read as rice bran or rice flour.
    if (next.food.kind === "usda" && next.food.fdcId === 174592 && !/\bturkey\b/i.test(next.name)) {
      const center = /\bcenter[- ]cut\b/i.test(next.name);
      const q = next.quantity.kind === "count" ? { ...next.quantity, portionLabel: "slice" } : next.quantity;
      next = { ...next, food: { kind: "usda", fdcId: center ? 749420 : 168322 }, quantity: q, assumptions: [...(next.assumptions ?? []), "Counted as cooked pork bacon (it was once matched to turkey bacon)."] };
    }
    if (next.food.kind === "usda" && [169713, 168898, 169714].includes(next.food.fdcId) && /\brice\b/i.test(next.name) && !/\b(?:bran|flour)\b/i.test(next.name)) {
      next = { ...next, food: { kind: "usda", fdcId: 168877 }, assumptions: [...(next.assumptions ?? []), "Counted as uncooked white rice (it was once matched to rice bran)."] };
    }
    if (next !== line) changed = true;
    return next;
  });
  return changed ? { ...recipe, lines } : recipe;
}

/**
 * USDA's cooked-weight factor for dry rice and pasta (used for container
 * weights only); everything else starts as "weight unchanged".
 */
export function defaultCookFor(food: Food, state: MeasuredState): LineCook {
  return defaultCookForDescription(food.description, state);
}

/** The USDA cooking yield for a food by its description (ground meat browns down; rice and pasta take up water). */
export function defaultCookForDescription(description: string, state: MeasuredState): LineCook {
  if (state !== "dry" && state !== "raw") return { kind: "unchanged" };
  const d = description.toLowerCase();
  // Ground meat loses water and fat as it browns. USDA's table has ground beef by fat level;
  // ground turkey and chicken use the lean ground beef crumbles (the closest match, 69%).
  const lean = /\b(\d{2})% lean\b/.exec(d)?.[1];
  if (/^beef, ground\b.*\braw\b/.test(d)) {
    const fat = lean ? 100 - Number(lean) : 20;
    return { kind: "yield", yieldId: fat < 12 ? "cook-23565" : fat <= 22 ? "cook-23575" : "cook-13494", match: lean ? "exact" : "closest" };
  }
  if (/^(?:turkey|chicken), ground\b.*\braw\b/.test(d)) return { kind: "yield", yieldId: "cook-23565", match: "closest" };
  if (/^pork, ground\b.*\braw\b/.test(d)) return { kind: "yield", yieldId: "cook-10975", match: "closest" };
  if (/^rice, white, long[- ]grain\b.*\braw\b/.test(d)) return { kind: "yield", yieldId: "hydrate-rice-white-long-grain", match: "exact" };
  if (/^rice, white\b.*\braw\b/.test(d)) return { kind: "yield", yieldId: "hydrate-rice-white-long-grain", match: "closest" };
  if (/^rice, brown, long[- ]grain\b.*\braw\b/.test(d)) return { kind: "yield", yieldId: "hydrate-rice-brown-long-grain", match: "exact" };
  if (/^pasta, dry, enriched\b/.test(d)) return { kind: "yield", yieldId: "hydrate-pasta-enriched", match: "exact" };
  return { kind: "unchanged" };
}

export interface ReviewedLine {
  name: string;
  /** null = left out of the recipe. */
  food: Food | null;
  quantity: Quantity;
  state: MeasuredState;
  role: IngredientRole;
  optional: boolean;
  group: string | null;
  usedInSteps: number[];
  /** The app chose the steps (the recipe doesn't name this ingredient in them). */
  stepsInferred?: boolean;
  /** Flags the user confirmed, kept as notes on the line. */
  confirmed: string[];
}

export function slugFor(name: string, taken: Set<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "ingredient";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

/** Builds the recipe from reviewed lines. Lines without a food are left out. */
export function recipeFromImport(args: {
  id: string;
  title: string;
  servings: number;
  lines: ReviewedLine[];
  steps: string[];
  notes: string[];
  source: RecipeSource;
}): Recipe {
  const taken = new Set<string>();
  const lines: IngredientLine[] = args.lines
    .filter((l) => l.food !== null)
    .map((l) => {
      const line: IngredientLine = {
        id: slugFor(l.name, taken),
        name: l.name,
        food: { kind: "usda", fdcId: l.food!.fdcId },
        quantity: l.quantity,
        state: l.state,
        role: l.role,
        usedInSteps: l.usedInSteps,
        cook: defaultCookFor(l.food!, l.state),
      };
      if (l.stepsInferred) line.stepsInferred = true;
      if (l.group) line.group = l.group;
      if (l.optional) line.optional = true;
      if (l.confirmed.length) line.assumptions = l.confirmed;
      return line;
    });
  const recipe: Recipe = { id: args.id, name: args.title, portions: args.servings, lines, steps: args.steps.map((text) => ({ text })), source: args.source };
  if (args.notes.length) recipe.notes = args.notes;
  return recipe;
}
